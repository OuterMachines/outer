import {
  makeShellAppSettingsLayer,
  makeShellCreationLayer,
} from "@/client-desktop-shell"
import {
  outerClientSessionCatalog,
  refreshOuterClientSessionCatalog,
} from "@/client-session-catalog"
import { makeWebGatewayFeatureLayer } from "@/client-gateway-features"
import { webGatewayFetch } from "@/client-gateway-fetch"
import { webSignInName } from "@/client-sign-in-name"
import {
  OuterClientServerReadinessInputSchema,
  type OuterClientServerReadinessInput,
} from "@outer/client"
import {
  type ClientGatewayFetch,
  makeClientGatewayFetch,
  makeSocketReads,
  shareConcurrentGatewayReads,
} from "@outer/client/gateway-request"
import {
  type OuterClientPartitionProducer,
  type OuterHostAuthentication,
  type OuterHostConnectivityService,
  type OuterHostReadiness,
  makeOuterClientGateIdentityHostLayer,
} from "@outer/client/host"
import {
  type OuterClientHostSessionDiagnosticVerificationReceipt,
  makeOuterClientGateIdentityHostVerification,
} from "@outer/client/host-session-verification"
import { forgetSpaceThreadOutbox } from "@outer/client/space-thread-gateway"
import {
  type GatewayClientIdentityGeneration,
  GatewayClientIdentitySource,
} from "@outer/gate/contracts/client-identity"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type GatewayConnectivityHandshakeChallenge,
  GatewayConnectivityHandshakeAttestationSchema,
  GatewayConnectivityHandshakeChallengeSchema,
  GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
} from "@outer/gate/contracts/gateway-connectivity-handshake"
import {
  GatewayUserSchema,
  type UsersAuthStableUserId,
} from "@outer/gate/contracts/users-auth"
import {
  type WebGatewayPhysicalSessionFrame,
  type WebGatewayPhysicalSessionOpen,
  WebGatewayPhysicalSessionFrameSchema,
  WebGatewayPhysicalSessionOpenSchema,
  WEB_GATEWAY_PHYSICAL_SESSION_KEEP_ALIVE_QUERY,
  WEB_GATEWAY_PHYSICAL_SESSION_ROUTE_PREFIX,
} from "@outer/gate/contracts/web-gateway-physical-session"
import { gatewayRegistryCryptographicVerifier } from "@outer/gate/gateway-registry-crypto"
import {
  GatewayClientIdentityHostSession,
  gatewayClientIdentityHostLayer,
} from "@outer/gate/client-identity-host"
import {
  GatewayHost,
  type GatewayHostApi,
  type GatewayHostExpectedIdentity,
  type GatewayHostHandle,
  type GatewayHostPlatformAdapter,
  gatewayHostError,
  makeGatewayHost,
} from "@outer/gate/host"
import {
  OuterClient,
  OuterContractUpdateRequired,
} from "@outer/sdk/gate/client"
import {
  Cause,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Random,
  Result,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import {
  makeWebSetupLayer,
  runtimeSocketChanges,
  runtimeSocketReconnects,
} from "@/client-setup"
import { makeWebSpaceThread } from "@/client-space-thread"
import { makeRuntimeSocketSpaceThreadLive } from "@outer/client/space-thread-data"
import * as Crypto from "@outer/utils/crypto"

const physicalSessionOpenResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: WebGatewayPhysicalSessionOpenSchema,
})
const handshakeResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: GatewayConnectivityHandshakeAttestationSchema,
})
const runtimeRefusalSchema = Schema.Struct({
  data: Schema.Struct({
    details: Schema.Struct({
      runtime: Schema.Struct({ lastError: Schema.NullOr(Schema.String) }),
    }),
  }),
})
const currentUserResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({ user: Schema.NullOr(GatewayUserSchema) }),
})
const strict = { onExcessProperty: "error" as const }
const gatewayVersionPath = "/gateway/version"
const runtimeNotStartedMessage =
  "Outer could not start your runtime on this computer."
const physicalSessionQuietDeadline = "45 seconds"
const reattachDeadline = "10 seconds"
const reattachFirstDelayMillis = 250
const reattachLongestDelayMillis = 5_000
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))
const decodePhysicalSessionOpenResponse = Schema.decodeUnknownSync(
  physicalSessionOpenResponseSchema,
  { onExcessProperty: "error" },
)
const decodeHandshakeResponse = Schema.decodeUnknownSync(
  handshakeResponseSchema,
  { onExcessProperty: "error" },
)
const decodeRuntimeRefusal = Schema.decodeUnknownOption(runtimeRefusalSchema)
const decodeCurrentUserResponse = Schema.decodeUnknownSync(
  currentUserResponseSchema,
  strict,
)
const decodeChallenge = Schema.decodeUnknownSync(
  GatewayConnectivityHandshakeChallengeSchema,
  { onExcessProperty: "error" },
)
const decodePhysicalSessionFrame = Schema.decodeUnknownSync(
  WebGatewayPhysicalSessionFrameSchema,
  { onExcessProperty: "error" },
)
const decodeInitialServer = Schema.decodeUnknownSync(
  OuterClientServerReadinessInputSchema,
  { onExcessProperty: "error" },
)

type SessionFailureCode =
  | "connection-lost"
  | "gateway-unavailable"
  | "handshake-failed"
  | "physical-session-failed"
  | "runtime-readiness-failed"
  | "session-gone"
  | "source-failed"

export class OuterClientLiveGatewaySessionError extends Data.TaggedError(
  "OuterClientLiveGatewaySessionError",
)<{
  readonly code: SessionFailureCode
  readonly redacted: true
  readonly gatewayMessage?: string
}> {}

const retainedSessionCauses = new WeakMap<
  OuterClientLiveGatewaySessionError,
  GatewayUnknownValue
>()

function sessionError(
  code: SessionFailureCode,
  cause: GatewayUnknownValue,
  gatewayMessage?: string,
): OuterClientLiveGatewaySessionError {
  const error = new OuterClientLiveGatewaySessionError({
    code,
    redacted: true,
    ...(gatewayMessage === undefined ? {} : { gatewayMessage }),
  })
  retainedSessionCauses.set(error, cause)
  return error
}

const decodeGatewayRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Struct({ message: Schema.NonEmptyString }),
    }),
  ),
)

const platformPromise = <A>(
  code: SessionFailureCode,
  evaluate: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, OuterClientLiveGatewaySessionError> =>
  Effect.tryPromise({
    try: evaluate,
    catch: (cause) => sessionError(code, cause),
  })

const decodeResponse = <A>(input: {
  readonly response: Response
  readonly decode: (value: GatewayUnknownValue) => A
  readonly code: SessionFailureCode
}): Effect.Effect<A, OuterClientLiveGatewaySessionError> =>
  input.response.ok
    ? platformPromise(input.code, () => input.response.text()).pipe(
        Effect.flatMap((text) =>
          Effect.try({
            try: () => input.decode(decodeJson(text)),
            catch: (cause) => sessionError(input.code, cause),
          }),
        ),
      )
    : platformPromise(input.code, () => input.response.text()).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((text) =>
          Effect.fail(
            sessionError(
              input.code,
              input.response.status,
              Option.getOrUndefined(
                Option.map(decodeGatewayRefusal(text), ({ data }) =>
                  data.message.trim(),
                ),
              ),
            ),
          ),
        ),
      )

const postJson = <A>(input: {
  readonly endpoint: string
  readonly body: GatewayUnknownValue
  readonly decode: (value: GatewayUnknownValue) => A
  readonly code: SessionFailureCode
}) =>
  platformPromise(input.code, (signal) =>
    webGatewayFetch(input.endpoint, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(input.body),
      signal,
    }),
  ).pipe(
    Effect.flatMap((response) =>
      decodeResponse({ response, decode: input.decode, code: input.code }),
    ),
  )

const refusedResult = <Result extends { readonly error?: unknown }>(
  result: Result,
): Effect.Effect<Result, OuterContractUpdateRequired> =>
  result.error instanceof OuterContractUpdateRequired
    ? Effect.fail(result.error)
    : Effect.succeed(result)

const returnToSignInWhenSignInEnded = (request: ClientGatewayFetch) => {
  void request({ method: "GET", path: "/gateway/v1/internal/users/me" }).then(
    ({ status }) => {
      if (status === 401) globalThis.location.reload()
    },
    () => undefined,
  )
}

const signOutAndReturnToSignIn = (logoutRoute: string) =>
  Effect.tryPromise({
    try: async () => {
      const response = await webGatewayFetch(logoutRoute, {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: { accept: "application/json" },
      })
      if (!response.ok)
        throw new Error(`The Gateway answered ${response.status}.`)
      forgetSpaceThreadOutbox()
      globalThis.location.reload()
    },
    catch: (cause) => cause,
  }).pipe(Effect.andThen(Effect.never))

const prepareRuntime = (client: OuterClient) =>
  Effect.tryPromise({
    try: (signal) => client.runtime.prepare(signal),
    catch: (cause) =>
      cause instanceof OuterContractUpdateRequired
        ? cause
        : sessionError("runtime-readiness-failed", cause),
  })

const requestRuntimePersonId = (input: {
  readonly client: OuterClient
  readonly userId: UsersAuthStableUserId
}): Effect.Effect<
  { readonly personId: string; readonly defaultSpace: string | null },
  OuterClientLiveGatewaySessionError | OuterContractUpdateRequired
> =>
  Effect.tryPromise({
    try: (signal) =>
      input.client.gateway.transport.get({
        url: "/gateway/v1/internal/users/me",
        signal,
        throwOnError: false,
      }),
    catch: (cause) => sessionError("runtime-readiness-failed", cause),
  }).pipe(
    Effect.flatMap(refusedResult),
    Effect.flatMap((result) =>
      result.response?.status === 200
        ? Effect.try({
            try: () => decodeCurrentUserResponse(result.data),
            catch: (cause) => sessionError("runtime-readiness-failed", cause),
          })
        : Effect.fail(
            sessionError(
              "runtime-readiness-failed",
              result.response?.status ?? result.error,
            ),
          ),
    ),
    Effect.flatMap(({ data }) =>
      data.user?.id === input.userId && data.user.status === "active"
        ? Effect.succeed({
            personId: data.user.contextIdentity.contextIdentityId,
            defaultSpace: data.user.defaultSpaceSlug ?? null,
          })
        : Effect.fail(
            sessionError(
              "runtime-readiness-failed",
              "The signed-in person does not match the authenticated user.",
            ),
          ),
    ),
  )

const firstLine = (text: string | null): string =>
  text
    ?.split("\n")
    .find((line) => line.trim().length > 0)
    ?.trim() ?? ""

const explainRuntimeNotStarted = (
  client: OuterClient,
): Effect.Effect<
  boolean,
  OuterClientLiveGatewaySessionError | OuterContractUpdateRequired
> =>
  Effect.tryPromise({
    try: (signal) =>
      client.gateway.transport.get({
        url: "/gateway/v1/internal/users/me/runtime/ready",
        signal,
        throwOnError: false,
      }),
    catch: (cause) => sessionError("runtime-readiness-failed", cause),
  }).pipe(
    Effect.flatMap(refusedResult),
    Effect.flatMap((result) => {
      if (result.response?.status === 200) return Effect.succeed(true)
      const cause = firstLine(
        Option.getOrNull(
          Option.map(
            decodeRuntimeRefusal(result.error),
            ({ data }) => data.details.runtime.lastError,
          ),
        ),
      )
      const message =
        cause.length === 0
          ? runtimeNotStartedMessage
          : `${runtimeNotStartedMessage} ${cause}`
      return Effect.fail(
        sessionError("runtime-readiness-failed", message, message),
      )
    }),
  )

const MAX_PREPARE_RUNTIME_ATTEMPTS = 5
const PREPARE_RUNTIME_RETRY_DELAY_MS = 250

const prepareRuntimeOnceStarted = (
  client: OuterClient,
  attempt = 1,
): Effect.Effect<
  void,
  OuterClientLiveGatewaySessionError | OuterContractUpdateRequired
> =>
  prepareRuntime(client).pipe(
    Effect.flatMap((prepared) =>
      prepared === "ready"
        ? Effect.void
        : explainRuntimeNotStarted(client).pipe(
            Effect.flatMap((ready) => {
              if (!ready) return Effect.void
              if (attempt >= MAX_PREPARE_RUNTIME_ATTEMPTS) {
                return Effect.fail(
                  sessionError(
                    "runtime-readiness-failed",
                    runtimeNotStartedMessage,
                    runtimeNotStartedMessage,
                  ),
                )
              }
              return Effect.sleep(PREPARE_RUNTIME_RETRY_DELAY_MS).pipe(
                Effect.andThen(prepareRuntimeOnceStarted(client, attempt + 1)),
              )
            }),
          ),
    ),
  )

const deletePhysicalSession = (session: WebGatewayPhysicalSessionOpen) =>
  platformPromise("physical-session-failed", (signal) =>
    webGatewayFetch(session.routes.release, {
      method: "DELETE",
      credentials: "include",
      redirect: "error",
      headers: { accept: "application/json" },
      signal,
    }),
  ).pipe(
    Effect.flatMap((response) =>
      response.ok
        ? Effect.void
        : Effect.fail(sessionError("physical-session-failed", response.status)),
    ),
  )

const browserGatewayUrl = (registeredUrl: string): string => {
  const origin = globalThis.location?.origin
  if (
    origin !== undefined &&
    (origin.startsWith("http://") || origin.startsWith("https://"))
  ) {
    return origin
  }
  return registeredUrl
}

const urlFor = (base: string, pathname: string): string => {
  const url = new URL(base)
  url.pathname = pathname
  url.search = ""
  url.hash = ""
  return url.toString()
}

const sameGeneration = (
  left: GatewayClientIdentityGeneration,
  right: GatewayClientIdentityGeneration,
) =>
  left.version === right.version &&
  left.generation === right.generation &&
  left.gatewayContextIdentityId === right.gatewayContextIdentityId &&
  left.authentication.kind === right.authentication.kind &&
  (left.authentication.kind === "unauthenticated" ||
    (right.authentication.kind === "authenticated" &&
      left.authentication.userId === right.authentication.userId))

const sameSelectedGateway = (
  left: WebGatewayPhysicalSessionOpen["selectedGateway"],
  right: WebGatewayPhysicalSessionOpen["selectedGateway"],
) =>
  left.registration.schemaVersion === right.registration.schemaVersion &&
  left.registration.url === right.registration.url &&
  left.registration.instanceId === right.registration.instanceId &&
  left.registration.successorOfInstanceId ===
    right.registration.successorOfInstanceId &&
  left.registration.epoch === right.registration.epoch &&
  left.registration.readiness === right.registration.readiness &&
  left.registration.identity.gatewayContractVersion ===
    right.registration.identity.gatewayContractVersion &&
  left.registration.identity.releaseVersion ===
    right.registration.identity.releaseVersion &&
  left.registration.identity.sourceRevision ===
    right.registration.identity.sourceRevision &&
  left.registration.identity.executableSha256 ===
    right.registration.identity.executableSha256 &&
  left.registration.lifetime.kind === right.registration.lifetime.kind &&
  left.registration.lifetime.relationship ===
    right.registration.lifetime.relationship &&
  left.registration.lifetime.label === right.registration.lifetime.label &&
  left.gatewayContext.kind === right.gatewayContext.kind &&
  left.gatewayContext.contextIdentityId ===
    right.gatewayContext.contextIdentityId &&
  left.authoritativeLocationBindingId ===
    right.authoritativeLocationBindingId &&
  left.authoritativeLocationGeneration === right.authoritativeLocationGeneration

const expectedIdentity = (
  session: WebGatewayPhysicalSessionOpen,
): GatewayHostExpectedIdentity => ({
  gatewayContractVersion:
    session.selectedGateway.registration.identity.gatewayContractVersion,
  releaseVersion: session.selectedGateway.registration.identity.releaseVersion,
  executableSha256:
    session.selectedGateway.registration.identity.executableSha256,
})

function makePlatformAdapter(input: {
  readonly session: WebGatewayPhysicalSessionOpen
  readonly isCurrent: () => boolean
}): GatewayHostPlatformAdapter {
  const registration = input.session.selectedGateway.registration
  return {
    resolve: (target) =>
      Effect.sync(() =>
        input.isCurrent() &&
        target.kind === "explicit" &&
        new URL(target.url).toString() === new URL(registration.url).toString()
          ? registration
          : null,
      ),
    activateAutomatic: () =>
      Effect.fail(
        gatewayHostError(
          "automatic_activation_failed",
          "Web live sessions never activate an inferred Gateway target.",
        ),
      ),
    awaitReady: (candidate) =>
      input.isCurrent() && candidate.readiness === "ready"
        ? Effect.succeed(candidate)
        : Effect.fail(
            gatewayHostError(
              "gateway_not_ready",
              "The exact Web live Gateway registration is not ready.",
            ),
          ),
  }
}

function freshChallenge(
  session: WebGatewayPhysicalSessionOpen,
  ids: { readonly challengeId: string; readonly nonce: string },
): GatewayConnectivityHandshakeChallenge {
  const requestedAt = new Date()
  const expiresAt = new Date(requestedAt.getTime() + 30_000)
  return decodeChallenge({
    schemaVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
    challengeId: `web-live-handshake:${ids.challengeId}`,
    nonce: `web-live-handshake-nonce:${ids.nonce}`,
    gatewayContext: session.selectedGateway.gatewayContext,
    minimumLocationGeneration:
      session.selectedGateway.authoritativeLocationGeneration,
    requestedAt: requestedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  })
}

type IdentityFrame = Extract<
  WebGatewayPhysicalSessionFrame,
  { readonly kind: "snapshot" | "live" }
>

interface RuntimeOwner {
  readonly generation: GatewayClientIdentityGeneration
  readonly client: OuterClient
  readonly setupLayer: ReturnType<typeof makeWebSetupLayer>
  readonly creationLayer: ReturnType<typeof makeShellCreationLayer>
  readonly spaceThreadLayer: ReturnType<typeof makeWebSpaceThread>["layer"]
  readonly gatewayFeatureLayer: ReturnType<typeof makeWebGatewayFeatureLayer>
  readonly appSettingsLayer: ReturnType<typeof makeShellAppSettingsLayer>
  readonly drained: Deferred.Deferred<void>
  readonly retired: Deferred.Deferred<Exit.Exit<void>>
  accepting: boolean
  activeBindings: number
  retirementStarted: boolean
  retirementFailureReported: boolean
}

interface ParsedSseEvent {
  readonly event: string
  readonly data: string
}

function parseSseEvent(block: string): ParsedSseEvent {
  let event: string | undefined
  const data: Array<string> = []
  for (const line of block.split("\n")) {
    if (line.startsWith("event: ")) event = line.slice(7)
    else if (line.startsWith("data: ")) data.push(line.slice(6))
    else if (line.length !== 0) {
      throw new Error(
        "The physical-session SSE event contains an unknown field.",
      )
    }
  }
  if (event === undefined || data.length !== 1) {
    throw new Error("The physical-session SSE event is incomplete.")
  }
  return { event, data: data[0] ?? "" }
}

const gatewayStillStarting = (
  error: OuterClientLiveGatewaySessionError,
): boolean => {
  const cause = retainedSessionCauses.get(error)
  return (
    cause instanceof TypeError ||
    cause === 502 ||
    cause === 503 ||
    cause === 504
  )
}

const connectionLost = (cause: GatewayUnknownValue) =>
  sessionError("connection-lost", cause)

const refusedSourceCode = (status: number): SessionFailureCode => {
  if (status >= 500) return "connection-lost"
  if (status === 404) return "session-gone"
  return "physical-session-failed"
}

interface PhysicalConnectionSignals {
  readonly lost: Effect.Effect<void>
  readonly restored: Effect.Effect<void>
  readonly resumable: Effect.Effect<boolean>
  readonly retryRequests: Queue.Queue<void>
}

const reattachDelay = (attempt: number) =>
  Random.nextBetween(0.8, 1.2).pipe(
    Effect.map((jitter) =>
      Duration.millis(
        Math.round(
          Math.min(
            reattachFirstDelayMillis * 2 ** Math.min(attempt, 8),
            reattachLongestDelayMillis,
          ) * jitter,
        ),
      ),
    ),
  )

const awaitReattach = (attempt: number, retryRequests: Queue.Queue<void>) =>
  Effect.gen(function* () {
    yield* Queue.clear(retryRequests)
    const delay = yield* reattachDelay(attempt)
    yield* Effect.raceFirst(Effect.sleep(delay), Queue.take(retryRequests))
  })

function readPhysicalFrames(input: {
  readonly session: WebGatewayPhysicalSessionOpen
  readonly accept: (
    frame: WebGatewayPhysicalSessionFrame,
    resumed: boolean,
  ) => Effect.Effect<boolean, OuterClientLiveGatewaySessionError>
  readonly connection: PhysicalConnectionSignals
}) {
  const acquire = platformPromise("connection-lost", (signal) =>
    webGatewayFetch(
      `${input.session.routes.events}?${WEB_GATEWAY_PHYSICAL_SESSION_KEEP_ALIVE_QUERY}=1`,
      {
        method: "GET",
        credentials: "include",
        redirect: "error",
        headers: { accept: "text/event-stream" },
        signal,
      },
    ),
  ).pipe(
    Effect.flatMap((response) => {
      if (
        !response.ok ||
        response.body === null ||
        !response.headers.get("content-type")?.startsWith("text/event-stream")
      ) {
        return Effect.fail(
          sessionError(
            refusedSourceCode(response.status),
            response.ok
              ? "The physical-session source is not an event stream."
              : response.status,
          ),
        )
      }
      return Effect.succeed(response.body.getReader())
    }),
  )
  const consume = (
    reader: ReadableStreamDefaultReader<Uint8Array>,
    resumed: boolean,
    attached: Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      const decoder = new TextDecoder()
      let buffered = ""
      let first = true
      while (true) {
        const part = yield* platformPromise("connection-lost", () =>
          reader.read(),
        ).pipe(
          Effect.timeout(physicalSessionQuietDeadline),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(
              connectionLost("The physical-session source went quiet."),
            ),
          ),
        )
        if (part.done) {
          buffered += decoder.decode()
          return yield* Effect.fail(
            connectionLost(
              buffered.length === 0
                ? "The physical-session source completed unexpectedly."
                : "The physical-session source ended with a partial frame.",
            ),
          )
        }
        buffered += decoder.decode(part.value, { stream: true })
        let boundary = buffered.indexOf("\n\n")
        while (boundary >= 0) {
          const block = buffered.slice(0, boundary)
          buffered = buffered.slice(boundary + 2)
          boundary = buffered.indexOf("\n\n")
          if (block.startsWith(":")) continue
          const frame = yield* Effect.try({
            try: () => {
              const parsed = parseSseEvent(block)
              const decoded = decodePhysicalSessionFrame(
                decodeJson(parsed.data),
              )
              if (parsed.event !== decoded.kind) {
                throw new Error(
                  "The physical-session SSE event name does not match its frame.",
                )
              }
              return decoded
            },
            catch: (cause) => sessionError("source-failed", cause),
          })
          const accepted = yield* input.accept(frame, resumed && first)
          if (first) {
            first = false
            yield* attached
          }
          if (!accepted) return undefined
        }
      }
    })

  const reacquire = acquire.pipe(
    Effect.timeout(reattachDeadline),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(
        connectionLost("The physical-session source did not answer in time."),
      ),
    ),
  )
  const attach = (resumed: boolean, attached: Effect.Effect<void>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const acquired = yield* Effect.exit(
          restore(resumed ? reacquire : acquire),
        )
        if (Exit.isFailure(acquired)) {
          return yield* Effect.failCause(acquired.cause)
        }
        const reader = acquired.value
        const body = yield* Effect.exit(
          restore(consume(reader, resumed, attached)),
        )
        yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
        if (Exit.isFailure(body)) return yield* Effect.failCause(body.cause)
        return body.value
      }),
    )

  return Effect.gen(function* () {
    let attempt = 0
    let resumed = false
    const attached = Effect.suspend(() => {
      attempt = 0
      return input.connection.restored
    })
    while (true) {
      const outcome = yield* Effect.result(attach(resumed, attached))
      if (Result.isSuccess(outcome)) return outcome.success
      if (
        outcome.failure.code !== "connection-lost" ||
        !(yield* input.connection.resumable)
      ) {
        return yield* Effect.fail(outcome.failure)
      }
      yield* input.connection.lost
      yield* awaitReattach(attempt, input.connection.retryRequests)
      attempt += 1
      resumed = true
    }
  })
}

const replayExit = <A, E>(exit: Exit.Exit<A, E>): Effect.Effect<A, E> =>
  Exit.isSuccess(exit)
    ? Effect.succeed(exit.value)
    : Effect.failCause(exit.cause)

const finalizerExit = <E>(exit: Exit.Exit<void, E>): Exit.Exit<void> => {
  if (Exit.isSuccess(exit)) return Exit.void
  return Exit.failCause(
    Cause.fromReasons(
      exit.cause.reasons.map((reason) =>
        Cause.isFailReason(reason) ? Cause.makeDieReason(reason.error) : reason,
      ),
    ),
  )
}

const combineFailureExits = (
  exits: ReadonlyArray<Exit.Exit<void>>,
): Exit.Exit<void> => {
  const causes = exits.filter(Exit.isFailure).map((exit) => exit.cause)
  const first = causes[0]
  return first === undefined
    ? Exit.void
    : Exit.failCause(
        causes
          .slice(1)
          .reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

export interface OuterClientLiveGatewaySession {
  readonly initialServer: OuterClientServerReadinessInput
  readonly gatewayOrigin: string
  readonly hostLayer: Layer.Layer<OuterHostReadiness | OuterHostAuthentication>
  readonly partitionProducer: OuterClientPartitionProducer
  readonly terminal: Effect.Effect<
    never,
    OuterClientLiveGatewaySessionError | OuterContractUpdateRequired
  >
  readonly connectivity: OuterHostConnectivityService
  readonly defaultSpace: Effect.Effect<Option.Option<string>>
  readonly startFailure: Effect.Effect<
    Option.Option<OuterClientLiveGatewaySessionError>
  >
  readonly signIn: (input: {
    readonly userId: string
    readonly password: string
  }) => Effect.Effect<boolean>
  readonly pairSignIn: (code: string) => Effect.Effect<PairSignInResult>
}

export type PairSignInResult =
  | { readonly kind: "signed-in" }
  | { readonly kind: "refused"; readonly message: string }

const PairSignInRefusalSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

const pairSignInRefusal = (body: unknown): PairSignInResult => ({
  kind: "refused",
  message: Option.match(
    Schema.decodeUnknownOption(PairSignInRefusalSchema)(body),
    {
      onNone: () => "That link did not work. Make a new one and try again.",
      onSome: (refusal) => refusal.data.message,
    },
  ),
})

const sessionDiagnosticVerificationReceipts = new WeakMap<
  OuterClientLiveGatewaySession,
  OuterClientHostSessionDiagnosticVerificationReceipt
>()

export function inspectCurrentOuterClientLiveGatewaySessionDiagnosticVerification(
  session: OuterClientLiveGatewaySession,
): OuterClientHostSessionDiagnosticVerificationReceipt | undefined {
  return sessionDiagnosticVerificationReceipts.get(session)
}

type LiveGatewaySessionMode = "ordinary" | "diagnostic-verification"

const makeOuterClientLiveGatewaySessionCore = (
  mode: LiveGatewaySessionMode,
): Effect.Effect<
  OuterClientLiveGatewaySession,
  OuterClientLiveGatewaySessionError,
  Scope.Scope | Crypto.Crypto
> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const cryptoService = yield* Crypto.Crypto
      const applicationScope = yield* Scope.make("sequential")
      const lifecyclePermit = yield* Semaphore.make(1)
      const snapshotAccepted = yield* Deferred.make<void>()
      const cleanupCompleted = yield* Deferred.make<Exit.Exit<void>>()
      const contractRefusal = yield* Deferred.make<
        never,
        OuterContractUpdateRequired
      >()
      const reportRefusal = (cause: unknown): Effect.Effect<void> =>
        cause instanceof OuterContractUpdateRequired
          ? Deferred.fail(contractRefusal, cause).pipe(Effect.asVoid)
          : Effect.void
      const runtimeOwners = new Set<RuntimeOwner>()
      const connected = yield* SubscriptionRef.make(true)
      const retryRequests = yield* Queue.unbounded<void>()
      let accepting = true
      let cleanupStarted = false
      let opened: WebGatewayPhysicalSessionOpen | undefined
      let gatewayHost: GatewayHostApi | undefined
      let gatewayHandle: GatewayHostHandle | undefined
      let sourceWorker:
        | Fiber.Fiber<void, OuterClientLiveGatewaySessionError>
        | undefined
      let completedSession: OuterClientLiveGatewaySession | undefined
      let currentFrame: IdentityFrame | undefined
      let currentRuntime: RuntimeOwner | undefined
      let defaultSpace: string | null = null
      let startFailure: OuterClientLiveGatewaySessionError | undefined
      const frameRetirementBarriers = new WeakMap<IdentityFrame, RuntimeOwner>()

      const superviseRuntimeOwnerRetirement = (
        owner: RuntimeOwner,
      ): Effect.Effect<void> =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const start = yield* lifecyclePermit.withPermit(
              Effect.sync(() => {
                if (owner.retirementStarted) return false
                owner.retirementStarted = true
                owner.accepting = false
                if (owner.activeBindings === 0) {
                  Deferred.doneUnsafe(owner.drained, Effect.void)
                }
                return true
              }),
            )
            if (!start) return undefined
            yield* Effect.gen(function* () {
              yield* Deferred.await(owner.drained)
              const disposal = yield* Effect.exit(
                Effect.promise(() => owner.client.dispose()).pipe(
                  Effect.asVoid,
                ),
              )
              yield* lifecyclePermit.withPermit(
                Effect.sync(() => {
                  if (Exit.isSuccess(disposal)) runtimeOwners.delete(owner)
                }),
              )
              yield* Deferred.succeed(owner.retired, disposal)
            }).pipe(Effect.forkIn(applicationScope))
            return undefined
          }),
        )

      const claimRuntimeOwnerFailure = (
        owner: RuntimeOwner,
      ): Effect.Effect<boolean> =>
        lifecyclePermit.withPermit(
          Effect.sync(() => {
            if (owner.retirementFailureReported) return false
            owner.retirementFailureReported = true
            runtimeOwners.delete(owner)
            return true
          }),
        )

      const runtimeOwnerCleanupExit = (
        owner: RuntimeOwner,
      ): Effect.Effect<Exit.Exit<void>> =>
        Effect.gen(function* () {
          yield* superviseRuntimeOwnerRetirement(owner)
          const retirement = yield* Deferred.await(owner.retired)
          if (Exit.isSuccess(retirement)) return retirement
          return (yield* claimRuntimeOwnerFailure(owner))
            ? retirement
            : Exit.void
        })

      const detachCurrentRuntime = lifecyclePermit.withPermit(
        Effect.sync(() => {
          const owner = currentRuntime
          currentRuntime = undefined
          if (owner !== undefined) owner.accepting = false
          return owner
        }),
      )

      const cleanup = Effect.uninterruptible(
        Effect.gen(function* () {
          const start = yield* lifecyclePermit.withPermit(
            Effect.sync(() => {
              if (cleanupStarted) return false
              cleanupStarted = true
              accepting = false
              if (completedSession !== undefined) {
                sessionDiagnosticVerificationReceipts.delete(completedSession)
              }
              return true
            }),
          )
          if (!start) {
            return yield* Deferred.await(cleanupCompleted).pipe(
              Effect.flatMap(replayExit),
            )
          }
          if (sourceWorker !== undefined) {
            yield* Fiber.interrupt(sourceWorker)
            yield* Fiber.await(sourceWorker)
          }
          const detached = yield* detachCurrentRuntime
          const remaining = Array.from(runtimeOwners).filter(
            (owner) => owner !== detached,
          )
          const owners = yield* Effect.forEach(
            detached === undefined ? remaining : [detached, ...remaining],
            runtimeOwnerCleanupExit,
          )
          const hostExit = yield* Effect.exit(
            gatewayHost === undefined || gatewayHandle === undefined
              ? Effect.void
              : gatewayHost.release(gatewayHandle),
          )
          const physicalExit = yield* Effect.exit(
            opened === undefined ? Effect.void : deletePhysicalSession(opened),
          )
          const scopeExit = yield* Effect.exit(
            Scope.close(applicationScope, Exit.void),
          )
          const result = combineFailureExits([
            ...owners.map(finalizerExit),
            finalizerExit(hostExit),
            finalizerExit(physicalExit),
            finalizerExit(scopeExit),
          ])
          yield* Deferred.succeed(cleanupCompleted, result)
          return yield* replayExit(result)
        }),
      )
      yield* Effect.addFinalizer(() => cleanup)

      const openPhysicalSession = (
        attempt: number,
      ): Effect.Effect<
        WebGatewayPhysicalSessionOpen,
        OuterClientLiveGatewaySessionError
      > =>
        postJson({
          endpoint: WEB_GATEWAY_PHYSICAL_SESSION_ROUTE_PREFIX,
          body: {},
          decode: decodePhysicalSessionOpenResponse,
          code: "physical-session-failed",
        }).pipe(
          Effect.map((response) => response.data),
          Effect.catch((error) =>
            gatewayStillStarting(error)
              ? awaitReattach(attempt, retryRequests).pipe(
                  Effect.andThen(openPhysicalSession(attempt + 1)),
                )
              : Effect.fail(error),
          ),
        )

      const setup = Effect.gen(function* () {
        const physical = yield* restore(openPhysicalSession(0))
        opened = physical
        const host = yield* makeGatewayHost({
          adapter: makePlatformAdapter({
            session: physical,
            isCurrent: () => accepting,
          }),
        }).pipe(Effect.provideService(Crypto.Crypto, cryptoService))
        gatewayHost = host
        const expected = expectedIdentity(physical)
        const handle = yield* restore(
          host.attach({
            target: {
              kind: "explicit",
              url: physical.selectedGateway.registration.url,
            },
            expected,
          }),
        ).pipe(
          Effect.mapError((cause) =>
            sessionError("gateway-unavailable", cause),
          ),
        )
        gatewayHandle = handle

        const gatewayUrl = browserGatewayUrl(
          physical.selectedGateway.registration.url,
        )
        const challenge = freshChallenge(physical, {
          challengeId: yield* cryptoService.randomUUIDv4.pipe(Effect.orDie),
          nonce: yield* cryptoService.randomUUIDv4.pipe(Effect.orDie),
        })
        const attestation = yield* restore(
          postJson({
            endpoint: urlFor(gatewayUrl, physical.routes.handshake),
            body: challenge,
            decode: decodeHandshakeResponse,
            code: "handshake-failed",
          }).pipe(Effect.map((response) => response.data)),
        )

        const userRuntimeReadiness = (input: {
          readonly generation: GatewayClientIdentityGeneration
          readonly userId: UsersAuthStableUserId
        }) =>
          Effect.uninterruptibleMask((restoreRuntime) =>
            Effect.gen(function* () {
              const current = yield* lifecyclePermit.withPermit(
                Effect.sync(() => {
                  const observed = currentFrame
                  return accepting &&
                    observed?.auth.authentication.kind === "authenticated" &&
                    observed.auth.authentication.userId === input.userId &&
                    sameGeneration(
                      observed.identityGeneration,
                      input.generation,
                    )
                    ? {
                        frame: observed,
                        predecessor: frameRetirementBarriers.get(observed),
                      }
                    : undefined
                }),
              )
              if (
                current === undefined ||
                current.frame.auth.credential === null
              ) {
                return yield* Effect.fail(
                  sessionError(
                    "runtime-readiness-failed",
                    "Runtime readiness requires the exact current authenticated frame.",
                  ),
                )
              }
              if (current.predecessor !== undefined) {
                const retirement = yield* Deferred.await(
                  current.predecessor.retired,
                )
                if (Exit.isFailure(retirement)) {
                  const claimed = yield* claimRuntimeOwnerFailure(
                    current.predecessor,
                  )
                  return yield* Effect.fail(
                    sessionError(
                      "runtime-readiness-failed",
                      claimed
                        ? retirement.cause
                        : "The predecessor retirement failure was already reported.",
                    ),
                  )
                }
              }
              const frame = yield* lifecyclePermit.withPermit(
                Effect.sync(() => {
                  const observed = currentFrame
                  return accepting &&
                    observed === current.frame &&
                    observed.auth.authentication.kind === "authenticated" &&
                    observed.auth.authentication.userId === input.userId &&
                    sameGeneration(
                      observed.identityGeneration,
                      input.generation,
                    )
                    ? observed
                    : undefined
                }),
              )
              if (frame === undefined || frame.auth.credential === null) {
                return yield* Effect.fail(
                  sessionError(
                    "runtime-readiness-failed",
                    "The authenticated generation changed while its predecessor retired.",
                  ),
                )
              }
              const existing = yield* lifecyclePermit.withPermit(
                Effect.sync(() => currentRuntime),
              )
              if (
                existing !== undefined &&
                existing.accepting &&
                sameGeneration(existing.generation, input.generation)
              ) {
                return undefined
              }
              const requireCurrentFrame = lifecyclePermit
                .withPermit(
                  Effect.sync(() => {
                    const observed = currentFrame
                    return accepting &&
                      observed === frame &&
                      observed.auth.authentication.kind === "authenticated" &&
                      observed.auth.credential !== null &&
                      observed.auth.authentication.userId === input.userId &&
                      sameGeneration(
                        observed.identityGeneration,
                        input.generation,
                      )
                      ? observed
                      : undefined
                  }),
                )
                .pipe(
                  Effect.flatMap((observed) =>
                    observed === undefined
                      ? Effect.fail(
                          sessionError(
                            "runtime-readiness-failed",
                            "The authenticated generation changed during runtime readiness.",
                          ),
                        )
                      : Effect.succeed(observed),
                  ),
                )
              const gatewayBaseUrl = browserGatewayUrl(
                frame.selectedGateway.registration.url,
              )
              const client = OuterClient.make({
                baseUrl: gatewayBaseUrl,
                authToken: frame.auth.credential.token,
                clientKind: "web",
                onContractRefusal: (refusal) =>
                  Effect.runFork(reportRefusal(refusal)),
              })
              const socketReads = makeSocketReads(client.runtime.connection)
              const sharedReads = shareConcurrentGatewayReads(
                makeClientGatewayFetch({
                  baseUrl: gatewayBaseUrl,
                  token: frame.auth.credential.token,
                  reads: socketReads,
                }),
                socketReads,
              )
              const gatewayRequest = sharedReads.request
              const request: ClientGatewayFetch = (gatewayInput) =>
                Effect.runPromise(
                  Effect.tryPromise({
                    try: () => gatewayRequest(gatewayInput),
                    catch: (cause) => cause,
                  }).pipe(Effect.tapError(reportRefusal)),
                )
              const catalogRefresh = yield* Effect.forkChild(
                refreshOuterClientSessionCatalog(request),
              )
              const spaceThread = makeWebSpaceThread({
                request,
                live: makeRuntimeSocketSpaceThreadLive(client.runtime),
                gatewayUrl: (path) => new URL(path, gatewayBaseUrl).toString(),
              })
              const defaultSpaceKnown =
                yield* Deferred.make<Option.Option<string>>()
              yield* Effect.forkIn(
                spaceThread.prefetch(Deferred.await(defaultSpaceKnown)),
                applicationScope,
              )
              const preparationExit = yield* Effect.exit(
                restoreRuntime(
                  requireCurrentFrame.pipe(
                    Effect.andThen(
                      Effect.all(
                        [
                          requestRuntimePersonId({
                            client,
                            userId: input.userId,
                          }),
                          prepareRuntimeOnceStarted(client),
                        ],
                        { concurrency: 2 },
                      ),
                    ),
                    Effect.tap(([person]) =>
                      Effect.sync(() => {
                        defaultSpace = person.defaultSpace
                      }),
                    ),
                    Effect.onExit(() =>
                      Deferred.succeed(
                        defaultSpaceKnown,
                        Option.fromNullishOr(defaultSpace),
                      ),
                    ),
                    Effect.tap(() => requireCurrentFrame),
                    Effect.tapError(reportRefusal),
                  ),
                ),
              )
              if (Exit.isFailure(preparationExit)) {
                const disposal = yield* Effect.exit(
                  Effect.promise(() => client.dispose()),
                )
                return yield* Effect.failCause(
                  Exit.isFailure(disposal)
                    ? Cause.combine(preparationExit.cause, disposal.cause)
                    : preparationExit.cause,
                )
              }
              yield* Effect.yieldNow
              client.runtime.subscribe(sharedReads.observe)
              client.runtime.connection.subscribeState(() => {
                if (!client.runtime.connection.isConnected())
                  returnToSignInWhenSignInEnded(request)
              })
              yield* Fiber.join(catalogRefresh)
              const changes = runtimeSocketChanges(client.runtime, socketReads)
              const owner: RuntimeOwner = {
                generation: frame.identityGeneration,
                client,
                setupLayer: makeWebSetupLayer({
                  request,
                  live: changes,
                  mainHere: defaultSpace !== null,
                  readExecutionSettings: spaceThread.readExecutionSettings,
                }),
                creationLayer: makeShellCreationLayer({
                  request,
                  live: {
                    ...changes,
                    subscribeResumed: runtimeSocketReconnects(
                      client.runtime.connection,
                    ),
                  },
                  sessionCatalog: outerClientSessionCatalog,
                  readExecutionSettings: spaceThread.readExecutionSettings,
                }),
                spaceThreadLayer: spaceThread.layer,
                gatewayFeatureLayer: makeWebGatewayFeatureLayer({
                  request,
                  cryptoService,
                  live: changes,
                }),
                appSettingsLayer: makeShellAppSettingsLayer({
                  baseUrl: gatewayBaseUrl,
                  userId: input.userId,
                  signOut: signOutAndReturnToSignIn(
                    physical.routes.logout,
                  ).pipe(Effect.tapError(reportRefusal)),
                }),
                drained: yield* Deferred.make<void>(),
                retired: yield* Deferred.make<Exit.Exit<void>>(),
                accepting: true,
                activeBindings: 0,
                retirementStarted: false,
                retirementFailureReported: false,
              }
              const installed = yield* lifecyclePermit.withPermit(
                Effect.sync(() => {
                  if (
                    !accepting ||
                    currentRuntime !== undefined ||
                    currentFrame !== frame
                  ) {
                    return false
                  }
                  currentRuntime = owner
                  runtimeOwners.add(owner)
                  return true
                }),
              )
              if (!installed) {
                const staleCause = Cause.fail(
                  sessionError(
                    "runtime-readiness-failed",
                    "The authenticated generation changed during runtime readiness.",
                  ),
                )
                const disposal = yield* Effect.exit(
                  Effect.promise(() => client.dispose()),
                )
                return yield* Effect.failCause(
                  Exit.isFailure(disposal)
                    ? Cause.combine(staleCause, disposal.cause)
                    : staleCause,
                )
              }
              return undefined
            }),
          ).pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (error instanceof OuterClientLiveGatewaySessionError)
                  startFailure = error
              }),
            ),
          )

        const identityContext = yield* restore(
          Scope.provide(applicationScope)(
            Layer.build(
              gatewayClientIdentityHostLayer({ userRuntimeReadiness }).pipe(
                Layer.provide(Layer.succeed(GatewayHost, host)),
              ),
            ),
          ),
        )
        const identitySession = Context.get(
          identityContext,
          GatewayClientIdentityHostSession,
        )
        const identitySource = Context.get(
          identityContext,
          GatewayClientIdentitySource,
        )
        const selectedGeneration = yield* restore(
          identitySession.selectConnection({
            handle,
            expected,
            handshake: {
              challenge,
              attestation,
              verifier: gatewayRegistryCryptographicVerifier,
              verifiedAt: new Date().toISOString(),
            },
          }),
        ).pipe(
          Effect.mapError((cause) => sessionError("handshake-failed", cause)),
        )

        let previousSequence = 0
        const acceptFrame = (
          frame: WebGatewayPhysicalSessionFrame,
          resumed: boolean,
        ) =>
          Effect.gen(function* () {
            if (!accepting) return false
            if (
              resumed &&
              frame.kind !== "terminal" &&
              frame.sessionId === physical.sessionId &&
              frame.sequence === previousSequence
            ) {
              const current = currentFrame
              if (
                current === undefined ||
                current.sequence !== frame.sequence ||
                !sameSelectedGateway(
                  current.selectedGateway,
                  frame.selectedGateway,
                ) ||
                !sameGeneration(
                  current.identityGeneration,
                  frame.identityGeneration,
                )
              ) {
                return yield* Effect.fail(
                  sessionError(
                    "source-failed",
                    "The resumed physical-session frame differs from the accepted one.",
                  ),
                )
              }
              return true
            }
            if (
              frame.sessionId !== physical.sessionId ||
              frame.sequence !== previousSequence + 1
            ) {
              return yield* Effect.fail(
                sessionError(
                  "source-failed",
                  "The physical-session identity or sequence changed.",
                ),
              )
            }
            previousSequence = frame.sequence
            if (frame.kind === "terminal") {
              return yield* Effect.fail(
                sessionError("source-failed", `terminal:${frame.failure.kind}`),
              )
            }
            if (
              !sameSelectedGateway(
                physical.selectedGateway,
                frame.selectedGateway,
              )
            ) {
              return yield* Effect.fail(
                sessionError(
                  "source-failed",
                  "Physical-session Gateway selection changed without replacement.",
                ),
              )
            }
            if (frame.kind === "snapshot") {
              if (
                frame.sequence !== 1 ||
                !sameGeneration(frame.identityGeneration, selectedGeneration) ||
                frame.auth.authentication.kind !== "unauthenticated"
              ) {
                return yield* Effect.fail(
                  sessionError(
                    "source-failed",
                    "The physical-session snapshot conflicts with the verified connection.",
                  ),
                )
              }
              currentFrame = frame
              yield* Deferred.succeed(snapshotAccepted, undefined)
              return true
            }

            const predecessor = currentFrame
            if (predecessor === undefined) {
              return yield* Effect.fail(
                sessionError(
                  "source-failed",
                  "A live frame preceded the snapshot.",
                ),
              )
            }
            const transition = yield* lifecyclePermit.withPermit(
              Effect.sync(() => {
                if (!accepting || currentFrame !== predecessor) {
                  return { accepted: false }
                }
                const retiredOwner =
                  predecessor.auth.authentication.kind === "authenticated"
                    ? currentRuntime
                    : undefined
                const retirementBarrier =
                  retiredOwner ?? frameRetirementBarriers.get(predecessor)
                if (retiredOwner !== undefined) {
                  currentRuntime = undefined
                  retiredOwner.accepting = false
                }
                currentFrame = frame
                if (retirementBarrier !== undefined) {
                  frameRetirementBarriers.set(frame, retirementBarrier)
                }
                return { accepted: true, retiredOwner }
              }),
            )
            if (!transition.accepted) return false
            if (transition.retiredOwner !== undefined) {
              yield* superviseRuntimeOwnerRetirement(transition.retiredOwner)
            }
            const recorded =
              frame.auth.authentication.kind === "authenticated"
                ? yield* identitySession
                    .recordAuthenticated(frame.auth.authentication.userId)
                    .pipe(
                      Effect.mapError((cause) =>
                        sessionError("source-failed", cause),
                      ),
                    )
                : yield* identitySession.recordUnauthenticated.pipe(
                    Effect.mapError((cause) =>
                      sessionError("source-failed", cause),
                    ),
                  )
            if (!sameGeneration(recorded, frame.identityGeneration)) {
              return yield* Effect.fail(
                sessionError(
                  "source-failed",
                  "The physical frame does not match the Gate-owned generation.",
                ),
              )
            }
            return true
          })

        const refusedAfterSourceEnded = Effect.gen(function* () {
          if (!(yield* Deferred.isDone(contractRefusal))) {
            yield* Effect.tryPromise({
              try: (signal) =>
                webGatewayFetch(urlFor(gatewayUrl, gatewayVersionPath), {
                  method: "GET",
                  redirect: "error",
                  signal,
                }).then((response) => response.body?.cancel()),
              catch: (cause) => cause,
            }).pipe(Effect.tapError(reportRefusal), Effect.ignore)
          }
          return yield* Deferred.isDone(contractRefusal)
        })

        const worker = yield* Effect.uninterruptible(
          Effect.interruptible(
            readPhysicalFrames({
              session: physical,
              accept: acceptFrame,
              connection: {
                lost: SubscriptionRef.set(connected, false),
                restored: SubscriptionRef.set(connected, true),
                resumable: Effect.sync(
                  () => accepting && currentFrame !== undefined,
                ),
                retryRequests,
              },
            }).pipe(
              Effect.catchCause((cause) => {
                if (Cause.hasInterruptsOnly(cause)) {
                  return Effect.interrupt
                }
                if (accepting) {
                  return refusedAfterSourceEnded.pipe(
                    Effect.flatMap((refused) =>
                      refused
                        ? Effect.never
                        : identitySession
                            .sourceFailed(cause)
                            .pipe(Effect.andThen(Effect.failCause(cause))),
                    ),
                  )
                }
                return Effect.void
              }),
              Effect.tap(() =>
                accepting
                  ? identitySession.complete.pipe(
                      Effect.andThen(
                        Effect.fail(
                          sessionError(
                            "source-failed",
                            "The physical-session worker completed unexpectedly.",
                          ),
                        ),
                      ),
                    )
                  : Effect.void,
              ),
            ),
          ).pipe(
            Effect.forkIn(applicationScope),
            Effect.tap((forked) =>
              Effect.sync(() => {
                sourceWorker = forked
              }),
            ),
          ),
        )
        yield* restore(
          Effect.raceFirst(
            Deferred.await(snapshotAccepted),
            Fiber.join(worker).pipe(
              Effect.flatMap(() =>
                Effect.fail(
                  sessionError(
                    "source-failed",
                    "The physical source ended before its snapshot.",
                  ),
                ),
              ),
            ),
          ),
        )

        const partitionProducer: OuterClientPartitionProducer = () =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const owner = yield* lifecyclePermit.withPermit(
                Effect.sync(() => {
                  const observed = currentRuntime
                  const frame = currentFrame
                  if (
                    !accepting ||
                    observed === undefined ||
                    !observed.accepting ||
                    frame?.auth.authentication.kind !== "authenticated" ||
                    !sameGeneration(
                      observed.generation,
                      frame.identityGeneration,
                    )
                  ) {
                    return undefined
                  }
                  observed.activeBindings += 1
                  return observed
                }),
              )
              if (owner === undefined) {
                return yield* Effect.die(
                  new Error(
                    "The Web live Task observer producer has no current authenticated generation.",
                  ),
                )
              }
              let retired = false
              const retire = Effect.uninterruptible(
                Effect.suspend(() => {
                  if (retired) return Effect.void
                  retired = true
                  return lifecyclePermit.withPermit(
                    Effect.sync(() => {
                      owner.activeBindings -= 1
                      if (!owner.accepting && owner.activeBindings === 0) {
                        Deferred.doneUnsafe(owner.drained, Effect.void)
                      }
                    }),
                  )
                }),
              )
              return Object.freeze({
                layer: Layer.mergeAll(
                  owner.setupLayer,
                  owner.creationLayer,
                  owner.spaceThreadLayer,
                  owner.gatewayFeatureLayer,
                  owner.appSettingsLayer,
                ),
                retire,
              })
            }),
          )

        const hostVerification =
          mode === "diagnostic-verification"
            ? yield* makeOuterClientGateIdentityHostVerification
            : undefined
        const hostLayer = (
          hostVerification === undefined
            ? makeOuterClientGateIdentityHostLayer
            : hostVerification.layer
        ).pipe(
          Layer.provide(
            Layer.succeed(GatewayClientIdentitySource, identitySource),
          ),
        )
        const terminal = Effect.raceFirst(
          Fiber.await(worker).pipe(
            Effect.flatMap((exit) => {
              if (
                Exit.isFailure(exit) &&
                !Cause.hasInterruptsOnly(exit.cause)
              ) {
                return Effect.failCause(exit.cause)
              }
              return Effect.never
            }),
          ),
          Deferred.await(contractRefusal),
        )
        const completed = Object.freeze({
          initialServer: decodeInitialServer({
            version: 1,
            cachedContext: "absent",
          }),
          gatewayOrigin: gatewayUrl,
          hostLayer,
          partitionProducer,
          terminal,
          connectivity: Object.freeze({
            changes: SubscriptionRef.changes(connected).pipe(
              Stream.changes,
              Stream.map((value) =>
                Object.freeze({ version: 1 as const, connected: value }),
              ),
            ),
            retry: Queue.offer(retryRequests, undefined).pipe(Effect.asVoid),
          }),
          defaultSpace: Effect.sync(() => Option.fromNullishOr(defaultSpace)),
          startFailure: Effect.sync(() => Option.fromNullishOr(startFailure)),
          signIn: (credentials: {
            readonly userId: string
            readonly password: string
          }) =>
            Effect.tryPromise({
              try: (signal) =>
                webGatewayFetch(physical.routes.login, {
                  method: "POST",
                  credentials: "include",
                  redirect: "error",
                  headers: {
                    accept: "application/json",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    ...credentials,
                    name: webSignInName(),
                  }),
                  signal,
                }),
              catch: (cause) => cause,
            }).pipe(
              Effect.tapError(reportRefusal),
              Effect.map((response) => response.ok),
              Effect.orElseSucceed(() => false),
            ),
          pairSignIn: (code: string) =>
            Effect.tryPromise({
              try: async (signal) => {
                const response = await webGatewayFetch(physical.routes.pair, {
                  method: "POST",
                  credentials: "include",
                  redirect: "error",
                  headers: {
                    accept: "application/json",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ code, name: webSignInName() }),
                  signal,
                })
                return response.ok
                  ? ({ kind: "signed-in" } as const)
                  : pairSignInRefusal(await response.json().catch(() => null))
              },
              catch: (cause) => cause,
            }).pipe(
              Effect.orElseSucceed(
                (): PairSignInResult => ({
                  kind: "refused",
                  message: "Outer could not reach its Gateway. Try again.",
                }),
              ),
            ),
        })
        completedSession = completed
        if (hostVerification !== undefined) {
          sessionDiagnosticVerificationReceipts.set(
            completed,
            hostVerification.receipt,
          )
        }
        return completed
      })

      return yield* restore(setup).pipe(Effect.onError(() => cleanup))
    }),
  )

export const makeOuterClientLiveGatewaySession =
  makeOuterClientLiveGatewaySessionCore("ordinary")

export const makeOuterClientLiveGatewaySessionWithDiagnosticVerification =
  makeOuterClientLiveGatewaySessionCore("diagnostic-verification")
