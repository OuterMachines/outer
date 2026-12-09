import type { CommitIdentity } from "@outer/gate/contracts/folder-commits"
import { Data, type Effect, Context as EffectContext, Schema } from "effect"

import type { CredentialProviderDescriptor } from "#services/provider-auth/types"

const CredentialProviderBoundaryValueSchema = Schema.Unknown
type CredentialProviderBoundaryValue = Schema.Schema.Type<
  typeof CredentialProviderBoundaryValueSchema
>

export type CredentialProviderOAuthLoginCallbacks = {
  readonly signal?: AbortSignal
  readonly returnUrl?: string
  readonly onReturn?: () => Promise<string>
  readonly onAuth: (info: {
    readonly url: string
    readonly instructions?: string
    readonly form?: Readonly<Record<string, string>>
  }) => void
  readonly onDeviceCode: (info: {
    readonly userCode: string
    readonly verificationUri: string
    readonly intervalSeconds?: number
    readonly expiresInSeconds?: number
  }) => void
  readonly onPrompt: (prompt: {
    readonly message: string
    readonly placeholder?: string
    readonly allowEmpty?: boolean
  }) => Promise<string>
  readonly onProgress?: (message: string) => void
  readonly onManualCodeInput?: () => Promise<string>
  readonly onSelect: (prompt: {
    readonly message: string
    readonly options: Array<{
      readonly id: string
      readonly label: string
    }>
  }) => Promise<string | undefined>
}

export type CredentialProviderOAuthFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

export type CredentialProviderOAuthClient = {
  readonly id: string
  readonly secret: string
}

export type CredentialProviderOAuthLoginInput = {
  readonly fetch: CredentialProviderOAuthFetch
  readonly providerId: string
  readonly callbacks: CredentialProviderOAuthLoginCallbacks
  readonly scopes?: ReadonlyArray<string>
  readonly loginHint?: string
  readonly client?: CredentialProviderOAuthClient
}

export type CredentialProviderOAuthCredentials = {
  readonly access: string
  readonly refresh: string
  readonly expires: number
  readonly accountId?: string
  readonly enterpriseUrl?: string
  readonly [key: string]: CredentialProviderBoundaryValue
}

export type CredentialProviderOAuthRefreshInput = {
  readonly fetch: CredentialProviderOAuthFetch
  readonly signal?: AbortSignal
  readonly providerId: string
  readonly credentials: CredentialProviderOAuthCredentials
  readonly client?: CredentialProviderOAuthClient
}

export const CredentialProviderOAuthRefusalReasonSchema = Schema.Literals([
  "authorization_denied",
  "authorization_expired",
  "rate_limited",
  "sign_in_unavailable",
])
export type CredentialProviderOAuthRefusalReason = Schema.Schema.Type<
  typeof CredentialProviderOAuthRefusalReasonSchema
>

export class CredentialProviderOAuthRefusal extends Data.TaggedError(
  "CredentialProviderOAuthRefusal",
)<{
  readonly reason: CredentialProviderOAuthRefusalReason
  readonly message?: string
}> {}

const CredentialProviderOAuthRefusalWireSchema = Schema.Struct({
  _tag: Schema.Literal("CredentialProviderOAuthRefusal"),
  reason: CredentialProviderOAuthRefusalReasonSchema,
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
})

export const decodeCredentialProviderOAuthRefusal = Schema.decodeUnknownOption(
  CredentialProviderOAuthRefusalWireSchema,
)

export type CredentialProviderCheckInput = {
  readonly fetch: CredentialProviderOAuthFetch
  readonly signal?: AbortSignal
  readonly providerId: string
  readonly secret: string
  readonly fields: Readonly<Record<string, string>>
}

export type CredentialProviderCheckResult = {
  readonly identity: string
  readonly label?: string
  readonly scopes?: ReadonlyArray<string>
  readonly commitIdentity?: CommitIdentity
}

export type CredentialProviderRemoveInput = {
  readonly fetch: CredentialProviderOAuthFetch
  readonly signal?: AbortSignal
  readonly providerId: string
  readonly secret: string
  readonly identity: string
}

export class CredentialProviderCheckRefusal extends Data.TaggedError(
  "CredentialProviderCheckRefusal",
)<{
  readonly message: string
}> {}

const CredentialProviderCheckRefusalWireSchema = Schema.Struct({
  _tag: Schema.Literal("CredentialProviderCheckRefusal"),
  message: Schema.String,
})

export const decodeCredentialProviderCheckRefusal = Schema.decodeUnknownOption(
  CredentialProviderCheckRefusalWireSchema,
)

export interface RuntimeCredentialProviderRegistryServiceApi {
  readonly listCredentialProviders: () => Effect.Effect<
    ReadonlyArray<CredentialProviderDescriptor>
  >
  readonly loginCredentialProviderOAuth?: (
    input: CredentialProviderOAuthLoginInput,
  ) => Effect.Effect<
    CredentialProviderBoundaryValue,
    CredentialProviderOAuthRefusal
  >
  readonly refreshCredentialProviderOAuth?: (
    input: CredentialProviderOAuthRefreshInput,
  ) => Effect.Effect<
    CredentialProviderBoundaryValue,
    CredentialProviderOAuthRefusal
  >
  readonly checkCredential?: (
    input: CredentialProviderCheckInput,
  ) => Effect.Effect<
    CredentialProviderCheckResult,
    CredentialProviderCheckRefusal
  >
  readonly removeCredential?: (
    input: CredentialProviderRemoveInput,
  ) => Effect.Effect<void, CredentialProviderCheckRefusal>
}

export class RuntimeCredentialProviderRegistryService extends EffectContext.Service<
  RuntimeCredentialProviderRegistryService,
  RuntimeCredentialProviderRegistryServiceApi
>()("@outer/RuntimeCredentialProviderRegistryService") {}
