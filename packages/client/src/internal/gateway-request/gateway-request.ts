import {
  OuterContractUpdateRequired,
  createOuterGatewayFetch,
} from "@outer/sdk/gate/client"
import {
  RUNTIME_SOCKET_CONNECTION_HEADER,
  RUNTIME_SOCKET_SEQ_HEADER,
} from "@outer/gate/contracts/runtime-rpc"
import { Cause, Effect, Option, Schema } from "effect"
import { SERVED_PORT_RESOLVE_PATH } from "@outer/gate/contracts/served-port"
import type { SocketPosition, SocketReads } from "#internal/records-changed"

const gatewayPathPrefix = "/gateway/v1/internal/"
const computerPairingPath = "/gateway/v1/computers/pair"
const computerLeadPath = "/gateway/v1/computers/lead"
const selfSignupPath = "/gateway/v1/auth/self-signup"
const invitesPath = "/gateway/v1/auth/invites"
const pathOrigin = "http://gateway.invalid"

const isClientGatewayPathname = (pathname: string) =>
  pathname.startsWith(gatewayPathPrefix) ||
  pathname === computerPairingPath ||
  pathname.startsWith(`${computerPairingPath}/`) ||
  pathname === computerLeadPath ||
  pathname.startsWith(`${computerLeadPath}/`) ||
  pathname === "/gateway/v1/computers/continuity" ||
  pathname === "/gateway/v1/computers/offline" ||
  pathname === selfSignupPath ||
  pathname === invitesPath ||
  pathname === SERVED_PORT_RESOLVE_PATH

const isCanonicalGatewayPath = (path: string) => {
  if (!URL.canParse(path, pathOrigin)) return false
  const resolved = new URL(path, pathOrigin)
  return (
    resolved.origin === pathOrigin &&
    isClientGatewayPathname(resolved.pathname) &&
    `${resolved.pathname}${resolved.search}` === path
  )
}

export const ClientGatewayPathSchema = Schema.String.check(
  Schema.makeFilter((path) =>
    isCanonicalGatewayPath(path)
      ? undefined
      : `Expected a canonical ${gatewayPathPrefix} or ${computerPairingPath} path`,
  ),
)

export const ClientGatewayRequestSchema = Schema.Struct({
  method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: ClientGatewayPathSchema,
  body: Schema.optional(Schema.Unknown),
  as: Schema.optional(Schema.Literal("blob")),
})
export type ClientGatewayRequest = typeof ClientGatewayRequestSchema.Type

export const ClientGatewayResponseSchema = Schema.Struct({
  status: Schema.Int,
  body: Schema.Unknown,
})
export type ClientGatewayResponse = typeof ClientGatewayResponseSchema.Type

export type ClientGatewayAnswer = ClientGatewayResponse & {
  readonly covers?: SocketPosition | null
}

export type ClientGatewayFetch = (
  request: ClientGatewayRequest & { readonly signal?: AbortSignal },
) => Promise<ClientGatewayAnswer>

const decodeSocketSeq = Schema.decodeUnknownOption(
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
)

const coveredBy = (
  sent: SocketPosition | null,
  response: Response,
): SocketPosition | null =>
  sent === null
    ? null
    : {
        connectionId: sent.connectionId,
        seq: Math.max(
          sent.seq,
          Option.getOrElse(
            decodeSocketSeq(response.headers.get(RUNTIME_SOCKET_SEQ_HEADER)),
            () => 0,
          ),
        ),
      }

export const makeClientGatewayFetch = (input: {
  readonly baseUrl: string
  readonly token: string
  readonly fetch?: typeof fetch
  readonly reads?: SocketReads
}): ClientGatewayFetch => {
  const fetchGateway = createOuterGatewayFetch({
    fetch: input.fetch,
    authToken: input.token,
  })
  return ({ signal: callerSignal, ...request }) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { method, path, body, as } = yield* Schema.decodeUnknownEffect(
          ClientGatewayRequestSchema,
          { onExcessProperty: "error" },
        )(request)
        const sent = input.reads?.position() ?? null
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            fetchGateway(new URL(path, input.baseUrl), {
              method,
              headers: {
                "content-type": "application/json",
                ...(sent === null
                  ? {}
                  : { [RUNTIME_SOCKET_CONNECTION_HEADER]: sent.connectionId }),
              },
              redirect: "error",
              signal:
                callerSignal === undefined
                  ? signal
                  : AbortSignal.any([signal, callerSignal]),
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          catch: (cause) =>
            cause instanceof OuterContractUpdateRequired
              ? cause
              : new Cause.UnknownError(cause),
        })
        const read = yield* Effect.tryPromise(() =>
          as === "blob" && response.ok ? response.blob() : response.json(),
        ).pipe(Effect.option)
        const covers =
          response.ok && Option.isSome(read) ? coveredBy(sent, response) : null
        input.reads?.report({ covers })
        return { status: response.status, body: Option.getOrNull(read), covers }
      }).pipe(
        Effect.timeout("3 minutes"),
        Effect.onError(() =>
          Effect.sync(() => input.reads?.report({ covers: null })),
        ),
      ),
    )
}

const queriesSentAsPost = new Set([
  "/gateway/v1/internal/space-thread/snapshots",
  "/gateway/v1/internal/space-thread/started-runs",
  "/gateway/v1/internal/tasks/views",
])

const taskPathPrefix = "/gateway/v1/internal/tasks/"

const queriedByPost = (path: string) =>
  queriesSentAsPost.has(path) ||
  (path.startsWith(taskPathPrefix) &&
    path.endsWith("/threads") &&
    !path.slice(taskPathPrefix.length, -"/threads".length).includes("/"))

const eventsChangingNoRead: ReadonlySet<string> = new Set([
  "server.connected",
  "space.startup",
  "task.reply.typing",
])

const readsNoTaskChanges: ReadonlySet<string> = new Set([
  "/gateway/v1/internal/users/me",
  "/gateway/v1/internal/users/me/account-settings",
  "/gateway/v1/internal/users/me/keybindings",
  "/gateway/v1/internal/users/me/spaces/tree",
  "/gateway/v1/internal/spaces",
  "/gateway/v1/internal/space-folders/kinds",
  computerPairingPath,
])

const readsKeptWhileCovered: ReadonlySet<string> = new Set([
  "/gateway/v1/internal/space-folders/kinds",
])

const KEPT_FOR_MILLIS = 5_000

const personPath = "/gateway/v1/internal/users/me"

const writesToPerson: ReadonlySet<string> = new Set([
  `${personPath}/account-settings`,
])

const readsAWriteChanges = (path: string) =>
  writesToPerson.has(path)
    ? (read: string) => read === personPath || read.startsWith(`${personPath}/`)
    : () => true

const readsAnEventChanges = (type: string) =>
  eventsChangingNoRead.has(type)
    ? () => false
    : type.startsWith("task.")
      ? (read: string) => !readsNoTaskChanges.has(read)
      : () => true

export const shareConcurrentGatewayReads = (
  fetchGateway: ClientGatewayFetch,
  reads?: SocketReads,
) => {
  const inFlight = new Map<
    string,
    {
      readonly path: string
      readonly read: Promise<ClientGatewayAnswer>
    }
  >()
  const kept = new Map<
    string,
    {
      readonly path: string
      readonly answer: ClientGatewayAnswer
      readonly covers: SocketPosition
      readonly until: number
    }
  >()
  const changedAt = new Map<string, number>()
  let changes = 0
  const invalidateWhere = (changed: (path: string) => boolean) => {
    changes += 1
    for (const [key, shared] of inFlight)
      if (changed(shared.path)) inFlight.delete(key)
    for (const [key, answer] of kept) if (changed(answer.path)) kept.delete(key)
    for (const path of readsKeptWhileCovered)
      if (changed(path)) changedAt.set(path, changes)
  }
  const keptAnswer = (key: string) => {
    const answer = kept.get(key)
    if (answer === undefined) return undefined
    const at = reads?.position() ?? null
    if (
      at !== null &&
      at.connectionId === answer.covers.connectionId &&
      at.seq <= answer.covers.seq &&
      Date.now() < answer.until
    )
      return answer
    kept.delete(key)
    return undefined
  }
  const keep = (
    key: string,
    path: string,
    sentAt: number,
    answer: ClientGatewayAnswer,
  ) => {
    const covers = answer.covers
    if (
      reads === undefined ||
      covers === undefined ||
      covers === null ||
      !readsKeptWhileCovered.has(path) ||
      (changedAt.get(path) ?? 0) >= sentAt
    )
      return
    kept.set(key, { path, answer, covers, until: Date.now() + KEPT_FOR_MILLIS })
  }
  const observe = (event: { readonly type: string }) =>
    invalidateWhere(readsAnEventChanges(event.type))
  const request: ClientGatewayFetch = ({ signal, ...gatewayRequest }) => {
    if (gatewayRequest.method === "POST" && queriedByPost(gatewayRequest.path))
      return fetchGateway(
        signal === undefined ? gatewayRequest : { ...gatewayRequest, signal },
      )
    if (gatewayRequest.method !== "GET") {
      const changes = readsAWriteChanges(gatewayRequest.path)
      invalidateWhere(changes)
      return fetchGateway(
        signal === undefined ? gatewayRequest : { ...gatewayRequest, signal },
      ).finally(() => invalidateWhere(changes))
    }
    const key = `${gatewayRequest.as ?? "json"} ${gatewayRequest.path}`
    const reused = keptAnswer(key)
    if (reused !== undefined) {
      reads?.report({ covers: reused.answer.covers ?? null })
      return Promise.resolve(reused.answer)
    }
    const sentAt = changes + 1
    const read =
      inFlight.get(key)?.read ??
      fetchGateway(gatewayRequest)
        .then((answer) => {
          keep(key, gatewayRequest.path, sentAt, answer)
          return answer
        })
        .finally(() => {
          if (inFlight.get(key)?.read === read) inFlight.delete(key)
        })
    inFlight.set(key, { path: gatewayRequest.path, read })
    return Effect.runPromise(
      Effect.tryPromise({ try: () => read, catch: (cause) => cause }),
      signal === undefined ? undefined : { signal },
    )
  }
  return { request, observe }
}
