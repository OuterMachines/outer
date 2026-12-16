import type { RunnerHostMcpPerform } from "@outer/services/sandbox"
import {
  Deferred,
  Effect,
  Fiber,
  Option,
  type Schema,
  type Scope,
} from "effect"
import type { CellEgressRemoteMcpApi } from "#outer/egress/cell-egress-remote-mcp"
import {
  MCP_HOST_CALL_META_KEY,
  MCP_HOST_TASK_META_KEY,
} from "#outer/apps/mcp-host-requests"

type Json = typeof Schema.Json.Type

export type McpRequest = {
  readonly serverId: string
  readonly method: string
  readonly params: { readonly [key: string]: Json }
}

export type McpInThePlace = {
  readonly hosts: (serverId: string, localOnly: boolean) => boolean
  readonly serves: (serverId: string) => Effect.Effect<boolean>
  readonly perform: (request: McpRequest) => Effect.Effect<Json, Error>
}

export type McpOutcome =
  | { readonly kind: "answered"; readonly result: Json }
  | { readonly kind: "failed"; readonly message: string }

export type McpCallStarted<A> =
  | { readonly kind: "perform"; readonly request: RunnerHostMcpPerform }
  | { readonly kind: "done"; readonly value: A }

export type McpCalls<A> = {
  readonly start: (
    run: (place: McpInThePlace) => Effect.Effect<A, Error>,
  ) => Effect.Effect<McpCallStarted<A>, Error>
  readonly settle: (
    callId: string,
    outcome: McpOutcome,
  ) => Effect.Effect<A, Error>
  readonly inFlight: (callId: string) => boolean
}

type RemoteRequest = {
  readonly remote: NonNullable<RunnerHostMcpPerform["remote"]>
  readonly revoke: Effect.Effect<void>
}

const MCP_CLIENT_CAPABILITIES_META_KEY =
  "io.modelcontextprotocol/clientCapabilities"

function taggedParams(input: {
  readonly request: McpRequest
  readonly callId: string
  readonly taskId: string
  readonly inThePlace: boolean
}): McpRequest["params"] {
  if (input.request.method !== "tools/call") return input.request.params
  const meta: McpRequest["params"] = input.inThePlace
    ? {
        [MCP_HOST_CALL_META_KEY]: input.callId,
        [MCP_HOST_TASK_META_KEY]: input.taskId,
      }
    : {
        [MCP_HOST_CALL_META_KEY]: input.callId,
        [MCP_CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } },
      }
  return { ...input.request.params, _meta: meta }
}

export function makeMcpCalls<A>(input: {
  readonly scope: Scope.Scope
  readonly taskId: string
  readonly onThisComputer: boolean
  readonly placeServers: ReadonlyArray<string>
  readonly remoteMcp: Option.Option<CellEgressRemoteMcpApi>
}): McpCalls<A> {
  const placeServers = new Set(input.placeServers)
  const hosts = (serverId: string, localOnly: boolean) =>
    placeServers.has(serverId) && (!localOnly || input.onThisComputer)
  const pending = new Map<
    string,
    {
      readonly answer: Deferred.Deferred<McpOutcome>
      readonly fiber: Fiber.Fiber<A, Error>
    }
  >()
  const serves = (serverId: string) => {
    if (placeServers.has(serverId)) return Effect.succeed(true)
    if (Option.isNone(input.remoteMcp)) return Effect.succeed(false)
    return input.remoteMcp.value
      .granted(input.taskId)
      .pipe(
        Effect.map((servers) =>
          servers.some((server) => server.serverId === serverId),
        ),
      )
  }
  const remoteRequest = (request: McpRequest) =>
    Effect.gen(function* () {
      if (placeServers.has(request.serverId) || Option.isNone(input.remoteMcp))
        return Option.none<RemoteRequest>()
      const remoteMcp = input.remoteMcp.value
      const minted = yield* remoteMcp.mint({
        taskId: input.taskId,
        call: request,
      })
      if (Option.isNone(minted))
        return yield* Effect.fail(
          new Error(
            `The remote MCP server ${request.serverId} is not one this Task may call.`,
          ),
        )
      return Option.some({
        remote: minted.value,
        revoke: remoteMcp.revoke({
          taskId: input.taskId,
          grant: minted.value.grant,
        }),
      })
    })
  return {
    start: (run) =>
      Effect.gen(function* () {
        const performed = yield* Deferred.make<RunnerHostMcpPerform>()
        const answer = yield* Deferred.make<McpOutcome>()
        const callId = `mcp-call:${crypto.randomUUID()}`
        const perform = (request: McpRequest) =>
          Effect.gen(function* () {
            const tagged = {
              ...request,
              params: taggedParams({
                request,
                callId,
                taskId: input.taskId,
                inThePlace: placeServers.has(request.serverId),
              }),
            }
            return yield* Effect.acquireUseRelease(
              remoteRequest(tagged),
              (remote) =>
                Effect.gen(function* () {
                  const sent: RunnerHostMcpPerform = Option.isSome(remote)
                    ? { callId, ...tagged, remote: remote.value.remote }
                    : { callId, ...tagged }
                  if (!(yield* Deferred.succeed(performed, sent)))
                    return yield* Effect.fail(
                      new Error("An MCP call sends one request to its server."),
                    )
                  const outcome = yield* Deferred.await(answer)
                  return outcome.kind === "answered"
                    ? outcome.result
                    : yield* Effect.fail(new Error(outcome.message))
                }),
              (remote) =>
                Option.isSome(remote) ? remote.value.revoke : Effect.void,
            )
          })
        const fiber = yield* Effect.forkIn(
          run({ hosts, serves, perform }),
          input.scope,
        )
        const first = yield* Effect.raceFirst(
          Deferred.await(performed).pipe(
            Effect.map((request) => ({ kind: "perform" as const, request })),
          ),
          Fiber.join(fiber).pipe(
            Effect.map((value) => ({ kind: "done" as const, value })),
          ),
        ).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)))
        if (first.kind === "done") return first
        pending.set(callId, { answer, fiber })
        yield* Effect.forkIn(
          Fiber.await(fiber).pipe(
            Effect.andThen(Effect.sync(() => pending.delete(callId))),
          ),
          input.scope,
        )
        return first
      }),
    settle: (callId, outcome) =>
      Effect.gen(function* () {
        const call = pending.get(callId)
        if (call === undefined)
          return yield* Effect.fail(
            new Error("That MCP call is not waiting for an answer."),
          )
        pending.delete(callId)
        yield* Deferred.succeed(call.answer, outcome)
        return yield* Fiber.join(call.fiber)
      }),
    inFlight: (callId) => pending.has(callId),
  }
}
