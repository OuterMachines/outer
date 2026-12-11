import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  type Scope,
} from "effect"
import * as Crypto from "@outer/utils/crypto"

export const REMOTE_MCP_GRANT_HEADER = "x-outer-mcp-grant"

export type RemoteMcpCredential =
  | {
      readonly kind: "granted"
      readonly headers: Readonly<Record<string, string>>
      readonly secrets: ReadonlyArray<string>
    }
  | {
      readonly kind: "refused"
      readonly refusal: string
      readonly message?: string
    }

export type CellEgressRemoteMcpServer = {
  readonly serverId: string
  readonly url: URL
  readonly credential: Effect.Effect<RemoteMcpCredential>
  readonly rejected: Effect.Effect<void>
  readonly stepUp: (scope: string | undefined) => Effect.Effect<void>
}

export type RemoteMcpCall = {
  readonly serverId: string
  readonly method: string
  readonly params: typeof Schema.Json.Type
}

export type RemoteMcpAdmission = {
  readonly server: CellEgressRemoteMcpServer
  readonly answered: (status: number) => Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

export type CellEgressRemoteMcpApi = {
  readonly grant: (input: {
    readonly taskId: string
    readonly servers: ReadonlyArray<CellEgressRemoteMcpServer>
  }) => Effect.Effect<void, never, Scope.Scope>
  readonly granted: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<CellEgressRemoteMcpServer>>
  readonly mint: (input: {
    readonly taskId: string
    readonly call: RemoteMcpCall
  }) => Effect.Effect<
    Option.Option<{
      readonly url: string
      readonly grant: string
      readonly session: string
    }>
  >
  readonly revoke: (input: {
    readonly taskId: string
    readonly grant: string
  }) => Effect.Effect<void>
  readonly admit: (input: {
    readonly taskId: string
    readonly url: URL
    readonly grant: string | undefined
    readonly httpMethod: string
    readonly body: Uint8Array
  }) => Effect.Effect<Option.Option<RemoteMcpAdmission>>
}

export class CellEgressRemoteMcp extends Context.Service<
  CellEgressRemoteMcp,
  CellEgressRemoteMcpApi
>()("@outer/distro/CellEgressRemoteMcp") {}

export function remoteMcpEndpointMatches(endpoint: URL, url: URL) {
  const path = (pathname: string) => pathname.replace(/\/+$/u, "") || "/"
  return (
    endpoint.origin === url.origin &&
    path(endpoint.pathname) === path(url.pathname)
  )
}

const JsonRpcMessageSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
})
type JsonRpcMessage = typeof JsonRpcMessageSchema.Type
const decodeJsonRpcMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(JsonRpcMessageSchema),
)

const SESSION_METHODS = new Set(["initialize", "ping"])
const RETRIED_STATUSES = new Set([401, 404])

function sessionMessage(message: JsonRpcMessage) {
  return (
    message.method === undefined ||
    SESSION_METHODS.has(message.method) ||
    message.method.startsWith("notifications/")
  )
}

const CONTINUATION_FIELDS = ["requestState", "inputResponses"]
const MAXIMUM_CONTINUATIONS = 8

const continuationOf = (params: typeof Schema.Json.Type) =>
  Predicate.hasProperty(params, "requestState") &&
  Predicate.isString(params.requestState)

const withoutContinuation = (params: typeof Schema.Json.Type) => {
  if (!Predicate.isObject(params) || Array.isArray(params)) return params
  return Object.fromEntries(
    Object.entries(params).filter(
      ([key]) => !CONTINUATION_FIELDS.includes(key),
    ),
  )
}

function callKey(input: {
  readonly method: string
  readonly params: typeof Schema.Json.Type
}) {
  return canonicalJson({
    method: input.method,
    params: withoutContinuation(input.params),
  })
}

type GrantedCall = {
  readonly server: CellEgressRemoteMcpServer
  readonly key: string
  inFlight: boolean
  answered: number
}

type TaskGrants = {
  readonly sessions: ReadonlyMap<string, CellEgressRemoteMcpServer>
  readonly calls: Map<string, GrantedCall>
}

export const cellEgressRemoteMcpLayer = Layer.effect(
  CellEgressRemoteMcp,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const secret = crypto.randomBytes(24).pipe(
      Effect.orDie,
      Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
    )
    const tasks = new Map<string, TaskGrants>()
    const sessionAdmits = (input: {
      readonly httpMethod: string
      readonly body: Uint8Array
      readonly message: Option.Option<JsonRpcMessage>
    }) =>
      input.httpMethod === "POST"
        ? Option.isSome(input.message) && sessionMessage(input.message.value)
        : input.body.byteLength === 0
    return CellEgressRemoteMcp.of({
      grant: ({ taskId, servers }) =>
        Effect.acquireRelease(
          Effect.forEach(servers, (server) =>
            secret.pipe(Effect.map((session) => [session, server] as const)),
          ).pipe(
            Effect.map((sessions) => {
              const granted: TaskGrants = {
                sessions: new Map(sessions),
                calls: new Map(),
              }
              tasks.set(taskId, granted)
              return granted
            }),
          ),
          (granted) =>
            Effect.sync(() => {
              if (tasks.get(taskId) === granted) tasks.delete(taskId)
            }),
        ).pipe(Effect.asVoid),
      granted: (taskId) =>
        Effect.sync(() => [...(tasks.get(taskId)?.sessions.values() ?? [])]),
      mint: ({ taskId, call }) =>
        Effect.gen(function* () {
          const granted = tasks.get(taskId)
          const session = [...(granted?.sessions ?? [])].find(
            ([, server]) => server.serverId === call.serverId,
          )
          if (granted === undefined || session === undefined)
            return Option.none()
          const [sessionGrant, server] = session
          const grant = yield* secret
          granted.calls.set(grant, {
            server,
            key: callKey(call),
            inFlight: false,
            answered: 0,
          })
          return Option.some({
            url: server.url.toString(),
            grant,
            session: sessionGrant,
          })
        }),
      revoke: ({ taskId, grant }) =>
        Effect.sync(() => {
          tasks.get(taskId)?.calls.delete(grant)
        }),
      admit: (input) =>
        Effect.sync(() => {
          const granted = tasks.get(input.taskId)
          if (granted === undefined || input.grant === undefined)
            return Option.none<RemoteMcpAdmission>()
          const message = decodeJsonRpcMessage(
            Buffer.from(input.body).toString("utf8"),
          )
          const sessionServer = granted.sessions.get(input.grant)
          if (sessionServer !== undefined)
            return sessionAdmits({ ...input, message }) &&
              remoteMcpEndpointMatches(sessionServer.url, input.url)
              ? Option.some({
                  server: sessionServer,
                  answered: () => Effect.void,
                  release: Effect.void,
                })
              : Option.none()
          const grant = input.grant
          const call = granted.calls.get(grant)
          const params = Option.isSome(message)
            ? (message.value.params ?? null)
            : null
          const continued = continuationOf(params)
          if (
            call === undefined ||
            call.inFlight ||
            continued !== call.answered > 0 ||
            call.answered > MAXIMUM_CONTINUATIONS ||
            !remoteMcpEndpointMatches(call.server.url, input.url) ||
            input.httpMethod !== "POST" ||
            Option.isNone(message) ||
            message.value.method === undefined ||
            callKey({ method: message.value.method, params }) !== call.key
          )
            return Option.none()
          call.inFlight = true
          return Option.some({
            server: call.server,
            answered: (status) =>
              Effect.sync(() => {
                if (granted.calls.get(grant) !== call) return
                call.inFlight = false
                if (!RETRIED_STATUSES.has(status)) call.answered += 1
              }),
            release: Effect.sync(() => {
              if (granted.calls.get(grant) !== call) return
              call.inFlight = false
            }),
          })
        }),
    })
  }),
)
