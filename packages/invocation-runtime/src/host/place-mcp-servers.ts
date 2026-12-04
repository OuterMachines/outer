import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import { spawnBunProcess } from "@outer/process-environment/native"
import {
  MCP_SERVER_NETWORK_ENVIRONMENT_NAMES,
  type SandboxMcpServerExecution,
} from "@outer/services/sandbox"
import {
  type ManagedMcpServerTool,
  ManagedMcpServerToolSchema,
  MCP_SERVER_STOPPED_METHOD,
  McpRuntimePackResultSchema,
  McpServerStoppedResultSchema,
  RUNTIME_PACK_MCP_METHOD,
} from "@outer/gate/contracts/mcp"
import {
  Data,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect"

const MCP_CALL_META_KEY = "outer/call"
const MCP_SERVER_CALL_METHOD = "outer/mcp/call_server"
const MCP_EGRESS_META_KEY = "outer/egress"

const PROTOCOL_VERSION = "2025-06-18"
const EXEC_MCP_CHANNEL_DESCRIPTOR = 4
const HANDSHAKE_DEADLINE = "30 seconds"
const ERROR_OUTPUT_DEADLINE = "1 second"
const ERROR_OUTPUT_BYTES = 65_536
const STOPPED_REPORT_DEADLINE = "5 seconds"
const FORWARDED_ENVIRONMENT = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  ...MCP_SERVER_NETWORK_ENVIRONMENT_NAMES,
]

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)
export type McpJsonRecord = Schema.Schema.Type<typeof JsonRecordSchema>
const RequestIdSchema = Schema.Union([Schema.String, Schema.Number])
type RequestId = Schema.Schema.Type<typeof RequestIdSchema>

const MessageSchema = Schema.Struct({
  id: Schema.optional(RequestIdSchema),
  method: Schema.optional(Schema.String),
  params: Schema.optional(JsonRecordSchema),
  result: Schema.optional(Schema.Json),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.optional(Schema.Number),
      message: Schema.String,
    }),
  ),
})
type Message = Schema.Schema.Type<typeof MessageSchema>
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(MessageSchema),
)
const decodeJsonRecord = Schema.decodeUnknownOption(JsonRecordSchema)
const ServerCallParamsSchema = Schema.Struct({
  serverId: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  arguments: Schema.optional(JsonRecordSchema),
})
const decodeServerCallParams = Schema.decodeUnknownOption(
  ServerCallParamsSchema,
)

export type PlaceMcpAnswer =
  | { readonly ok: true; readonly result: McpJsonRecord }
  | { readonly ok: false; readonly code: string; readonly message: string }

type PlaceMcpCall = {
  readonly callId: string
  readonly answer: (
    method: string,
    params: McpJsonRecord,
  ) => Promise<PlaceMcpAnswer>
  readonly sibling: (serverId: string) => SandboxMcpServerExecution | undefined
}

type TrackedCall = PlaceMcpCall & {
  readonly meta: McpJsonRecord | undefined
}

export class PlaceMcpServerError extends Data.TaggedError(
  "PlaceMcpServerError",
)<{
  readonly message: string
}> {}

type RunningServer = {
  readonly request: (
    method: string,
    params: McpJsonRecord,
    signal?: AbortSignal,
  ) => Promise<Schema.Json>
  readonly calls: Map<string, TrackedCall>
  readonly alive: () => boolean
}

const running = new Map<string, Promise<RunningServer>>()

function launchKey(execution: SandboxMcpServerExecution) {
  return JSON.stringify([
    execution.serverId,
    "entryPath" in execution ? execution.entryPath : execution.command,
    execution.arguments,
    Object.entries(execution.environment).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  ])
}

export function missingMcpProgram(execution: SandboxMcpServerExecution) {
  if ("entryPath" in execution) return undefined
  return Bun.which(execution.command, { PATH: process.env.PATH ?? "" }) === null
    ? execution.command
    : undefined
}

export function missingMcpProgramLines(
  executions: ReadonlyArray<SandboxMcpServerExecution> | undefined,
) {
  return (executions ?? []).flatMap((execution) => {
    const missing = missingMcpProgram(execution)
    return missing === undefined
      ? []
      : [
          `${execution.serverName} isn't available here: its program ${missing} is not installed in this place.`,
        ]
  })
}

const decodeRuntimePackResult = Schema.decodeUnknownOption(
  McpRuntimePackResultSchema,
)
const decodeServerStoppedResult = Schema.decodeUnknownOption(
  McpServerStoppedResultSchema,
)

function stoppedReason(
  execution: SandboxMcpServerExecution,
  call: PlaceMcpCall | undefined,
  output: string,
) {
  if (call === undefined || output.trim() === "")
    return Promise.resolve(undefined)
  return Effect.runPromise(
    Effect.tryPromise(() =>
      call.answer(MCP_SERVER_STOPPED_METHOD, {
        callId: call.callId,
        output,
      }),
    ).pipe(
      Effect.timeout(STOPPED_REPORT_DEADLINE),
      Effect.map((answered) =>
        answered.ok
          ? Option.getOrUndefined(decodeServerStoppedResult(answered.result))
              ?.reason
          : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
      Effect.map((reason) =>
        reason === undefined || reason === ""
          ? undefined
          : `MCP server ${execution.serverId} stopped before it answered: ${reason}`,
      ),
    ),
  )
}

function runtimePackReadPaths(
  execution: SandboxMcpServerExecution,
  call: PlaceMcpCall | undefined,
) {
  const packs = execution.runtimePacks ?? []
  if (packs.length === 0) return Effect.succeed<ReadonlyArray<string>>([])
  if (call === undefined)
    return Effect.fail(
      new PlaceMcpServerError({
        message: `MCP server ${execution.serverId} needs its runtime packs, which only a tool call can locate, so it cannot start to list its tools.`,
      }),
    )
  return Effect.forEach(packs, (pack) =>
    Effect.tryPromise({
      try: () =>
        call.answer(RUNTIME_PACK_MCP_METHOD, {
          callId: call.callId,
          packId: pack.packId,
          entrypoint: pack.entrypoint,
        }),
      catch: (cause) => new PlaceMcpServerError({ message: String(cause) }),
    }).pipe(
      Effect.flatMap((answered) => {
        const located = answered.ok
          ? Option.getOrUndefined(decodeRuntimePackResult(answered.result))
          : undefined
        return located === undefined
          ? Effect.fail(
              new PlaceMcpServerError({
                message: `MCP server ${execution.serverId} cannot start without its ${pack.packId} runtime pack: ${answered.ok ? "the Gateway's answer named no pack." : answered.message}`,
              }),
            )
          : Effect.succeed(located.readPaths)
      }),
    ),
  ).pipe(Effect.map((located) => [...new Set(located.flat())]))
}

function launchOf(
  execution: SandboxMcpServerExecution,
  packs: ReadonlyArray<string>,
) {
  const launcher = process.env.OUTER_EXEC_MCP_LAUNCHER
  if (launcher === undefined)
    return Effect.fail(
      new PlaceMcpServerError({
        message: `MCP server ${execution.serverId} cannot start here: this place's exec server starts no MCP server.`,
      }),
    )
  const environment: Record<string, string> = {}
  for (const name of FORWARDED_ENVIRONMENT) {
    const value = process.env[name]
    if (value !== undefined) environment[name] = value
  }
  Object.assign(environment, execution.environment)
  const server =
    "entryPath" in execution
      ? {
          command: [
            process.execPath,
            execution.entryPath,
            ...execution.arguments,
          ],
          cwd: execution.packageRootHostPath,
          env: { ...environment, BUN_BE_BUN: "1" },
        }
      : {
          command: execution.command.startsWith("/")
            ? [execution.command, ...execution.arguments]
            : ["/usr/bin/env", execution.command, ...execution.arguments],
          cwd: process.cwd(),
          env: environment,
        }
  return Effect.succeed({
    command: [
      launcher,
      "mcp-server",
      ...packs.flatMap((pack) => ["--pack", pack]),
      "--",
      ...server.command,
    ],
    cwd: server.cwd,
    env: server.env,
  })
}

export function withEnvironmentEgress(
  params: McpJsonRecord,
  egress: {
    readonly proxy: string | undefined
    readonly authorityFile: string | undefined
  },
): McpJsonRecord {
  if (egress.proxy === undefined || egress.proxy === "") return params
  const meta = Option.getOrElse(decodeJsonRecord(params._meta), () => ({}))
  const tagged = (egressMeta: McpJsonRecord): McpJsonRecord => ({
    ...params,
    _meta: { ...meta, [MCP_EGRESS_META_KEY]: egressMeta },
  })
  return egress.authorityFile === undefined || egress.authorityFile === ""
    ? tagged({ proxy: egress.proxy })
    : tagged({ proxy: egress.proxy, authorityFile: egress.authorityFile })
}

function callIdOf(params: McpJsonRecord | undefined) {
  const direct = params?.callId
  if (typeof direct === "string") return direct
  const meta = Option.getOrUndefined(decodeJsonRecord(params?._meta))
  const tagged = meta?.[MCP_CALL_META_KEY]
  return typeof tagged === "string" ? tagged : undefined
}

function startServer(
  execution: SandboxMcpServerExecution,
  call: PlaceMcpCall | undefined,
) {
  return Effect.gen(function* () {
    const scope = yield* Scope.make()
    const launch = yield* launchOf(
      execution,
      yield* runtimePackReadPaths(execution, call),
    )
    const environment = yield* makeExplicitProcessEnvironment({
      purpose: `MCP server ${execution.serverId}`,
      environment: launch.env,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PlaceMcpServerError({
            message: `MCP server ${execution.serverId} could not start: ${cause.message}`,
          }),
      ),
    )
    const handle = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          spawnBunProcess<"pipe", "pipe", "pipe">({
            cmd: launch.command,
            cwd: launch.cwd,
            env: environment,
            stdio: ["pipe", "pipe", "pipe", EXEC_MCP_CHANNEL_DESCRIPTOR],
          }),
        catch: (cause) =>
          new PlaceMcpServerError({
            message: `MCP server ${execution.serverId} could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      }),
      (child) => Effect.sync(() => child.kill()),
    ).pipe(Scope.provide(scope))
    const write = (line: string) =>
      Effect.tryPromise({
        try: async () => {
          await handle.stdin.write(`${line}\n`)
          await handle.stdin.flush()
        },
        catch: (cause) => new PlaceMcpServerError({ message: String(cause) }),
      })
    const output = yield* Queue.unbounded<string>()
    const pending = new Map<
      string,
      {
        readonly resolve: (value: Schema.Json) => void
        readonly reject: (error: Error) => void
      }
    >()
    const calls = new Map<string, TrackedCall>()
    let alive = true
    let nextId = 0
    const send = (message: McpJsonRecord) => {
      if (alive)
        Queue.offerUnsafe(
          output,
          JSON.stringify({ jsonrpc: "2.0", ...message }),
        )
    }
    let errorOutput = ""
    const ended = () => {
      alive = false
      const waiting = [...pending.values()]
      pending.clear()
      if (waiting.length > 0)
        void stoppedReason(
          execution,
          [...calls.values()].at(-1) ?? call,
          errorOutput,
        ).then((reason) => {
          for (const request of waiting)
            request.reject(
              new Error(
                reason ??
                  `MCP server ${execution.serverId} stopped before it answered.`,
              ),
            )
        })
      running.delete(launchKey(execution))
      Effect.runFork(Scope.close(scope, Exit.void))
    }
    const reply = (id: RequestId, answered: PlaceMcpAnswer) =>
      send(
        answered.ok
          ? { id, result: answered.result }
          : {
              id,
              error: {
                code: -32600,
                message: answered.message,
                data: { code: answered.code },
              },
            },
      )
    const answerRequest = async (message: Message, id: RequestId) => {
      const method = message.method ?? ""
      if (method === "ping") return reply(id, { ok: true, result: {} })
      if (method === MCP_SERVER_STOPPED_METHOD)
        return reply(id, {
          ok: false,
          code: "method_not_found",
          message: `Method not found: ${method}`,
        })
      const callId = callIdOf(message.params)
      const call =
        callId !== undefined
          ? calls.get(callId)
          : method === "elicitation/create" && calls.size === 1
            ? [...calls.values()][0]
            : undefined
      if (call === undefined)
        return reply(id, {
          ok: false,
          code: "method_not_found",
          message: `Method not found: ${method}`,
        })
      if (method === MCP_SERVER_CALL_METHOD) {
        const params = Option.getOrUndefined(
          decodeServerCallParams(message.params),
        )
        const sibling =
          params === undefined ? undefined : call.sibling(params.serverId)
        if (params === undefined || sibling === undefined)
          return reply(id, {
            ok: false,
            code: "server_unavailable",
            message: "That MCP server is not offered to this Task here.",
          })
        const called = await requestPlaceMcp({
          execution: sibling,
          method: "tools/call",
          params: {
            name: params.name,
            arguments: params.arguments ?? {},
            ...(call.meta === undefined ? {} : { _meta: call.meta }),
          },
          call,
          signal: undefined,
        }).catch((cause: unknown) =>
          cause instanceof Error ? cause : new Error(String(cause)),
        )
        const result =
          called instanceof Error
            ? undefined
            : Option.getOrUndefined(decodeJsonRecord(called))
        return reply(
          id,
          result === undefined
            ? {
                ok: false,
                code: "server_unavailable",
                message:
                  called instanceof Error
                    ? called.message
                    : "That MCP server did not answer with a tool result.",
              }
            : { ok: true, result },
        )
      }
      return reply(
        id,
        await call.answer(method, message.params ?? {}).catch(
          (cause: unknown): PlaceMcpAnswer => ({
            ok: false,
            code: "unavailable",
            message: cause instanceof Error ? cause.message : String(cause),
          }),
        ),
      )
    }
    const onLine = (line: string) => {
      const decoded = decodeMessage(line)
      if (Option.isNone(decoded)) return
      const message = decoded.value
      if (message.method === undefined) {
        if (message.id === undefined) return
        const waiting = pending.get(String(message.id))
        if (waiting === undefined) return
        pending.delete(String(message.id))
        if (message.error !== undefined)
          waiting.reject(new Error(message.error.message))
        else waiting.resolve(message.result ?? null)
        return
      }
      if (message.id !== undefined) void answerRequest(message, message.id)
    }
    yield* Stream.fromQueue(output).pipe(
      Stream.runForEach(write),
      Effect.ignore,
      Effect.forkIn(scope),
    )
    const errorOutputRead = yield* Stream.fromReadableStream({
      evaluate: () => handle.stderr,
      onError: (cause) => new PlaceMcpServerError({ message: String(cause) }),
    }).pipe(
      Stream.decodeText,
      Stream.runForEach((text) =>
        Effect.sync(() => {
          errorOutput = (errorOutput + text).slice(-ERROR_OUTPUT_BYTES)
        }),
      ),
      Effect.ignore,
      Effect.forkIn(scope),
    )
    yield* Stream.fromReadableStream({
      evaluate: () => handle.stdout,
      onError: (cause) => new PlaceMcpServerError({ message: String(cause) }),
    }).pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) => Effect.sync(() => onLine(line))),
      Effect.ignore,
      Effect.ensuring(
        Fiber.await(errorOutputRead).pipe(
          Effect.timeout(ERROR_OUTPUT_DEADLINE),
          Effect.ignore,
          Effect.andThen(Effect.sync(ended)),
        ),
      ),
      Effect.forkDetach,
    )
    const request = (
      method: string,
      params: McpJsonRecord,
      signal?: AbortSignal,
    ) =>
      new Promise<Schema.Json>((resolve, reject) => {
        if (!alive) {
          reject(new Error(`MCP server ${execution.serverId} is not running.`))
          return
        }
        const id = `outer-${++nextId}`
        pending.set(id, { resolve, reject })
        signal?.addEventListener(
          "abort",
          () => {
            if (!pending.has(id)) return
            pending.delete(id)
            send({
              method: "notifications/cancelled",
              params: { requestId: id, reason: "The call was stopped." },
            })
            reject(new Error("The MCP call was stopped."))
          },
          { once: true },
        )
        send({ id, method, params })
      })
    const server: RunningServer = {
      request,
      calls,
      alive: () => alive,
    }
    yield* Effect.tryPromise({
      try: () =>
        request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { elicitation: { form: {} } },
          clientInfo: { name: "outer", version: "1" },
        }),
      catch: (cause) =>
        new PlaceMcpServerError({
          message: `MCP server ${execution.serverId} did not start: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: HANDSHAKE_DEADLINE,
        orElse: () =>
          Effect.fail(
            new PlaceMcpServerError({
              message: `MCP server ${execution.serverId} did not answer its handshake.`,
            }),
          ),
      }),
      Effect.tapError(() => Effect.sync(ended)),
    )
    send({ method: "notifications/initialized" })
    return server
  })
}

function placeMcpServer(
  execution: SandboxMcpServerExecution,
  call?: PlaceMcpCall,
): Promise<RunningServer> {
  const key = launchKey(execution)
  const existing = running.get(key)
  if (existing !== undefined) return existing
  const starting = Effect.runPromise(startServer(execution, call))
  running.set(key, starting)
  starting.catch(() => {
    if (running.get(key) === starting) running.delete(key)
  })
  return starting
}

const ListedToolsSchema = Schema.Struct({
  tools: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
})
const decodeListedTools = Schema.decodeUnknownOption(ListedToolsSchema)
const decodeListedTool = Schema.decodeUnknownOption(ManagedMcpServerToolSchema)
const LIST_PAGE_LIMIT = 32

export async function listPlaceMcpTools(
  execution: SandboxMcpServerExecution,
  egress: {
    readonly proxy: string | undefined
    readonly authorityFile: string | undefined
  },
): Promise<ReadonlyArray<ManagedMcpServerTool>> {
  const server = await placeMcpServer(execution)
  const tools: Array<ManagedMcpServerTool> = []
  let cursor: string | undefined
  for (let page = 0; page < LIST_PAGE_LIMIT; page += 1) {
    const listed = Option.getOrUndefined(
      decodeListedTools(
        await server.request(
          "tools/list",
          withEnvironmentEgress(cursor === undefined ? {} : { cursor }, egress),
        ),
      ),
    )
    if (listed === undefined)
      throw new Error(
        `${execution.serverName} answered tools/list with something that is not a list of tools.`,
      )
    for (const tool of listed.tools) {
      const decoded = decodeListedTool(tool)
      if (Option.isNone(decoded))
        throw new Error(
          `${execution.serverName} listed a tool Outer cannot read, so none of its list is kept.`,
        )
      tools.push(decoded.value)
    }
    if (!listed.nextCursor) return tools
    cursor = listed.nextCursor
  }
  throw new Error(
    `${execution.serverName} listed more than ${String(LIST_PAGE_LIMIT)} pages of tools.`,
  )
}

export async function requestPlaceMcp(input: {
  readonly execution: SandboxMcpServerExecution
  readonly method: string
  readonly params: McpJsonRecord
  readonly call: PlaceMcpCall
  readonly signal: AbortSignal | undefined
}): Promise<Schema.Json> {
  const server = await placeMcpServer(input.execution, input.call)
  server.calls.set(input.call.callId, {
    ...input.call,
    meta: Option.getOrUndefined(decodeJsonRecord(input.params._meta)),
  })
  try {
    return await server.request(input.method, input.params, input.signal)
  } finally {
    server.calls.delete(input.call.callId)
  }
}
