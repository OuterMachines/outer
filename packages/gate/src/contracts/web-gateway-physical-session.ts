import {
  GatewayPhysicalSessionSelectedGatewaySchema,
  GatewayClientAuthenticationSchema,
  GatewayClientIdentityGenerationSchema,
} from "@outer/gate/contracts/client-identity"
import { UsersAuthStableUserIdSchema } from "@outer/gate/contracts/users-auth"
import { Schema } from "effect"

export const WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION =
  "outer.web-gateway-physical-session.v1"
export const WEB_GATEWAY_PHYSICAL_SESSION_ROUTE_PREFIX =
  "/__outer/web/client-live/sessions"
export const WEB_GATEWAY_PHYSICAL_SESSION_KEEP_ALIVE_QUERY = "keepAlive"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const BoundedSecretSchema = NonEmptyStringSchema.check(Schema.isMaxLength(8192))
const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

export const WebGatewayPhysicalSessionIdSchema = Schema.String.check(
  Schema.isPattern(
    /^web-session:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  ),
)
export type WebGatewayPhysicalSessionId = Schema.Schema.Type<
  typeof WebGatewayPhysicalSessionIdSchema
>

export const WebGatewayPhysicalSessionSelectedGatewaySchema =
  GatewayPhysicalSessionSelectedGatewaySchema
export type WebGatewayPhysicalSessionSelectedGateway = Schema.Schema.Type<
  typeof WebGatewayPhysicalSessionSelectedGatewaySchema
>

export const WebGatewayPhysicalSessionCredentialSchema = Schema.Struct({
  kind: Schema.Literal("bearer"),
  userId: UsersAuthStableUserIdSchema,
  tokenId: NonEmptyStringSchema,
  token: BoundedSecretSchema,
})
export type WebGatewayPhysicalSessionCredential = Schema.Schema.Type<
  typeof WebGatewayPhysicalSessionCredentialSchema
>

export const WebGatewayPhysicalSessionAuthStateSchema = Schema.Struct({
  authentication: GatewayClientAuthenticationSchema,
  credential: Schema.NullOr(WebGatewayPhysicalSessionCredentialSchema),
}).check(
  Schema.makeFilter((state) => {
    if (state.authentication.kind === "unauthenticated") {
      return state.credential === null
        ? undefined
        : "An unauthenticated session cannot expose a transport credential."
    }
    return state.credential?.userId === state.authentication.userId
      ? undefined
      : "An authenticated session requires the exact user's transport credential."
  }),
)
export type WebGatewayPhysicalSessionAuthState = Schema.Schema.Type<
  typeof WebGatewayPhysicalSessionAuthStateSchema
>

export function webGatewayPhysicalSessionRoutes(
  sessionId: WebGatewayPhysicalSessionId,
) {
  const sessionPath = `${WEB_GATEWAY_PHYSICAL_SESSION_ROUTE_PREFIX}/${encodeURIComponent(sessionId)}`
  return {
    events: `${sessionPath}/events`,
    login: `${sessionPath}/login`,
    pair: `${sessionPath}/pair`,
    logout: `${sessionPath}/logout`,
    release: sessionPath,
    handshake: "/gateway/v1/connectivity/handshake",
    userRuntimeReady: "/gateway/v1/internal/users/me/runtime/ready",
  } as const
}

export const WebGatewayPhysicalSessionRoutesSchema = Schema.Struct({
  events: NonEmptyStringSchema,
  login: NonEmptyStringSchema,
  pair: NonEmptyStringSchema,
  logout: NonEmptyStringSchema,
  release: NonEmptyStringSchema,
  handshake: Schema.Literal("/gateway/v1/connectivity/handshake"),
  userRuntimeReady: Schema.Literal(
    "/gateway/v1/internal/users/me/runtime/ready",
  ),
})

export const WebGatewayPhysicalSessionOpenSchema = Schema.Struct({
  schemaVersion: Schema.Literal(WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION),
  sessionId: WebGatewayPhysicalSessionIdSchema,
  selectedGateway: WebGatewayPhysicalSessionSelectedGatewaySchema,
  routes: WebGatewayPhysicalSessionRoutesSchema,
  openedAt: NonEmptyStringSchema,
}).check(
  Schema.makeFilter((value) => {
    const expected = webGatewayPhysicalSessionRoutes(value.sessionId)
    return value.routes.events === expected.events &&
      value.routes.login === expected.login &&
      value.routes.pair === expected.pair &&
      value.routes.logout === expected.logout &&
      value.routes.release === expected.release &&
      value.routes.handshake === expected.handshake &&
      value.routes.userRuntimeReady === expected.userRuntimeReady
      ? undefined
      : "Physical-session routes must be bound to the exact session identity."
  }),
)
export type WebGatewayPhysicalSessionOpen = Schema.Schema.Type<
  typeof WebGatewayPhysicalSessionOpenSchema
>

const WebGatewayPhysicalSessionFrameFields = {
  schemaVersion: Schema.Literal(WEB_GATEWAY_PHYSICAL_SESSION_SCHEMA_VERSION),
  sessionId: WebGatewayPhysicalSessionIdSchema,
  sequence: PositiveSafeIntegerSchema,
  emittedAt: NonEmptyStringSchema,
}

function identityGenerationError(frame: {
  readonly sequence: number
  readonly selectedGateway: WebGatewayPhysicalSessionSelectedGateway
  readonly auth: WebGatewayPhysicalSessionAuthState
  readonly identityGeneration: Schema.Schema.Type<
    typeof GatewayClientIdentityGenerationSchema
  >
}) {
  const generation = frame.identityGeneration
  const authenticationMatches =
    generation.authentication.kind === frame.auth.authentication.kind &&
    (generation.authentication.kind === "unauthenticated" ||
      (frame.auth.authentication.kind === "authenticated" &&
        generation.authentication.userId === frame.auth.authentication.userId))
  return generation.generation === frame.sequence &&
    generation.gatewayContextIdentityId ===
      frame.selectedGateway.gatewayContext.contextIdentityId &&
    authenticationMatches
    ? undefined
    : "The SDK identity generation must bind the exact session sequence, Gateway Context, and authentication."
}

export const WebGatewayPhysicalSessionSnapshotFrameSchema = Schema.Struct({
  ...WebGatewayPhysicalSessionFrameFields,
  kind: Schema.Literal("snapshot"),
  selectedGateway: WebGatewayPhysicalSessionSelectedGatewaySchema,
  auth: WebGatewayPhysicalSessionAuthStateSchema,
  identityGeneration: GatewayClientIdentityGenerationSchema,
}).check(Schema.makeFilter(identityGenerationError))
export const WebGatewayPhysicalSessionLiveFrameSchema = Schema.Struct({
  ...WebGatewayPhysicalSessionFrameFields,
  kind: Schema.Literal("live"),
  selectedGateway: WebGatewayPhysicalSessionSelectedGatewaySchema,
  auth: WebGatewayPhysicalSessionAuthStateSchema,
  identityGeneration: GatewayClientIdentityGenerationSchema,
}).check(Schema.makeFilter(identityGenerationError))
export const WebGatewayPhysicalSessionTerminalFrameSchema = Schema.Struct({
  ...WebGatewayPhysicalSessionFrameFields,
  kind: Schema.Literal("terminal"),
  failure: Schema.Struct({
    kind: Schema.Literals([
      "replaced",
      "released",
      "source-failed",
      "source-completed",
    ]),
    redacted: Schema.Literal(true),
  }),
})
export const WebGatewayPhysicalSessionFrameSchema = Schema.Union([
  WebGatewayPhysicalSessionSnapshotFrameSchema,
  WebGatewayPhysicalSessionLiveFrameSchema,
  WebGatewayPhysicalSessionTerminalFrameSchema,
])
export type WebGatewayPhysicalSessionFrame = Schema.Schema.Type<
  typeof WebGatewayPhysicalSessionFrameSchema
>

export const decodeWebGatewayPhysicalSessionOpen = Schema.decodeUnknownSync(
  WebGatewayPhysicalSessionOpenSchema,
  { onExcessProperty: "error" },
)
export const decodeWebGatewayPhysicalSessionFrame = Schema.decodeUnknownSync(
  WebGatewayPhysicalSessionFrameSchema,
  { onExcessProperty: "error" },
)
