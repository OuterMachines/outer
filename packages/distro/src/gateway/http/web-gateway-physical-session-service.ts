import { UsersAuthService } from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type {
  AuthLoginInput,
  GatewayLoginResult,
} from "@outer/gate/contracts/users-auth"
import type { PairingSignInInput } from "@outer/gate/contracts/device-pairing"
import { PairingCodeRefused } from "#outer/pairing/device-pairings"
import {
  type WebGatewayPhysicalSessionAuthState,
  type WebGatewayPhysicalSessionFrame,
  type WebGatewayPhysicalSessionId,
  type WebGatewayPhysicalSessionOpen,
  type WebGatewayPhysicalSessionSelectedGateway,
  WebGatewayPhysicalSessionIdSchema,
  WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION,
  webGatewayPhysicalSessionRoutes,
} from "@outer/gate/contracts/web-gateway-physical-session"
import {
  Context,
  Data,
  Effect,
  Layer,
  Semaphore,
  Stream,
  SubscriptionRef,
  Schema,
} from "effect"

export class WebGatewayPhysicalSessionError extends Data.TaggedError(
  "WebGatewayPhysicalSessionError",
)<{
  readonly code:
    | "authentication_failed"
    | "session_not_found"
    | "session_released"
    | "sequence_exhausted"
  readonly message: string
  readonly cause?: unknown
}> {}

type ActiveSession = {
  readonly sessionId: WebGatewayPhysicalSessionId
  readonly selectedGateway: WebGatewayPhysicalSessionSelectedGateway
  readonly openedAt: string
  readonly state: SubscriptionRef.SubscriptionRef<WebGatewayPhysicalSessionFrame>
  remembered: WebGatewayPhysicalSessionAuthState | null
  released: boolean
}

const WEB_GATEWAY_PHYSICAL_SESSION_LIVE_LIMIT = 32

type WebGatewayPhysicalSessionServiceApi = {
  readonly open: (
    selectedGateway: WebGatewayPhysicalSessionSelectedGateway,
    rememberedToken: string | null,
  ) => Effect.Effect<
    WebGatewayPhysicalSessionOpen,
    WebGatewayPhysicalSessionError
  >
  readonly observe: (
    sessionId: WebGatewayPhysicalSessionId,
  ) => Effect.Effect<
    Stream.Stream<WebGatewayPhysicalSessionFrame>,
    WebGatewayPhysicalSessionError
  >
  readonly login: (
    sessionId: WebGatewayPhysicalSessionId,
    input: AuthLoginInput,
  ) => Effect.Effect<string, WebGatewayPhysicalSessionError>
  readonly pairSignIn: (
    sessionId: WebGatewayPhysicalSessionId,
    input: PairingSignInInput,
  ) => Effect.Effect<
    string,
    WebGatewayPhysicalSessionError | PairingCodeRefused
  >
  readonly logout: (
    sessionId: WebGatewayPhysicalSessionId,
  ) => Effect.Effect<void, WebGatewayPhysicalSessionError>
  readonly release: (
    sessionId: WebGatewayPhysicalSessionId,
  ) => Effect.Effect<void, WebGatewayPhysicalSessionError>
}

export class WebGatewayPhysicalSessionService extends Context.Service<
  WebGatewayPhysicalSessionService,
  WebGatewayPhysicalSessionServiceApi
>()("@outer/distro/WebGatewayPhysicalSessionService") {}

function sessionError(
  code: WebGatewayPhysicalSessionError["code"],
  message: string,
  cause?: unknown,
) {
  return new WebGatewayPhysicalSessionError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function nextSequence(frame: WebGatewayPhysicalSessionFrame) {
  if (!Number.isSafeInteger(frame.sequence + 1)) {
    return Effect.fail(
      sessionError(
        "sequence_exhausted",
        "The physical-session sequence is exhausted.",
      ),
    )
  }
  return Effect.succeed(frame.sequence + 1)
}

function liveFrame(
  session: ActiveSession,
  sequence: number,
  auth: WebGatewayPhysicalSessionAuthState,
): WebGatewayPhysicalSessionFrame {
  return {
    schemaVersion: WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION,
    kind: "live",
    sessionId: session.sessionId,
    sequence,
    emittedAt: new Date().toISOString(),
    selectedGateway: session.selectedGateway,
    auth,
    identityGeneration: {
      version: 1,
      generation: sequence,
      gatewayContextIdentityId:
        session.selectedGateway.gatewayContext.contextIdentityId,
      authentication: auth.authentication,
    },
  }
}

function terminalFrame(
  session: ActiveSession,
  sequence: number,
  kind: "released" | "replaced" | "source-completed" | "source-failed",
): WebGatewayPhysicalSessionFrame {
  return {
    schemaVersion: WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION,
    kind: "terminal",
    sessionId: session.sessionId,
    sequence,
    emittedAt: new Date().toISOString(),
    failure: { kind, redacted: true },
  }
}

function activeAuth(frame: WebGatewayPhysicalSessionFrame) {
  return frame.kind === "terminal"
    ? Effect.fail(sessionError("session_released", "The session is terminal."))
    : Effect.succeed(frame.auth)
}

export const webGatewayPhysicalSessionServiceLayer = Layer.effect(
  WebGatewayPhysicalSessionService,
  Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const gate = yield* Semaphore.make(1)
    const sessions = new Map<WebGatewayPhysicalSessionId, ActiveSession>()

    const active = (sessionId: WebGatewayPhysicalSessionId) => {
      const session = sessions.get(sessionId)
      return session && !session.released
        ? Effect.succeed(session)
        : Effect.fail(
            sessionError(
              session?.released ? "session_released" : "session_not_found",
              "The exact Web Gateway physical session is unavailable.",
            ),
          )
    }

    const terminate = (
      session: ActiveSession,
      kind: "released" | "replaced" | "source-completed" | "source-failed",
    ) =>
      Effect.gen(function* () {
        if (session.released) return
        const frame = yield* SubscriptionRef.get(session.state)
        const sequence = yield* nextSequence(frame)
        session.released = true
        sessions.delete(session.sessionId)
        yield* SubscriptionRef.set(
          session.state,
          terminalFrame(session, sequence, kind),
        )
      })

    const evictionCandidate = Effect.gen(function* () {
      const live = [...sessions.values()].filter((session) => !session.released)
      if (live.length < WEB_GATEWAY_PHYSICAL_SESSION_LIVE_LIMIT) return null
      for (const session of live) {
        const frame = yield* SubscriptionRef.get(session.state)
        if (frame.kind !== "terminal" && frame.auth.credential === null)
          return session
      }
      return live[0] ?? null
    })

    const rememberedAuth = (
      rememberedToken: string | null,
    ): Effect.Effect<WebGatewayPhysicalSessionAuthState | null> =>
      Effect.gen(function* () {
        if (rememberedToken === null) return null
        const resolved = yield* auth
          .resolveBearerToken(rememberedToken)
          .pipe(Effect.orElseSucceed(() => null))
        const userId = resolved?.localAuthUserId
        const tokenId = resolved?.tokenId
        if (
          resolved === null ||
          resolved === undefined ||
          resolved.authPrincipal !== "user_access_token" ||
          resolved.apiGrant !== undefined ||
          userId === undefined ||
          tokenId === null ||
          tokenId === undefined
        )
          return null
        return {
          authentication: { kind: "authenticated", userId },
          credential: {
            kind: "bearer",
            userId,
            tokenId,
            token: rememberedToken,
          },
        }
      })

    const adoptRemembered = (session: ActiveSession) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const remembered = session.remembered
          if (remembered === null || session.released) return
          session.remembered = null
          const frame = yield* SubscriptionRef.get(session.state)
          if (frame.kind !== "snapshot") return
          yield* publishAuth(session, remembered)
        }),
      )

    const publishAuth = (
      session: ActiveSession,
      auth: WebGatewayPhysicalSessionAuthState,
    ) =>
      Effect.gen(function* () {
        const previous = yield* SubscriptionRef.get(session.state)
        yield* activeAuth(previous)
        const sequence = yield* nextSequence(previous)
        yield* SubscriptionRef.set(
          session.state,
          liveFrame(session, sequence, auth),
        )
      })

    const signIn = <E>(
      sessionId: WebGatewayPhysicalSessionId,
      issue: Effect.Effect<GatewayLoginResult, GatewayUnknownValue>,
      failed: (cause: GatewayUnknownValue) => E,
    ) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const session = yield* active(sessionId)
          const previous = yield* SubscriptionRef.get(session.state)
          const previousAuth = yield* activeAuth(previous)
          if (previousAuth.credential !== null) {
            yield* auth
              .logout({ token: previousAuth.credential.token })
              .pipe(
                Effect.mapError((cause) =>
                  sessionError(
                    "authentication_failed",
                    "The predecessor authentication could not be fenced.",
                    cause,
                  ),
                ),
              )
            yield* publishAuth(session, {
              authentication: { kind: "unauthenticated" },
              credential: null,
            })
          }
          const result = yield* issue.pipe(Effect.mapError(failed))
          yield* publishAuth(session, {
            authentication: {
              kind: "authenticated",
              userId: result.user.id,
            },
            credential: {
              kind: "bearer",
              userId: result.user.id,
              tokenId: result.tokenInfo.id,
              token: result.token,
            },
          })
          return result.token
        }),
      )
    return WebGatewayPhysicalSessionService.of({
      open: (selectedGateway, rememberedToken) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            const evicted = yield* evictionCandidate
            if (evicted !== null) yield* terminate(evicted, "replaced")
            const remembered = yield* rememberedAuth(rememberedToken)
            const sessionId = Schema.decodeUnknownSync(
              WebGatewayPhysicalSessionIdSchema,
            )(`web-session:${crypto.randomUUID()}`)
            const openedAt = new Date().toISOString()
            const initial: WebGatewayPhysicalSessionFrame = {
              schemaVersion: WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION,
              kind: "snapshot",
              sessionId,
              sequence: 1,
              emittedAt: openedAt,
              selectedGateway,
              auth: {
                authentication: { kind: "unauthenticated" },
                credential: null,
              },
              identityGeneration: {
                version: 1,
                generation: 1,
                gatewayContextIdentityId:
                  selectedGateway.gatewayContext.contextIdentityId,
                authentication: { kind: "unauthenticated" },
              },
            }
            const state =
              yield* SubscriptionRef.make<WebGatewayPhysicalSessionFrame>(
                initial,
              )
            const session: ActiveSession = {
              sessionId,
              selectedGateway,
              openedAt,
              state,
              remembered,
              released: false,
            }
            sessions.set(sessionId, session)
            return {
              schemaVersion: WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION,
              sessionId,
              selectedGateway,
              routes: webGatewayPhysicalSessionRoutes(sessionId),
              openedAt,
            }
          }),
        ),
      observe: (sessionId) =>
        Effect.map(active(sessionId), (session) =>
          SubscriptionRef.changes(session.state).pipe(
            Stream.tap((frame) =>
              frame.kind === "snapshot"
                ? adoptRemembered(session).pipe(Effect.ignore)
                : Effect.void,
            ),
            Stream.takeUntil((frame) => frame.kind === "terminal"),
          ),
        ),
      login: (sessionId, input) =>
        signIn(sessionId, auth.login(input), (cause) =>
          sessionError(
            "authentication_failed",
            "Authentication failed.",
            cause,
          ),
        ),
      pairSignIn: (sessionId, input) =>
        signIn(sessionId, auth.signInWithPairing(input), (cause) =>
          cause instanceof PairingCodeRefused
            ? cause
            : sessionError(
                "authentication_failed",
                "Signing in with the code failed.",
                cause,
              ),
        ),
      logout: (sessionId) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            const session = yield* active(sessionId)
            const state = yield* SubscriptionRef.get(session.state)
            const credential = (yield* activeAuth(state)).credential
            if (credential === null) return
            yield* auth
              .logout({ token: credential.token })
              .pipe(
                Effect.mapError((cause) =>
                  sessionError(
                    "authentication_failed",
                    "Authentication release failed.",
                    cause,
                  ),
                ),
              )
            yield* publishAuth(session, {
              authentication: { kind: "unauthenticated" },
              credential: null,
            })
          }),
        ),
      release: (sessionId) =>
        gate.withPermits(1)(
          Effect.flatMap(active(sessionId), (session) =>
            terminate(session, "released"),
          ),
        ),
    })
  }),
)
