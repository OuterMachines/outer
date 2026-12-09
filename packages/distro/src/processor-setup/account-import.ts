import type {
  ProcessorSetupAccountImport,
  ProcessorSetupImportSkipReason,
} from "@outer/gate/contracts/processor-setup"
import { Option, Result, Schema } from "effect"
import { PROVIDER_CREDENTIALS_JSON_FORMAT } from "@outer/gate/contracts/processor-setup"
import * as Base64Url from "effect/encoding/Base64Url"

export type ProviderAuthMethodType =
  | "api_key"
  | "oauth"
  | "token"
  | "device_code"

export function providerMethodCredentialKind(
  method: ProviderAuthMethodType,
): "api_key" | "oauth" {
  return method === "api_key" ? "api_key" : "oauth"
}

type ProcessorAccountImportProvider = {
  readonly id: string
  readonly connected: boolean
  readonly methods: ReadonlyArray<{
    readonly type: ProviderAuthMethodType
  }>
}

type ProcessorAccountImportCredentials = {
  access: string
  refresh: string
  expires?: number
  accountId?: string
  enterpriseUrl?: string
}

export type ProcessorAccountImportEntry = {
  readonly accountProviderId?: string
  readonly methodId?: string
} & (
  | {
      readonly providerId: string
      readonly credentialType: "api_key"
      readonly apiKey: string
    }
  | {
      readonly providerId: string
      readonly credentialType: "oauth"
      readonly credentials: Readonly<ProcessorAccountImportCredentials>
    }
)

type ProcessorAccountImportPlan = {
  readonly imports: ReadonlyArray<ProcessorAccountImportEntry>
  readonly skipped: ReadonlyArray<{
    readonly providerId: string
    readonly reason: ProcessorSetupImportSkipReason
  }>
}

const decodeCredentialFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Record(Schema.String, Schema.Unknown),
      Schema.Array(
        Schema.Struct({ providerId: Schema.String, value: Schema.Unknown }),
      ),
    ]),
  ),
)

export function mergeProviderCredentialSources(
  sources: ReadonlyArray<string>,
): string {
  return JSON.stringify(
    sources.flatMap((source) =>
      Option.match(decodeCredentialFile(source), {
        onNone: () => [],
        onSome: (entries) =>
          Array.isArray(entries)
            ? entries
            : Object.entries(entries).map(([providerId, value]) => ({
                providerId,
                value,
              })),
      }),
    ),
  )
}

const decodeFieldFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)
const isCredentialRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))
function credentialField(
  value: Schema.Json | undefined,
  path: ReadonlyArray<string> | undefined,
): Schema.Json | undefined {
  if (path === undefined) return undefined
  let current = value
  for (const segment of path) {
    if (!isCredentialRecord(current) || !Object.hasOwn(current, segment))
      return undefined
    current = current[segment]
  }
  return current
}

function accountIdentity(
  declaration: ProcessorSetupAccountImport,
  text: string | undefined,
) {
  const parsed =
    text === undefined
      ? undefined
      : Option.getOrUndefined(decodeFieldFile(text))
  const identity = credentialField(parsed, declaration.accountIdentity?.path)
  return typeof identity === "string" && identity.trim()
    ? identity.trim()
    : undefined
}

const JwtExpirySchema = Schema.Struct({ exp: Schema.Finite })
const decodeJwtExpiry = Schema.decodeUnknownOption(
  Schema.fromJsonString(JwtExpirySchema),
)

function jwtExpiresAt(token: string) {
  const payload = token.split(".")[1]
  if (payload === undefined) return Option.none<number>()
  const decoded = Base64Url.decodeString(payload)
  if (Result.isFailure(decoded)) return Option.none<number>()
  return Option.map(
    decodeJwtExpiry(decoded.success),
    (claims) => claims.exp * 1000,
  )
}

type StoredEntries = ReadonlyArray<readonly [string, unknown]>

function keychainEntryProviders(format: ProcessorSetupAccountImport["format"]) {
  return format === PROVIDER_CREDENTIALS_JSON_FORMAT ? [] : format.entries
}

function storedEntries(
  declaration: ProcessorSetupAccountImport,
  fileText: string,
  accountText: string | undefined,
): Option.Option<StoredEntries> {
  const format = declaration.format
  if (format === PROVIDER_CREDENTIALS_JSON_FORMAT)
    return Option.map(decodeCredentialFile(fileText), (stored) =>
      Array.isArray(stored)
        ? stored.map((entry) => [entry.providerId, entry.value] as const)
        : Object.entries(stored),
    )
  return Option.map(decodeFieldFile(fileText), (file) =>
    format.entries.flatMap((entry): StoredEntries => {
      const key = credentialField(file, entry.key)
      if (entry.credentialType === "api_key")
        return key === undefined || key === null
          ? []
          : [[entry.providerId, { type: "api_key", key }] as const]
      const access = credentialField(file, entry.access)
      const refresh = credentialField(file, entry.refresh)
      if (access === undefined && refresh === undefined) return []
      const rawExpiry = credentialField(file, entry.expires?.path)
      const expires =
        entry.expires?.kind === "jwt_expiry"
          ? typeof rawExpiry === "string"
            ? Option.getOrUndefined(jwtExpiresAt(rawExpiry))
            : undefined
          : typeof rawExpiry === "number"
            ? rawExpiry * (entry.expires?.units === "seconds" ? 1000 : 1)
            : undefined
      return [
        [
          entry.providerId,
          {
            type: "oauth",
            access,
            refresh,
            expires,
            accountId:
              credentialField(file, entry.accountId) ??
              accountIdentity(declaration, accountText),
          },
        ] as const,
      ]
    }),
  )
}

const StoredApiKeySchema = Schema.Struct({ key: Schema.String })

const StoredOAuthSchema = Schema.Struct({
  access: Schema.String,
  refresh: Schema.String,
  expires: Schema.optional(Schema.Finite),
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
  metadata: Schema.optional(
    Schema.Struct({
      accountID: Schema.optional(Schema.String),
      enterpriseUrl: Schema.optional(Schema.String),
    }),
  ),
})

const StoredTypeSchema = Schema.Struct({
  type: Schema.String,
  methodID: Schema.optional(Schema.String),
})

const environmentVariableName = /^\$?[A-Z_][A-Z0-9_]*$/u

function dynamicKey(key: string) {
  const trimmed = key.trim()
  return trimmed.startsWith("!") || environmentVariableName.test(trimmed)
}

function normalizedProviderId(providerId: string) {
  return providerId.trim().toLowerCase()
}

function byProviderId(
  left: { readonly providerId: string },
  right: { readonly providerId: string },
) {
  return left.providerId < right.providerId
    ? -1
    : left.providerId > right.providerId
      ? 1
      : 0
}

function subscriptionsFirst(
  left: ProcessorAccountImportEntry,
  right: ProcessorAccountImportEntry,
) {
  return left.credentialType === right.credentialType
    ? byProviderId(left, right)
    : left.credentialType === "oauth"
      ? -1
      : 1
}

function importTargetRefusal(input: {
  readonly providers: ReadonlyMap<string, ProcessorAccountImportProvider>
  readonly excluded: ReadonlySet<string>
  readonly providerId: string
  readonly credentialType: "api_key" | "oauth"
}): ProcessorSetupImportSkipReason | undefined {
  const provider = input.providers.get(input.providerId)
  if (!provider) return "unsupported_provider"
  if (input.credentialType === "oauth" && input.excluded.has(input.providerId))
    return "excluded_oauth"
  if (
    !provider.methods.some(
      (method) =>
        method.type !== "token" &&
        providerMethodCredentialKind(method.type) === input.credentialType,
    )
  )
    return "unsupported_method"
  return undefined
}

function importTargets(input: {
  readonly declaration: ProcessorSetupAccountImport
  readonly providers: ReadonlyArray<ProcessorAccountImportProvider>
}) {
  return {
    providers: new Map(
      input.providers.map((provider) => [
        normalizedProviderId(provider.id),
        provider,
      ]),
    ),
    excluded: new Set(
      input.declaration.excludedOAuthProviderIds.map(normalizedProviderId),
    ),
  }
}

export function keychainImportableProviderIds(input: {
  readonly declaration: ProcessorSetupAccountImport
  readonly accountText: string | undefined
  readonly providers: ReadonlyArray<ProcessorAccountImportProvider>
}): ReadonlyArray<string> {
  if (
    input.declaration.accountIdentity !== undefined &&
    accountIdentity(input.declaration, input.accountText) === undefined
  )
    return []
  const targets = importTargets(input)
  return keychainEntryProviders(input.declaration.format)
    .filter(
      (entry) => importTargetRefusal({ ...targets, ...entry }) === undefined,
    )
    .map((entry) => entry.providerId)
}

export function planProcessorAccountImport(input: {
  readonly declaration: ProcessorSetupAccountImport
  readonly fileText: string
  readonly accountText?: string
  readonly providers: ReadonlyArray<ProcessorAccountImportProvider>
}): ProcessorAccountImportPlan {
  const stored = storedEntries(
    input.declaration,
    input.fileText,
    input.accountText,
  )
  if (Option.isNone(stored)) return { imports: [], skipped: [] }
  const { providers, excluded } = importTargets(input)
  const imports: ProcessorAccountImportEntry[] = []
  const skipped: Array<{
    providerId: string
    reason: ProcessorSetupImportSkipReason
  }> = []
  for (const [rawProviderId, entry] of stored.value) {
    const sourceProviderId = normalizedProviderId(rawProviderId)
    let providerId = sourceProviderId
    if (providerId.length === 0) continue
    const storedType = Schema.decodeUnknownOption(StoredTypeSchema)(entry)
    const credentialType = Option.isSome(storedType)
      ? input.declaration.credentialTypes[storedType.value.type]
      : undefined
    if (credentialType === undefined) {
      skipped.push({ providerId, reason: "malformed" })
      continue
    }
    const mapping = input.declaration.providerMappings?.find(
      (candidate) =>
        normalizedProviderId(candidate.sourceProviderId) === sourceProviderId &&
        candidate.credentialType === credentialType &&
        (Option.isNone(storedType) ||
          storedType.value.methodID === undefined ||
          candidate.sourceMethodIds === undefined ||
          candidate.sourceMethodIds.includes(storedType.value.methodID)),
    )
    if (
      Option.isSome(storedType) &&
      storedType.value.methodID !== undefined &&
      mapping === undefined &&
      input.declaration.providerMappings?.some(
        (candidate) =>
          candidate.sourceProviderId === sourceProviderId &&
          candidate.credentialType === credentialType,
      )
    ) {
      skipped.push({ providerId, reason: "unsupported_method" })
      continue
    }
    providerId = mapping?.providerId ?? providerId
    const refusal = importTargetRefusal({
      providers,
      excluded,
      providerId,
      credentialType,
    })
    if (refusal !== undefined) {
      skipped.push({ providerId, reason: refusal })
      continue
    }
    if (credentialType === "api_key") {
      const apiKey = Schema.decodeUnknownOption(StoredApiKeySchema)(entry)
      if (Option.isNone(apiKey) || apiKey.value.key.trim().length === 0) {
        skipped.push({ providerId, reason: "malformed" })
        continue
      }
      if (dynamicKey(apiKey.value.key)) {
        skipped.push({ providerId, reason: "dynamic_value" })
        continue
      }
      imports.push({
        providerId,
        accountProviderId: mapping?.accountProviderId,
        methodId: mapping?.methodId,
        credentialType,
        apiKey: apiKey.value.key.trim(),
      })
      continue
    }
    const oauth = Schema.decodeUnknownOption(StoredOAuthSchema)(entry)
    if (
      Option.isNone(oauth) ||
      oauth.value.access.trim().length === 0 ||
      oauth.value.refresh.trim().length === 0 ||
      (oauth.value.expires === undefined &&
        input.declaration.oauthExpiryRequired !== false)
    ) {
      skipped.push({ providerId, reason: "malformed" })
      continue
    }
    const accountId = (
      oauth.value.accountId ?? oauth.value.metadata?.accountID
    )?.trim()
    if (
      input.declaration.accountIdentity !== undefined &&
      (accountId === undefined || accountId.length === 0)
    ) {
      skipped.push({ providerId, reason: "malformed" })
      continue
    }
    const enterpriseUrl =
      oauth.value.enterpriseUrl ?? oauth.value.metadata?.enterpriseUrl
    const credentials: ProcessorAccountImportCredentials = {
      access: oauth.value.access,
      refresh: oauth.value.refresh,
    }
    if (oauth.value.expires !== undefined)
      credentials.expires = oauth.value.expires
    if (accountId !== undefined && accountId.length > 0)
      credentials.accountId = accountId
    if (enterpriseUrl !== undefined) credentials.enterpriseUrl = enterpriseUrl
    imports.push({
      providerId,
      accountProviderId: mapping?.accountProviderId,
      methodId: mapping?.methodId,
      credentialType,
      credentials,
    })
  }
  return {
    imports: imports.sort(subscriptionsFirst),
    skipped: skipped.sort(byProviderId),
  }
}
