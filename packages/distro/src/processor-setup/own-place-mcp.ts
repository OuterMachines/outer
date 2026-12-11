import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  ReadBuffer,
  serializeMessage,
} from "@modelcontextprotocol/sdk/shared/stdio.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import {
  type HostExecProcess,
  HostExecServers,
  hostPlaceTarget,
} from "@outer/services/host-process"
import {
  Cause,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Schema,
  Scope,
} from "effect"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  type ManagedMcpServerTool,
  ManagedMcpServerToolSchema,
} from "@outer/gate/contracts/mcp"
import type { GatewayPlaceMcpServer } from "#outer/gateway/http/types"

const FORWARDED_ENVIRONMENT = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"]
const OWN_PLACE_MCP_HANDSHAKE_TIMEOUT = Duration.seconds(15)

export class OwnPlaceMcpError extends Data.TaggedError("OwnPlaceMcpError")<{
  readonly message: string
}> {}

const ToolResultSchema = Schema.Struct({
  structuredContent: Schema.optional(Schema.Unknown),
})

const decodeListedTool = Schema.decodeUnknownOption(ManagedMcpServerToolSchema)

const LIST_PAGE_LIMIT = 32

type RunningServer = {
  readonly key: string
  readonly pluginId: string
  readonly identity: string
  readonly scope: Scope.Closeable
  readonly client: Deferred.Deferred<Client, OwnPlaceMcpError>
}

const running = new Map<string, RunningServer>()

function runningKeyOf(pluginId: string, serverId: string) {
  return `${pluginId}\u0000${serverId}`
}

function forget(key: string, entry: RunningServer) {
  if (running.get(key) === entry) running.delete(key)
}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function execServerTransport(process: HostExecProcess) {
  let closed = false
  const notifyClosed = () => {
    if (closed) return
    closed = true
    transport.onclose?.()
  }
  const transport: Transport = {
    start: () => {
      if (closed) queueMicrotask(() => transport.onclose?.())
      return Promise.resolve()
    },
    send: (message: JSONRPCMessage) =>
      Effect.runPromise(
        process.write(new TextEncoder().encode(serializeMessage(message))),
      ),
    close: () =>
      Effect.runPromise(process.stop.pipe(Effect.ignore)).then(notifyClosed),
  }
  const buffer = new ReadBuffer()
  const read = Effect.gen(function* () {
    while (true) {
      const output = yield* process.output
      if (output.kind === "exit") return
      if (output.kind === "stderr") continue
      buffer.append(Buffer.from(output.payload))
      while (true) {
        const message = Effect.try({
          try: () => buffer.readMessage(),
          catch: (cause) => new OwnPlaceMcpError({ message: messageOf(cause) }),
        })
        const decoded = yield* message.pipe(Effect.option)
        if (Option.isNone(decoded)) continue
        if (decoded.value === null) break
        transport.onmessage?.(decoded.value)
      }
    }
  }).pipe(Effect.ignore, Effect.ensuring(Effect.sync(notifyClosed)))
  return { transport, read }
}

function startServer(input: {
  readonly entry: RunningServer
  readonly serverId: string
  readonly server: GatewayPlaceMcpServer
  readonly displaced?: RunningServer
}) {
  return Effect.gen(function* () {
    if (input.displaced !== undefined)
      yield* Scope.close(input.displaced.scope, Exit.void).pipe(Effect.ignore)
    const target = hostPlaceTarget()
    const entry = input.server.targets.find(
      (candidate) => candidate.target === target,
    )
    if (entry === undefined)
      return yield* new OwnPlaceMcpError({
        message: `MCP server ${input.serverId} has no entry for this computer's target, ${target}.`,
      })
    const execServers = yield* Effect.serviceOption(HostExecServers)
    if (Option.isNone(execServers))
      return yield* new OwnPlaceMcpError({
        message: "This Gateway has no exec server for this computer.",
      })
    const scope = input.entry.scope
    const environment: Record<string, string> = {}
    for (const name of FORWARDED_ENVIRONMENT) {
      const value = process.env[name]
      if (value !== undefined) environment[name] = value
    }
    const started = yield* Effect.gen(function* () {
      const execServer = yield* execServers.value.open
      return yield* execServer.spawn({
        command: process.execPath,
        args: [entry.entryHostPath, ...input.server.args],
        cwd: input.server.packageRootHostPath,
        env: {
          ...environment,
          ...input.server.environment,
          BUN_BE_BUN: "1",
        },
        admission: new TextEncoder().encode(
          JSON.stringify({ mcpServer: input.serverId }),
        ),
      })
    }).pipe(
      Scope.provide(scope),
      Effect.mapError(
        (cause) =>
          new OwnPlaceMcpError({
            message: `MCP server ${input.serverId} could not start on this computer: ${cause.message}`,
          }),
      ),
    )
    const { transport, read } = execServerTransport(started)
    const ended = () => {
      forget(input.entry.key, input.entry)
      Effect.runFork(Scope.close(scope, Exit.void))
    }
    const client = new Client({ name: "outer", version: "1" })
    yield* read.pipe(Effect.ensuring(Effect.sync(ended)), Effect.forkIn(scope))
    yield* Effect.tryPromise({
      try: () => client.connect(transport),
      catch: (cause) =>
        new OwnPlaceMcpError({
          message: `MCP server ${input.serverId} did not answer its handshake: ${messageOf(cause)}`,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: OWN_PLACE_MCP_HANDSHAKE_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new OwnPlaceMcpError({
              message: `MCP server ${input.serverId} timed out during its handshake.`,
            }),
          ),
      }),
    )
    return client
  })
}

function serverClient(input: {
  readonly pluginId: string
  readonly serverId: string
  readonly server: GatewayPlaceMcpServer
}) {
  return Effect.gen(function* () {
    const key = runningKeyOf(input.pluginId, input.serverId)
    const target = hostPlaceTarget()
    const targetEntry = input.server.targets.find(
      (candidate) => candidate.target === target,
    )
    const identity = canonicalJson({
      pluginId: input.pluginId,
      serverId: input.serverId,
      sourceVersion: input.server.sourceVersion ?? null,
      packageRootHostPath: input.server.packageRootHostPath,
      entryHostPath: targetEntry?.entryHostPath ?? null,
      args: input.server.args,
      environment: input.server.environment,
    })
    const fast = running.get(key)
    if (fast?.identity === identity) return yield* Deferred.await(fast.client)
    const candidateScope = yield* Scope.make()
    const candidateClient = yield* Deferred.make<Client, OwnPlaceMcpError>()
    const candidate: RunningServer = {
      key,
      pluginId: input.pluginId,
      identity,
      scope: candidateScope,
      client: candidateClient,
    }
    const decision = yield* Effect.sync(() => {
      const current = running.get(key)
      if (current?.identity === identity)
        return { kind: "reuse" as const, entry: current }
      running.set(key, candidate)
      return { kind: "start" as const, displaced: current }
    })
    if (decision.kind === "reuse") {
      yield* Scope.close(candidateScope, Exit.void).pipe(Effect.ignore)
      return yield* Deferred.await(decision.entry.client)
    }
    yield* startServer({
      ...input,
      entry: candidate,
      displaced: decision.displaced,
    }).pipe(
      Effect.exit,
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit)
          ? Deferred.done(candidate.client, exit)
          : Effect.sync(() => forget(key, candidate)).pipe(
              Effect.andThen(
                Scope.close(candidate.scope, Exit.void).pipe(Effect.ignore),
              ),
              Effect.andThen(
                Cause.hasInterruptsOnly(exit.cause)
                  ? Effect.void
                  : Effect.logWarning(
                      "An MCP server of this computer did not start for the plugin page.",
                      Cause.pretty(exit.cause),
                    ),
              ),
              Effect.andThen(
                Deferred.done(
                  candidate.client,
                  Exit.fail(
                    new OwnPlaceMcpError({
                      message: Cause.pretty(exit.cause),
                    }),
                  ),
                ),
              ),
            ),
      ),
      Effect.forkDetach,
    )
    return yield* Deferred.await(candidate.client)
  })
}

export function stopUnloadedOwnPlaceMcpServers(
  loaded: ReadonlyArray<{ readonly pluginId: string }>,
) {
  return Effect.gen(function* () {
    const kept = new Set(loaded.map((plugin) => plugin.pluginId))
    const unloaded = [...running].filter(
      ([, entry]) => !kept.has(entry.pluginId),
    )
    for (const [key, entry] of unloaded) forget(key, entry)
    yield* Effect.forEach(
      unloaded,
      ([, entry]) => Scope.close(entry.scope, Exit.void),
      { discard: true },
    )
  })
}

export function callOwnPlaceMcpTool(input: {
  readonly pluginId: string
  readonly serverId: string
  readonly server: GatewayPlaceMcpServer
  readonly toolName: string
  readonly args: Readonly<Record<string, Schema.Json>>
}) {
  return Effect.gen(function* () {
    const client = yield* serverClient(input)
    const result = yield* Effect.tryPromise({
      try: () =>
        client.callTool({ name: input.toolName, arguments: { ...input.args } }),
      catch: (cause) =>
        new OwnPlaceMcpError({
          message: `MCP server ${input.serverId} did not answer ${input.toolName}: ${messageOf(cause)}`,
        }),
    })
    return Option.getOrElse(
      Schema.decodeUnknownOption(ToolResultSchema)(result),
      () => ({ structuredContent: undefined }),
    )
  })
}

export function listOwnPlaceMcpTools(input: {
  readonly pluginId: string
  readonly serverId: string
  readonly server: GatewayPlaceMcpServer
}) {
  return Effect.gen(function* () {
    const client = yield* serverClient(input)
    const tools: Array<ManagedMcpServerTool> = []
    let cursor: string | undefined
    for (let page = 0; page < LIST_PAGE_LIMIT; page += 1) {
      const listed = yield* Effect.tryPromise({
        try: () =>
          client.listTools(cursor === undefined ? undefined : { cursor }),
        catch: (cause) =>
          new OwnPlaceMcpError({
            message: `MCP server ${input.serverId} did not list its tools: ${messageOf(cause)}`,
          }),
      })
      tools.push(
        ...listed.tools.flatMap((tool) =>
          Option.toArray(decodeListedTool(tool)),
        ),
      )
      if (!listed.nextCursor) return tools
      cursor = listed.nextCursor
    }
    return tools
  })
}
