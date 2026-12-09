import {
  AttemptApiGrantSchema,
  AttemptApiReceiptContextSchema,
} from "@outer/gate/contracts/attempt-api-grant"
import {
  ContextIdentityIdSchema,
  ContextIdentityRefSchema,
} from "@outer/gate/contracts/context-identity"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import type { PairingSignInInput } from "@outer/gate/contracts/device-pairing"
import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "./common.js"
import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
  GatewayStringArraySchema,
} from "./common.js"
import type { RuntimeStatusResult } from "./runtime.js"

const ComputerPairIdSchema = GatewayNonEmptyStringSchema
const GatewayAppSpaceSlugsSchema = Schema.Array(Schema.String)
const UsersAuthUserIdSchema = GatewayNonEmptyStringSchema

export const UsersAuthStableUserIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter((userId) =>
    userId === userId.trim()
      ? undefined
      : "A stable user ID cannot contain leading or trailing whitespace.",
  ),
  Schema.makeFilter((userId) =>
    userId === userId.toLowerCase()
      ? undefined
      : "A stable user ID must already use its canonical lowercase spelling.",
  ),
  Schema.makeFilter((userId) =>
    userId === "__server__"
      ? "The reserved server credential identity is not a stable user ID."
      : undefined,
  ),
)
export type UsersAuthStableUserId = Schema.Schema.Type<
  typeof UsersAuthStableUserIdSchema
>

export const AuthLoginInputSchema = Schema.Struct({
  userId: UsersAuthUserIdSchema,
  password: GatewayNonEmptyStringSchema,
  name: Schema.optional(GatewayNonEmptyStringSchema),
})

export const AuthSignupInputSchema = Schema.Struct({
  userId: UsersAuthUserIdSchema,
  password: GatewayNonEmptyStringSchema,
  inviteCode: Schema.optional(GatewayNonEmptyStringSchema),
  name: Schema.optional(GatewayNonEmptyStringSchema),
})
const UsersAuthOptionalUserIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const AuthBootstrapAdminInputSchema = Schema.Struct({
  userId: UsersAuthOptionalUserIdSchema,
  password: GatewayNonEmptyStringSchema,
  name: Schema.optional(GatewayNonEmptyStringSchema),
})

export const AuthLogoutInputSchema = Schema.Struct({
  token: GatewayNonEmptyStringSchema,
})

export const UserAccessTokenCreateInputSchema = Schema.Struct({
  name: GatewayNonEmptyStringSchema,
  scopes: Schema.optional(GatewayStringArraySchema),
})

export const UserCreateInputSchema = Schema.Struct({
  userId: UsersAuthOptionalUserIdSchema,
  password: GatewayNonEmptyStringSchema,
})

const UsersAuthOptionalNullableSpaceIdSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)
const UsersAuthOptionalNullableSpaceSlugSchema = Schema.optional(
  Schema.NullOr(GatewayNonEmptyStringSchema),
)

export const SelfSignupUpdateInputSchema = Schema.Struct({
  enabled: Schema.Boolean,
})

export const PasswordSetInputSchema = Schema.Struct({
  password: GatewayNonEmptyStringSchema,
  currentPassword: Schema.optional(Schema.String),
})
const UsersAuthProviderIdSchema = GatewayNonEmptyStringSchema

export const PROVIDER_AUTH_TOKEN_MIN_LENGTH = 16
export const PROVIDER_AUTH_TOKEN_MAX_LENGTH = 4096

export function normalizeProviderAuthToken(pasted: string): string {
  return pasted.replace(/\s+/gu, "")
}

export const ProviderAuthTokenSchema = Schema.String.check(
  Schema.isMinLength(PROVIDER_AUTH_TOKEN_MIN_LENGTH),
  Schema.isMaxLength(PROVIDER_AUTH_TOKEN_MAX_LENGTH),
  Schema.isPattern(/^[A-Za-z0-9._~+/=-]+$/u),
)

export const ProviderAuthUpdateInputSchema = Schema.Struct({
  providerId: UsersAuthProviderIdSchema,
  operation: Schema.optional(Schema.Literals(["connect", "delete_connection"])),
  accountProviderId: Schema.optional(Schema.String),
  processorId: Schema.optional(GatewayNonEmptyStringSchema),
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  connectionId: Schema.optional(Schema.String),
  methodId: Schema.optional(Schema.String),
  importSource: Schema.optional(GatewayNonEmptyStringSchema),
  credentialType: Schema.optional(Schema.NullOr(Schema.String)),
  credentials: GatewayOptionalRecordSchema,
  apiKey: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
  connected: Schema.optional(Schema.Boolean),
})

export const GatewayAuthPrincipalSchema = Schema.Literals([
  "runtime",
  "user_access_token",
  "app_token",
  "admin_env",
  "computer_token",
])

export const GatewayRequestAuthPrincipalSchema = Schema.Literals([
  "runtime",
  "user_access_token",
  "app_token",
  "admin_env",
  "computer_token",
  "room_token",
])
const UsersAuthNullableTokenIdSchema = Schema.NullOr(Schema.String)
const UsersAuthOptionalAppConnectionIdSchema = Schema.optional(Schema.String)
const UsersAuthOptionalNullableRuntimeInstanceIdSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)

export const GatewayAuthContextSchema = Schema.Struct({
  apiGrant: Schema.optional(AttemptApiGrantSchema),
  apiInvocation: Schema.optional(AttemptApiReceiptContextSchema),
  personId: ContextIdentityIdSchema,
  localAuthUserId: Schema.optional(UsersAuthUserIdSchema),
  tokenId: UsersAuthNullableTokenIdSchema,
  authPrincipal: GatewayRequestAuthPrincipalSchema,
  tokenPrefix: Schema.String,
  expiresAt: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeInstanceId: UsersAuthOptionalNullableRuntimeInstanceIdSchema,
  appConnectionId: UsersAuthOptionalAppConnectionIdSchema,
  appConnectionName: Schema.optional(Schema.String),
  appScopes: Schema.optional(Schema.Array(Schema.String)),
  appSpaceIds: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  appSpaceSlugs: Schema.optional(Schema.NullOr(GatewayAppSpaceSlugsSchema)),
  appSpacesToMake: Schema.optional(Schema.Array(Schema.String)),
  appPairedDevice: Schema.optional(Schema.Boolean),
  appEverySpace: Schema.optional(Schema.Boolean),
  roomSession: Schema.optional(
    Schema.Struct({
      spaceId: GatewayNonEmptyStringSchema,
      ownerPersonId: ContextIdentityIdSchema,
      role: Schema.Literals(["contributor", "viewer"]),
      roomPublicKey: GatewayNonEmptyStringSchema,
    }),
  ),
  fleetSession: Schema.optional(
    Schema.Struct({
      principalKind: Schema.Literals(["fleet_device", "managed_workload"]),
      sessionId: Schema.String,
      appId: Schema.String,
      issuerComputerId: Schema.String,
      tokenDigest: Schema.String,
      approvedSpaceIds: Schema.Array(Schema.String),
      issuedAt: Schema.String,
      expiresAt: Schema.String,
    }),
  ),
  computerPairId: Schema.optional(ComputerPairIdSchema),
  computerId: Schema.optional(ComputerIdSchema),
})

export const ComputerAuthContextSchema = Schema.Struct({
  ...GatewayAuthContextSchema.fields,
  authPrincipal: Schema.Literal("computer_token"),
  computerPairId: ComputerPairIdSchema,
  computerId: ComputerIdSchema,
})

export type GatewayAuthPrincipal = Schema.Schema.Type<
  typeof GatewayAuthPrincipalSchema
>

export type GatewayAuthContext = Schema.Schema.Type<
  typeof GatewayAuthContextSchema
>

export type ComputerAuthContext = Schema.Schema.Type<
  typeof ComputerAuthContextSchema
>

export type AuthLoginInput = Schema.Schema.Type<typeof AuthLoginInputSchema>
export type AuthSignupInput = Schema.Schema.Type<typeof AuthSignupInputSchema>
export type AuthBootstrapAdminInput = Schema.Schema.Type<
  typeof AuthBootstrapAdminInputSchema
>
export type AuthLogoutInput = Schema.Schema.Type<typeof AuthLogoutInputSchema>
export type UserAccessTokenCreateInput = Schema.Schema.Type<
  typeof UserAccessTokenCreateInputSchema
>
export type UserCreateInput = Schema.Schema.Type<typeof UserCreateInputSchema>
export type SelfSignupUpdateInput = Schema.Schema.Type<
  typeof SelfSignupUpdateInputSchema
>
export type PasswordSetInput = Schema.Schema.Type<typeof PasswordSetInputSchema>
export type PasswordSetContext = {
  readonly actorUserId?: string | null
}
export type ProviderAuthUpdateInput = Schema.Schema.Type<
  typeof ProviderAuthUpdateInputSchema
>

export const GatewayUserSchema = Schema.Struct({
  id: UsersAuthUserIdSchema,
  contextIdentity: ContextIdentityRefSchema,
  role: Schema.Literals(["admin", "member"]),
  status: Schema.Literals(["active", "paused", "deleted"]),
  defaultSpaceId: UsersAuthOptionalNullableSpaceIdSchema,
  defaultSpaceSlug: UsersAuthOptionalNullableSpaceSlugSchema,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  connectionCapabilities: Schema.optional(
    Schema.Struct({
      acceptsDesktopPathInputs: Schema.optional(Schema.Boolean),
    }),
  ),
})
export type GatewayUser = Schema.Schema.Type<typeof GatewayUserSchema>

export const GatewayAuthTokenInfoSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["active", "revoked"]),
  expiresAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  lastUsedAt: Schema.NullOr(Schema.String),
})

export const TokenRefreshOutputSchema = Schema.Struct({
  token: GatewayNonEmptyStringSchema,
  tokenInfo: GatewayAuthTokenInfoSchema,
})

export type GatewayAuthTokenInfo = Schema.Schema.Type<
  typeof GatewayAuthTokenInfoSchema
>

export type TokenRefreshOutput = Schema.Schema.Type<
  typeof TokenRefreshOutputSchema
>

export const GatewayLoginResultSchema = Schema.Struct({
  user: GatewayUserSchema,
  token: Schema.String,
  tokenInfo: GatewayAuthTokenInfoSchema,
  computer: Schema.optional(Schema.Struct({ computerId: ComputerIdSchema })),

  alreadyComplete: Schema.optional(Schema.Boolean),
})

export const GatewayRevokeTokenResultSchema = Schema.Union([
  Schema.Struct({ revoked: Schema.Literal(false) }),
  Schema.Struct({
    personId: Schema.String,
    tokenId: Schema.String,
    authPrincipal: GatewayAuthPrincipalSchema,
    revoked: Schema.Literal(true),
  }),
])

export const GatewaySetupStatusSchema = Schema.Struct({
  setupRequired: Schema.Boolean,
  selfSignupEnabled: Schema.Boolean,
})

export const GatewaySelfSignupResultSchema = Schema.Struct({
  selfSignup: Schema.Struct({ enabled: Schema.Boolean }),
})

export const GatewayUserPasswordResultSchema = Schema.Struct({
  password: Schema.Struct({
    required: Schema.Boolean,
    updatedAt: Schema.NullOr(Schema.String),
  }),
})

export const GatewayUsersResultSchema = Schema.Struct({
  users: Schema.Array(GatewayUserSchema),
})

export const GatewayUserResponseDataSchema = Schema.Struct({
  user: GatewayUserSchema,
})

export const GatewayUserDeleteResultSchema = Schema.Struct({
  deleted: Schema.Boolean,
})

export const GatewayAccessTokensResultSchema = Schema.Struct({
  tokens: Schema.Array(GatewayAuthTokenInfoSchema),
  currentTokenId: Schema.optional(Schema.NullOr(Schema.String)).annotate({
    description:
      "The token that signed this request, when it is one of the listed tokens, so a client can tell its own sign-in apart.",
  }),
})

export const GatewayAccessTokenCreateResultSchema = Schema.Struct({
  token: Schema.String,
  tokenInfo: GatewayAuthTokenInfoSchema,
})

export const GatewayAccessTokenRevokeResultSchema = Schema.Struct({
  revoked: Schema.Boolean,
  tokenId: Schema.String,
  userId: Schema.String,
})

export const GatewayProviderAuthMethodSchema = Schema.Struct({
  type: Schema.Literals(["api_key", "oauth", "token", "device_code"]),
  label: Schema.String,
  instructions: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const PROVIDER_AUTHORIZATION_SESSION_TTL_MS = 16 * 60 * 1000

export const providerAuthMethodSignsIn = (method: { readonly type: string }) =>
  method.type === "oauth" || method.type === "device_code"

export const GatewayProviderAuthProviderSchema = Schema.Struct({
  sourcePlugin: Schema.optional(
    Schema.Struct({ id: Schema.String, name: Schema.String }),
  ),
  id: Schema.String,
  name: Schema.String,
  accounts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        connectionId: Schema.String,
        accountProviderId: Schema.String,
        accountId: Schema.String,
        providerId: Schema.String,
        methodId: Schema.String,
        credentialType: Schema.NullOr(Schema.Literals(["api_key", "oauth"])),
        connected: Schema.Boolean,
        selectedBy: Schema.Array(Schema.String),
        reconnectRequired: Schema.Boolean,
        label: Schema.optional(Schema.String),
        updatedAt: Schema.optional(Schema.String),
      }),
    ),
  ),
  connected: Schema.Boolean,
  credentialType: Schema.NullOr(Schema.Literals(["api_key", "oauth"])),
  methods: Schema.Array(GatewayProviderAuthMethodSchema),
  remediation: Schema.NullOr(
    Schema.Struct({
      action: Schema.Literals([
        "external_rotation_required",
        "local_credential_disabled_external_rotation_required",
      ]),
      remediatedAt: Schema.String,
    }),
  ),
})

export const GatewayProviderAuthListResultSchema = Schema.Struct({
  providers: Schema.Array(GatewayProviderAuthProviderSchema),
})

export const GatewayProviderAuthUpdateResultSchema = Schema.Struct({
  providerId: Schema.String,
  imported: Schema.optional(Schema.Boolean),
  cleared: Schema.optional(Schema.Boolean),
})

export const GatewayProviderAuthApiKeyInputSchema = Schema.Struct({
  apiKey: Schema.String,
})

export const GatewayProviderAuthTokenInputSchema = Schema.Struct({
  token: ProviderAuthTokenSchema,
})

export const GatewayProviderAuthOAuthCallbackInputSchema = Schema.Struct({
  loginId: Schema.String,
  value: Schema.optional(Schema.NullOr(Schema.String)),
})

export const GatewayProviderAuthOAuthCancelInputSchema = Schema.Struct({
  loginId: Schema.String,
})

export const GatewayProviderAuthStepSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literals(["prompt", "manual_code"]),
    loginId: Schema.String,
    message: Schema.String,
    placeholder: Schema.optional(Schema.String),
    allowEmpty: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    state: Schema.Literal("select"),
    loginId: Schema.String,
    message: Schema.String,
    options: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
      }),
    ),
  }),
  Schema.Struct({
    state: Schema.Literal("authorize"),
    loginId: Schema.String,
    url: Schema.String,
    instructions: Schema.optional(Schema.String),
    deviceCode: Schema.optional(Schema.String),
    codeInput: Schema.Boolean,
    expiresAt: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("success"),
  }),
  Schema.Struct({
    state: Schema.Literal("error"),
    message: Schema.String,
  }),
])
export type GatewayProviderAuthStep = Schema.Schema.Type<
  typeof GatewayProviderAuthStepSchema
>

export const GatewayProviderAuthStepResultSchema = Schema.Struct({
  step: GatewayProviderAuthStepSchema,
})

export type GatewayAuthTokenIssue = {
  readonly userId: string
  readonly token: string
  readonly tokenId: string
  readonly tokenInfo?: GatewayAuthTokenInfo
}

export type GatewayLoginResult = {
  readonly user: GatewayUser
  readonly token: string
  readonly tokenInfo: GatewayAuthTokenInfo
}

export type GatewayBootstrapAdminResult = GatewayLoginResult & {
  readonly alreadyComplete: boolean
}

export type GatewayRevokeTokenResult =
  | {
      readonly revoked: false
    }
  | {
      readonly personId: string
      readonly tokenId: string
      readonly authPrincipal: GatewayAuthPrincipal
      readonly revoked: true
    }

export type GatewaySetupStatus = Schema.Schema.Type<
  typeof GatewaySetupStatusSchema
>

export type GatewaySelfSignupResult = Schema.Schema.Type<
  typeof GatewaySelfSignupResultSchema
>

export type GatewayPasswordResult = {
  readonly password: {
    readonly required?: boolean
    readonly updatedAt: string | null
  }
}

export type GatewayUsersResult = Schema.Schema.Type<
  typeof GatewayUsersResultSchema
>

export type GatewayUserResult = {
  readonly user: GatewayUser | null
}

export type GatewayUserDeleteResult = Schema.Schema.Type<
  typeof GatewayUserDeleteResultSchema
>

export type GatewayRuntimeStatusResult = {
  readonly runtime: RuntimeStatusResult
}

export type GatewayAccessTokensResult = Schema.Schema.Type<
  typeof GatewayAccessTokensResultSchema
>

export type GatewayAccessTokenCreateResult = Schema.Schema.Type<
  typeof GatewayAccessTokenCreateResultSchema
>

export type GatewayAccessTokenRefreshResult = TokenRefreshOutput

export type GatewayAccessTokenRevokeResult = Schema.Schema.Type<
  typeof GatewayAccessTokenRevokeResultSchema
>

export type GatewayProviderAuthListResult = Schema.Schema.Type<
  typeof GatewayProviderAuthListResultSchema
>

export type GatewayProviderAuthUpdateResult = Schema.Schema.Type<
  typeof GatewayProviderAuthUpdateResultSchema
>

export type UsersAuthServiceApi = {
  readonly currentUserId: () => GatewayServiceEffect<string>
  readonly currentPersonId: () => GatewayServiceEffect<string>
  readonly currentAuthToken: () => GatewayServiceEffect<{
    readonly userId: string
    readonly token: string
    readonly tokenId: string
  }>
  readonly resolveBearerToken: (
    token: string,
  ) => GatewayServiceEffect<GatewayAuthContext | null>
  readonly revokeBearerToken: (
    token: string,
  ) => GatewayServiceEffect<GatewayRevokeTokenResult>
  readonly getSetupStatus: () => GatewayServiceEffect<GatewaySetupStatus, never>
  readonly getSelfSignup: () => GatewayServiceEffect<GatewaySelfSignupResult>
  readonly setSelfSignup: (
    input: SelfSignupUpdateInput,
  ) => GatewayServiceEffect<GatewaySelfSignupResult>
  readonly listUsers: () => GatewayServiceEffect<GatewayUsersResult>
  readonly getCurrentUser: () => GatewayServiceEffect<GatewayUserResult>
  readonly login: (
    input: AuthLoginInput,
  ) => GatewayServiceEffect<GatewayLoginResult>
  readonly signInWithPairing: (
    input: PairingSignInInput,
  ) => GatewayServiceEffect<GatewayLoginResult>
  readonly logout: (
    input: AuthLogoutInput,
  ) => GatewayServiceEffect<GatewayRevokeTokenResult>
  readonly getPassword: (
    userId: string,
  ) => GatewayServiceEffect<GatewayPasswordResult>
  readonly setPassword: (
    userId: string,
    input: PasswordSetInput,
    context?: PasswordSetContext,
  ) => GatewayServiceEffect<GatewayPasswordResult>
  readonly listAccessTokens: (
    userId: string,
  ) => GatewayServiceEffect<GatewayAccessTokensResult>
  readonly createAccessToken: (
    userId: string,
    input: UserAccessTokenCreateInput,
  ) => GatewayServiceEffect<GatewayAccessTokenCreateResult>
  readonly refreshAccessToken: (input: {
    readonly userId: string
    readonly tokenId: string
  }) => GatewayServiceEffect<GatewayAccessTokenRefreshResult>
  readonly revokeAccessToken: (
    userId: string,
    tokenId: string,
  ) => GatewayServiceEffect<GatewayAccessTokenRevokeResult>
}

export class UsersAuthService extends EffectContext.Service<
  UsersAuthService,
  UsersAuthServiceApi
>()("@outer/gate/UsersAuthService") {}

export class GatewayRequestAuth extends EffectContext.Service<
  GatewayRequestAuth,
  {
    readonly auth: GatewayAuthContext | null
  }
>()("@outer/gate/GatewayRequestAuth") {}
