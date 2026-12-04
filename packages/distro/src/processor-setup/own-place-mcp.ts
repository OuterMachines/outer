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
import { Data, Deferred, Effect, Exit, Option, Schema, Scope } from "effect"
import {
  type ManagedMcpServerTool,
  ManagedMcpServerToolSchema,
} from "@outer/gate/contracts/mcp"
import type { GatewayPlaceMcpServer } from "#outer/gateway/http/types"

const FORWARDED_ENVIRONMENT = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"]

export class OwnPlaceMcpError extends Data.TaggedError("OwnPlaceMcpError")<{
  readonly message: string
}> {}

const ToolResultSchema = Schema.Struct({
  structuredContent: Schema.optional(Schema.Unknown),
})

const decodeListedTool = Schema.decodeUnknownOption(ManagedMcpServerToolSchema)

const LIST_PAGE_LIMIT = 32

type RunningServer = {
  readonly pluginId: string
  readonly identity: string
  readonly scope: Scope.Closeable
  readonly client: Deferred.Deferred<Client, OwnPlaceMcpError>
}

const running = new Map<string, RunningServer>()

function forget(serverId: string, entry: RunningServer) {
  if (running.get(serverId) === entry) running.delete(serverId)
}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function execServerTransport(process: HostExecProcess) {
  const transport: Transport = {
    start: () => Promise.resolve(),
    send: (message: JSONRPCMessage) =>
      Effect.runPromise(
        process.write(new TextEncoder().encode(serializeMessage(message))),
      ),
    close: () =>
      Effect.runPromise(process.stop.pipe(Effect.ignore)).then(() =>
        transport.onclose?.(),
      ),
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
  }).pipe(
    Effect.ignore,
    Effect.ensuring(Effect.sync(() => transport.onclose?.())),
  )
  return { transport, read }
}

function startServer(input: {
  readonly entry: RunningServer
  readonly serverId: string
  readonly server: GatewayPlaceMcpServer
}) {
  return Effect.gen(function* () {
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
      Effect.tapError(() => Scope.close(scope, Exit.void)),
    )
    const { transport, read } = execServerTransport(started)
    const ended = () => {
      forget(input.serverId, input.entry)
      Effect.runFork(Scope.close(scope, Exit.void))
    }
    yield* read.pipe(Effect.ensuring(Effect.sync(ended)), Effect.forkIn(scope))
    const client = new Client({ name: "outer", version: "1" })
    yield* Effect.tryPromise({
      try: () => client.connect(transport),
      catch: (cause) =>
        new OwnPlaceMcpError({
          message: `MCP server ${input.serverId} did not answer its handshake: ${messageOf(cause)}`,
        }),
    }).pipe(Effect.tapError(() => Effect.sync(ended)))
    return client
  })
}

function serverClient(input: {
  readonly pluginId: string
  readonly serverId: string
  readonly server: GatewayPlaceMcpServer
}) {
  return Effect.gen(function* () {
    const identity = JSON.stringify([
      input.server.sourceVersion ?? null,
      input.server.packageRootHostPath,
    ])
    const existing = running.get(input.serverId)
    if (existing?.identity === identity)
      return yield* Deferred.await(existing.client)
    if (existing !== undefined) {
      forget(input.serverId, existing)
      yield* Scope.close(existing.scope, Exit.void)
    }
    const entry: RunningServer = {
      pluginId: input.pluginId,
      identity,
      scope: yield* Scope.make(),
      client: yield* Deferred.make<Client, OwnPlaceMcpError>(),
    }
    running.set(input.serverId, entry)
    yield* startServer({ ...input, entry }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => forget(input.serverId, entry)).pipe(
          Effect.andThen(Scope.close(entry.scope, Exit.void)),
          Effect.andThen(
            Effect.logWarning(
              "An MCP server of this computer did not start for the plugin page.",
              error.message,
            ),
          ),
        ),
      ),
      Effect.exit,
      Effect.flatMap((exit) => Deferred.done(entry.client, exit)),
      Effect.forkDetach,
    )
    return yield* Deferred.await(entry.client)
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
    for (const [serverId, entry] of unloaded) forget(serverId, entry)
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
