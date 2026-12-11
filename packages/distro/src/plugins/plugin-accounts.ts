import { isAllowedPluginSettingSecret } from "#outer/plugins/plugin-secret-settings"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  isSecretRef,
  type PluginAccountKind,
  type PluginAccountsDeclaration,
  SecretNameSchema,
} from "@outer/gate/contracts/account-settings"
import type { PluginCredentialOperation } from "@outer/gate/contracts/plugin-host-declarations"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import type {
  UserPluginAccounts,
  UserPluginAccountsChangeInput,
  UserPluginAccountsChangeResult,
} from "@outer/gate/contracts/user-plugins"
import type {
  PluginModelAccessProviderDefinition,
  PluginProviderOAuthCredentials,
} from "@outer/authoring"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray } from "drizzle-orm"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Effect,
  Option,
  Predicate,
  Redacted,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import {
  normalizeProviderAuthToken,
  ProviderAuthTokenSchema,
} from "@outer/gate/contracts/users-auth"
import {
  makeEnrolledHostOAuthAdapter,
  type SignInRequest,
} from "#outer/credentials/host-provider-oauth"
import {
  outerPluginAccountRemovals,
  outerPluginAccounts,
} from "#outer/database/identity-auth-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  type GatewayProviderAuthCredential,
  GatewayProviderAuthCredentialSchema,
} from "#outer/gateway/http/types"
import {
  ACCOUNT_TOKEN_PREFIX,
  namedSecretHeldHere,
  openNamedSecret,
  PasswordVault,
  withPasswordVaultOf,
} from "#outer/passwords/vault-service"
import {
  EGRESS_ONLY_SECRET_SEGMENT,
  noteAccountChanged,
  pluginAccountSecretSegment,
} from "#outer/plugins/account-changes"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import {
  forgetOnComputer,
  keepOnComputer,
  readOnComputer,
  secretMissingOnComputer,
  unreadableHere,
} from "#outer/plugins/account-custody"
import { accountSpaceOf } from "#outer/plugins/account-space"
import {
  declaredFamilies,
  declaredKind,
  familiesOfPlugin,
  familyKinds,
  accountsDeclarationOf,
  borrowedFamilies,
  familyNames,
  familyUsers,
  type OwnedKind,
  primaryFamily,
  usedScopes,
} from "#outer/plugins/account-families"
import { forgetLentAccess } from "#outer/plugins/lent-access"
import {
  followReplacedAccounts,
  noteReplacedAccounts,
} from "#outer/plugins/replaced-accounts"
import {
  type LoadedPlugin,
  LoadedPlugins,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import { changeSpacePins } from "#outer/plugins/plugin-folders"
import { spaceOfViewer } from "#outer/plugins/plugin-user-settings"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { spaceStanders } from "#outer/spaces/space-standing"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { providerAuthAccountLabel } from "#outer/users/provider-auth-account-identity"
import { accountSettingsForPerson } from "#outer/users/account-settings"
import { AccountSettingsReader } from "#outer/users/account-files"
import { spaceOwnerLabel } from "#outer/users/person-label"
import {
  type ProviderOAuthSessionResult,
  OuterProviderOAuthSessionManager,
} from "#outer/users/services/provider-oauth-session-manager"
import {
  type CommitIdentity,
  isCommitIdentity,
} from "@outer/gate/contracts/folder-commits"
import * as Crypto from "@outer/utils/crypto"

export class PluginAccountRefused extends Data.TaggedError(
  "PluginAccountRefused",
)<{
  readonly code:
    | "no_accounts"
    | "unknown_kind"
    | "not_found"
    | "not_owner"
    | "refused"
    | "egress_only"
  readonly message: string
}> {}

export type PluginAccountRow = typeof outerPluginAccounts.$inferSelect

type PluginAccountCustody = "vault" | "computer" | "lent"

const custodyOf = (kind: PluginAccountKind): PluginAccountCustody =>
  kind.egressOnly === true || kind.refreshable === true ? "computer" : "vault"

export const loginProviderOf = (kind: PluginAccountKind) =>
  kind.providerId ?? kind.id

type PluginAccountReader =
  | { readonly kind: "model_egress" }
  | { readonly kind: "proxy"; readonly name: string }
  | { readonly kind: "plugin"; readonly pluginId: string }

type SignInTarget = {
  readonly personId: string
  readonly pluginId: string
  readonly owner: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly accountId: string | null
  readonly sessionProviderId: string
  readonly createdAt: number
}

const SIGN_IN_TTL_MILLIS = 30 * 60_000
const SIGN_IN_MAX_ENTRIES = 512
const signIns = new Map<string, SignInTarget>()

const pruneSignIns = (now: number) => {
  for (const [key, entry] of signIns) {
    if (now - entry.createdAt >= SIGN_IN_TTL_MILLIS) signIns.delete(key)
  }
  while (signIns.size >= SIGN_IN_MAX_ENTRIES) {
    const oldest = signIns.keys().next().value
    if (oldest === undefined) break
    signIns.delete(oldest)
  }
}

const refuse = (code: PluginAccountRefused["code"], message: string) =>
  Effect.fail(new PluginAccountRefused({ code, message }))

const decodeScopes = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)
const decodeSignedIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayProviderAuthCredentialSchema),
)
const REFRESH_WINDOW_MILLIS = 5 * 60_000

export const modelLoginsOnly = (declaration: PluginAccountsDeclaration) =>
  declaration.kinds.length > 0 &&
  declaration.kinds.every((kind) => kind.providerId !== undefined)

export const commitIdentitiesOnly = (declaration: PluginAccountsDeclaration) =>
  declaration.kinds.length > 0 &&
  declaration.kinds.every((kind) => kind.commitIdentity === true)

export function pluginAccountsDeclaration(plugin: LoadedPlugin) {
  return Option.fromNullishOr(
    plugin.artifact.contributions.contributes.accounts,
  )
}

const scopesOf = (row: PluginAccountRow) =>
  Option.getOrElse(
    decodeScopes(row.scopesJson),
    (): ReadonlyArray<string> => [],
  )

const pastes = (kind: PluginAccountKind) =>
  kind.type === "api_key" || kind.type === "token"

const againOf = (kind: PluginAccountKind | undefined) =>
  kind === undefined
    ? "Add it again"
    : kind.type === "api_key"
      ? "Paste a new key"
      : kind.type === "token"
        ? "Paste a new token"
        : "Sign in again"

const coversOf = (
  declaration: PluginAccountsDeclaration,
  row: PluginAccountRow,
) => {
  const covers = declaration.covers
  if (covers === undefined) return null
  const lacking = covers.without.find(
    (entry) => !scopesOf(row).includes(entry.scope),
  )
  return lacking?.says ?? covers.all
}

const readerName = (reader: PluginAccountReader) =>
  reader.kind === "plugin"
    ? `the ${reader.pluginId} plugin`
    : reader.kind === "proxy"
      ? reader.name
      : "Outer's model egress"

function ownedAccountRows(personId: string, pluginId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select()
      .from(outerPluginAccounts)
      .where(
        and(
          eq(outerPluginAccounts.personId, personId),
          eq(outerPluginAccounts.pluginId, pluginId),
        ),
      )
      .orderBy(asc(outerPluginAccounts.createdAt))
      .all()
      .pipe(Effect.orDie)
  })
}

function familyAccountRows(personId: string, families: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (families.length === 0) return []
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select()
      .from(outerPluginAccounts)
      .where(
        and(
          eq(outerPluginAccounts.personId, personId),
          inArray(outerPluginAccounts.family, [...families]),
        ),
      )
      .orderBy(asc(outerPluginAccounts.createdAt))
      .all()
      .pipe(Effect.orDie)
  })
}

export function pluginAccountRows(personId: string, pluginId: string) {
  return familiesOfPlugin(pluginId).pipe(
    Effect.flatMap((families) =>
      Option.isSome(families)
        ? familyAccountRows(personId, families.value)
        : ownedAccountRows(personId, pluginId),
    ),
  )
}

const defaultOf = (
  rows: ReadonlyArray<PluginAccountRow>,
  families: ReadonlyArray<string>,
) =>
  families
    .map((family) =>
      rows.find((row) => row.family === family && row.isDefault === 1),
    )
    .find((row) => row !== undefined) ?? rows.find((row) => row.isDefault === 1)

function rowKind(row: PluginAccountRow) {
  return declaredKind({ pluginId: row.pluginId, kindId: row.kindId }).pipe(
    Effect.map(Option.getOrUndefined),
  )
}

function ownerCopy(pluginId: string) {
  return loadedPluginCopies.pipe(
    Effect.map((copies) => copies.find((copy) => copy.pluginId === pluginId)),
  )
}

const secretNameFor = (input: {
  readonly pluginId: string
  readonly accountId: string
  readonly egressOnly: boolean
}) =>
  Schema.decodeUnknownSync(SecretNameSchema)(
    `${ACCOUNT_TOKEN_PREFIX}${input.egressOnly ? EGRESS_ONLY_SECRET_SEGMENT : ""}${pluginAccountSecretSegment(input.pluginId)}.${input.accountId}`,
  )

const readableSecretPrefix = (pluginId: string) =>
  `${ACCOUNT_TOKEN_PREFIX}${pluginAccountSecretSegment(pluginId)}.account_`

function accountSpaceId(personId: string) {
  return Effect.gen(function* () {
    const account = yield* accountSpaceOf(personRef(personId))
    if (account === null)
      return yield* refuse("refused", "You have no account Space yet.")
    return account.id
  })
}

function accountVault() {
  return Effect.serviceOption(PasswordVault).pipe(
    Effect.flatMap((vault) =>
      Option.isSome(vault)
        ? Effect.succeed(vault.value)
        : refuse("refused", "The Passwords vault is not running here."),
    ),
  )
}

function holdSecret(input: {
  readonly personId: string
  readonly site: string
  readonly secretName: string
  readonly secret: Redacted.Redacted
}) {
  return Effect.gen(function* () {
    const spaceId = yield* accountSpaceId(input.personId)
    yield* (yield* accountVault())
      .save({
        spaceId,
        holder: "keychain",
        site: input.site,
        username: input.secretName,
        kind: "token",
        scope: {},
        secret: input.secret,
        fields: Redacted.make({}),
        name: input.secretName,
      })
      .pipe(
        Effect.catchTag("PasswordRefused", (refusal) =>
          refuse("refused", refusal.message),
        ),
      )
  })
}

function holdAccountSecret(input: {
  readonly personId: string
  readonly accountId: string
  readonly custody: PluginAccountCustody
  readonly site: string
  readonly secretName: string
  readonly secret: Redacted.Redacted
}) {
  return input.custody === "vault"
    ? holdSecret(input).pipe(Effect.as(input.secretName))
    : keepOnComputer(input).pipe(Effect.map((ref): string => ref))
}

const secretsBeingRead = new Map<
  string,
  Deferred.Deferred<
    Effect.Success<ReturnType<typeof readHeldSecret>>,
    Effect.Error<ReturnType<typeof readHeldSecret>>
  >
>()

function heldSecret(row: PluginAccountRow) {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const reading = secretsBeingRead.get(row.accountId)
      if (reading !== undefined) return yield* restore(Deferred.await(reading))
      const shared = Deferred.makeUnsafe<
        Effect.Success<ReturnType<typeof readHeldSecret>>,
        Effect.Error<ReturnType<typeof readHeldSecret>>
      >()
      secretsBeingRead.set(row.accountId, shared)
      const read = Effect.flatMap(Clock.currentTimeMillis, (startedAt) =>
        readHeldSecret(row).pipe(
          Effect.onExit((exit) =>
            Effect.flatMap(Clock.currentTimeMillis, (at) => {
              const totalMs = at - startedAt
              const outcome = exit._tag === "Success" ? "read" : "refused"
              const log =
                outcome === "read" && totalMs < 1_000
                  ? Effect.logDebug
                  : Effect.logInfo
              return log("A plugin account's secret was read.", {
                code: "plugin_account_secret_read",
                accountId: row.accountId,
                custody: row.custody,
                outcome,
                totalMs,
              })
            }),
          ),
        ),
      )
      yield* read.pipe(
        Effect.exit,
        Effect.flatMap((exit) =>
          Effect.sync(() => {
            if (secretsBeingRead.get(row.accountId) === shared)
              secretsBeingRead.delete(row.accountId)
          }).pipe(Effect.andThen(Deferred.done(shared, exit))),
        ),
        Effect.forkDetach,
      )
      return yield* restore(Deferred.await(shared))
    }),
  )
}

function readHeldSecret(row: PluginAccountRow) {
  return Effect.gen(function* () {
    if (row.custody === "lent")
      return yield* refuse(
        "refused",
        `${row.label} is kept on another of your computers, which lends its access to Outer's model egress here alone.`,
      )
    if (row.custody === "computer") {
      const held = yield* readOnComputer(row.secretName)
      if (Option.isNone(held))
        return yield* refuse(
          "not_found",
          `${row.label}'s secret is not on this computer. Add it again.`,
        )
      return held.value
    }
    const spaceId = yield* accountSpaceId(row.personId)
    return yield* openNamedSecret({
      spaceId,
      name: row.secretName,
      use: (_entry, secret) => Effect.succeed(secret),
    }).pipe(withPasswordVaultOf(yield* SqliteGatewayDatabase))
  })
}

export function pluginAccountNotYetHere(row: PluginAccountRow) {
  return Effect.gen(function* () {
    if (row.egressOnly === 1 || row.custody === "lent") return false
    if (row.custody === "computer") return yield* secretMissingOnComputer(row)
    const account = yield* accountSpaceOf(personRef(row.personId))
    if (account === null) return true
    return !(yield* namedSecretHeldHere({
      spaceId: account.id,
      name: row.secretName,
    }).pipe(withPasswordVaultOf(yield* SqliteGatewayDatabase)))
  })
}

function forgetSecret(row: PluginAccountRow) {
  return row.custody === "vault"
    ? removeKeychainTokens({ personId: row.personId, names: [row.secretName] })
    : row.custody === "computer"
      ? forgetOnComputer(row.secretName)
      : forgetOnComputer(row.secretName).pipe(
          Effect.andThen(Effect.sync(() => forgetLentAccess(row.accountId))),
        )
}

const refreshing = new Map<string, Semaphore.Semaphore>()
const REFRESH_LOCK_MAX_ENTRIES = 1024

const refreshLock = (accountId: string) => {
  const held = refreshing.get(accountId)
  if (held !== undefined) return held
  if (refreshing.size >= REFRESH_LOCK_MAX_ENTRIES) {
    const oldest = refreshing.keys().next().value
    if (oldest !== undefined) refreshing.delete(oldest)
  }
  const made = Semaphore.makeUnsafe(1)
  refreshing.set(accountId, made)
  return made
}

const keepCommitIdentity = (accountId: string, identity: CommitIdentity) =>
  Effect.gen(function* () {
    yield* (yield* SqliteGatewayDatabase).db
      .update(outerPluginAccounts)
      .set(commitIdentityColumns(identity))
      .where(eq(outerPluginAccounts.accountId, accountId))
      .run()
      .pipe(Effect.orDie)
  })

function refreshedSecret(input: {
  readonly row: PluginAccountRow
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly secret: Redacted.Redacted
  readonly now?: true
}) {
  return Effect.gen(function* () {
    const stored = decodeSignedIn(Redacted.value(input.secret))
    if (Option.isNone(stored) || stored.value.type !== "oauth")
      return input.secret
    const credential = stored.value
    const now = yield* Clock.currentTimeMillis
    if (
      credential.refresh === undefined ||
      credential.expires === undefined ||
      (input.now !== true && credential.expires - now > REFRESH_WINDOW_MILLIS)
    )
      return input.secret
    const adapter = yield* hostAdapter({
      personId: input.row.personId,
      plugin: input.plugin,
      kind: input.kind,
      operation: "oauth.refresh",
    })
    if (Option.isNone(adapter)) return input.secret
    const current: PluginProviderOAuthCredentials = {
      access: credential.access,
      refresh: credential.refresh,
      expires: credential.expires,
    }
    if (credential.accountId !== undefined)
      current.accountId = credential.accountId
    if (credential.enterpriseUrl !== undefined)
      current.enterpriseUrl = credential.enterpriseUrl
    const client = yield* oauthClientFor({
      personId: input.row.personId,
      ownerId: input.plugin.pluginId,
      ownerName: input.plugin.artifact.manifest.displayName,
      kind: input.kind,
    })
    const refreshed = yield* adapter.value
      .refresh(current, client === undefined ? undefined : { client })
      .pipe(
        Effect.catch((failed) =>
          refuse(
            "refused",
            `${input.row.label} could not be refreshed: ${failed instanceof Error ? failed.message : "the sign-in refused it"}. Sign in again.`,
          ),
        ),
      )
    const next: Types.Mutable<GatewayProviderAuthCredential> = {
      type: "oauth",
      access: refreshed.credentials.access,
      refresh: refreshed.credentials.refresh,
      expires: refreshed.credentials.expires,
    }
    const accountId = refreshed.credentials.accountId ?? credential.accountId
    if (accountId !== undefined) next.accountId = accountId
    if (credential.enterpriseUrl !== undefined)
      next.enterpriseUrl = credential.enterpriseUrl
    const secret = Redacted.make(JSON.stringify(next))
    const commitIdentity = refreshed.credentials.commitIdentity
    if (commitIdentity !== undefined)
      yield* keepCommitIdentity(input.row.accountId, commitIdentity)
    const scopes = refreshed.credentials.scopes
    if (scopes !== undefined && scopes.length > 0)
      yield* (yield* SqliteGatewayDatabase).db
        .update(outerPluginAccounts)
        .set({ scopesJson: JSON.stringify(scopes) })
        .where(eq(outerPluginAccounts.accountId, input.row.accountId))
        .run()
        .pipe(Effect.orDie)
    yield* holdAccountSecret({
      personId: input.row.personId,
      accountId: input.row.accountId,
      custody: input.row.custody === "vault" ? "vault" : "computer",
      site: input.kind.site,
      secretName: input.row.secretName,
      secret,
    })
    return secret
  })
}

function openPluginAccountSecret<A, E, R>(input: {
  readonly row: PluginAccountRow
  readonly reader: PluginAccountReader
  readonly plugin?: LoadedPlugin
  readonly now?: true
  readonly use: (secret: Redacted.Redacted) => Effect.Effect<A, E, R>
}) {
  return Effect.gen(function* () {
    if (input.row.egressOnly === 1 && input.reader.kind !== "model_egress")
      return yield* refuse(
        "egress_only",
        `${input.row.label} is kept for Outer's model egress alone, so ${readerName(input.reader)} is refused its secret.`,
      )
    const plugin =
      input.plugin?.pluginId === input.row.pluginId
        ? input.plugin
        : yield* ownerCopy(input.row.pluginId)
    const kind = yield* rowKind(input.row)
    if (plugin === undefined || kind?.refreshable !== true)
      return yield* input.use(yield* heldSecret(input.row))
    const secret = yield* refreshLock(input.row.accountId).withPermit(
      heldSecret(input.row).pipe(
        Effect.flatMap((held) =>
          refreshedSecret({
            row: input.row,
            plugin,
            kind,
            secret: held,
            ...(input.now === true ? { now: true as const } : {}),
          }),
        ),
      ),
    )
    return yield* input.use(secret)
  })
}

function enrolledOperation(input: {
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly operation: PluginCredentialOperation
}) {
  return Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const fingerprint = `sha256:${input.plugin.artifact.integrity.artifactFingerprint}`
    return Option.fromNullishOr(
      distribution.credentialOperationAdapters.find(
        (adapter) =>
          adapter.pluginId === input.plugin.pluginId &&
          adapter.artifactFingerprint === fingerprint &&
          adapter.targetKind === "credentialProviderRegistry" &&
          adapter.subjectProviderIds.includes(loginProviderOf(input.kind)) &&
          adapter.operations.includes(input.operation),
      ),
    )
  })
}

function hostAdapter(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly operation: PluginCredentialOperation
}) {
  return Effect.gen(function* () {
    const enrolled = yield* enrolledOperation(input)
    if (Option.isNone(enrolled)) return Option.none()
    return Option.some(
      yield* makeEnrolledHostOAuthAdapter({
        pluginId: input.plugin.pluginId,
        artifactFingerprint: enrolled.value.artifactFingerprint,
        targetKind: "credentialProviderRegistry",
        targetProviderId: enrolled.value.targetProviderId,
        subjectProviderId: loginProviderOf(input.kind),
        personId: input.personId,
      }),
    )
  })
}

function oauthClientFor(input: {
  readonly personId: string
  readonly ownerId: string
  readonly ownerName: string
  readonly kind: PluginAccountKind
}) {
  return Effect.gen(function* () {
    const names = input.kind.oauthClient
    if (names === undefined) return undefined
    const reader = yield* Effect.serviceOption(AccountSettingsReader)
    const settings = Option.isNone(reader)
      ? null
      : yield* reader.value
          .settingsFor(input.personId)
          .pipe(Effect.orElseSucceed(() => null))
    const options = settings?.plugins?.[input.ownerId]?.options ?? {}
    const id = options[names.clientIdSetting]
    const secretRef = options[names.clientSecretSetting]
    const missing = refuse(
      "refused",
      `Enter your OAuth client's ID and secret on the ${input.ownerName} plugin's page first: every ${input.ownerName} sign-in uses them.`,
    )
    if (!Predicate.isString(id) || id.trim().length === 0) return yield* missing
    if (
      !isSecretRef(secretRef) ||
      !isAllowedPluginSettingSecret(input.ownerId, secretRef.secret)
    )
      return yield* missing
    const spaceId = yield* accountSpaceId(input.personId)
    const secret = yield* openNamedSecret({
      spaceId,
      name: secretRef.secret,
      use: (_entry, opened) => Effect.succeed(Redacted.value(opened)),
    }).pipe(
      withPasswordVaultOf(yield* SqliteGatewayDatabase),
      Effect.catch(() => missing),
    )
    return { id: id.trim(), secret }
  })
}

const isProviderAuthToken = Schema.is(ProviderAuthTokenSchema)

function pastedSecret(kind: PluginAccountKind, pasted: string) {
  if (kind.providerId === undefined)
    return Effect.succeed(Redacted.make(pasted))
  if (kind.type === "api_key")
    return Effect.succeed(Redacted.make(pasted.trim()))
  const token = normalizeProviderAuthToken(pasted)
  return isProviderAuthToken(token)
    ? Effect.succeed(Redacted.make(token))
    : refuse(
        "refused",
        `That does not look like a ${kind.label}. Copy the whole token and try again.`,
      )
}

function keptSecret(kind: PluginAccountKind, pasted: Redacted.Redacted) {
  if (kind.providerId === undefined) return pasted
  const credential: GatewayProviderAuthCredential =
    kind.type === "api_key"
      ? { type: "api_key", key: Redacted.value(pasted) }
      : { type: "oauth", access: Redacted.value(pasted) }
  return Redacted.make(JSON.stringify(credential))
}

function filledFields(
  kind: PluginAccountKind,
  given: Readonly<Record<string, string>> | undefined,
) {
  const declared = kind.fields ?? []
  const values = given ?? {}
  const unknown = Object.keys(values).find(
    (key) => !declared.some((field) => field.key === key),
  )
  if (unknown !== undefined)
    return refuse(
      "refused",
      `${kind.label} asks for no field called ${unknown}.`,
    )
  const missing = declared.find(
    (field) => (values[field.key] ?? "").trim().length === 0,
  )
  if (missing !== undefined)
    return refuse("refused", `Fill in ${missing.label} to add a ${kind.label}.`)
  return Effect.succeed(
    Object.fromEntries(
      declared.map((field) => [field.key, (values[field.key] ?? "").trim()]),
    ),
  )
}

const NAMED_IDENTITY = /^(?<name>[^<>]*?)\s*<(?<email>[^<>]+)>$/u

const namedIdentity = (identity: CommitIdentity) =>
  `${identity.name} <${identity.email}>`

const identityOfKind = (
  kind: PluginAccountKind,
  secret: Redacted.Redacted,
  fields: Readonly<Record<string, string>>,
) => {
  const named = NAMED_IDENTITY.exec(Redacted.value(secret).trim())?.groups
  const identity = {
    name: (fields.name ?? named?.name ?? "").trim(),
    email: (fields.email ?? named?.email ?? "").trim(),
  }
  return isCommitIdentity(identity)
    ? Effect.succeed({
        identity: namedIdentity(identity),
        label: null,
        scopes: [],
        commitIdentity: identity,
      })
    : refuse(
        "refused",
        `${kind.label} takes a name and an email such as you@example.com.`,
      )
}

const keptSecretOf = (
  kind: PluginAccountKind,
  pasted: Redacted.Redacted,
  checked: { readonly identity: string },
) =>
  kind.commitIdentity === true
    ? Redacted.make(checked.identity)
    : keptSecret(kind, pasted)

function checkSecret(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly secret: Redacted.Redacted
  readonly fields: Readonly<Record<string, string>>
}) {
  return Effect.gen(function* () {
    if (input.kind.commitIdentity === true)
      return yield* identityOfKind(input.kind, input.secret, input.fields)
    const name = input.plugin.artifact.manifest.displayName
    const adapter = yield* hostAdapter({ ...input, operation: "account.check" })
    if (Option.isNone(adapter)) {
      const text = Redacted.value(input.secret)
      return {
        identity: `${input.kind.label} …${text.slice(-4)}`,
        label: null,
        scopes: [],
        commitIdentity: null,
      }
    }
    const answered = yield* adapter.value
      .check(Redacted.value(input.secret), input.fields)
      .pipe(
        Effect.catchTag("CredentialProviderCheckRefusal", (refused) =>
          refuse("refused", refused.message),
        ),
        Effect.catchTag("HostOAuthOperationError", (failed) =>
          refuse(
            "refused",
            `${name} could not check the ${input.kind.label}: ${failed.message}`,
          ),
        ),
      )
    return {
      identity: answered.checked.identity,
      label: answered.checked.label ?? null,
      scopes: answered.checked.scopes ?? [],
      commitIdentity: answered.checked.commitIdentity ?? null,
    }
  }).pipe(
    Effect.catchIf(
      (cause) => !(cause instanceof PluginAccountRefused),
      () =>
        refuse(
          "refused",
          `${input.plugin.artifact.manifest.displayName} could not check the ${input.kind.label}.`,
        ),
    ),
  )
}

const keptCommitIdentity = (row: PluginAccountRow) =>
  Option.filter(
    Option.some({ name: row.commitName, email: row.commitEmail }),
    isCommitIdentity,
  )

const ACCOUNT_COMMIT_IDENTITY_WAIT = "15 seconds"
const ACCOUNT_COMMIT_IDENTITY_ASKED_AGAIN_MILLIS = 60_000
const COMMIT_IDENTITY_UNREAD_MAX_ENTRIES = 1024
const commitIdentityUnread = new Map<string, number>()

const recordCommitIdentityUnread = (accountId: string, now: number) => {
  if (commitIdentityUnread.size >= COMMIT_IDENTITY_UNREAD_MAX_ENTRIES) {
    for (const [key, at] of commitIdentityUnread) {
      if (now - at >= ACCOUNT_COMMIT_IDENTITY_ASKED_AGAIN_MILLIS)
        commitIdentityUnread.delete(key)
    }
    while (commitIdentityUnread.size >= COMMIT_IDENTITY_UNREAD_MAX_ENTRIES) {
      const oldest = commitIdentityUnread.keys().next().value
      if (oldest === undefined) break
      commitIdentityUnread.delete(oldest)
    }
  }
  commitIdentityUnread.set(accountId, now)
}

function askedCommitIdentity(input: {
  readonly row: PluginAccountRow
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
}) {
  return Effect.gen(function* () {
    const { row, plugin, kind } = input
    const secret = yield* heldSecret(row)
    if (kind.refreshable === true) {
      yield* refreshedSecret({ row, plugin, kind, secret, now: true })
      return
    }
    const checked = yield* checkSecret({
      personId: row.personId,
      plugin,
      kind,
      secret: presentedToken(secret),
      fields: {},
    })
    if (checked.identity === row.identity && checked.commitIdentity !== null)
      yield* keepCommitIdentity(row.accountId, checked.commitIdentity)
  })
}

const heldCommitIdentity = (row: PluginAccountRow) =>
  ownedAccountRows(row.personId, row.pluginId).pipe(
    Effect.map((rows) =>
      Option.flatMap(
        Option.fromNullishOr(
          rows.find((candidate) => candidate.accountId === row.accountId),
        ),
        keptCommitIdentity,
      ),
    ),
  )

export function accountCommitIdentity(input: {
  readonly row: PluginAccountRow
  readonly plugin: LoadedPlugin
}) {
  const { row } = input
  const unread = Option.none<CommitIdentity>()
  return Effect.gen(function* () {
    const kept = keptCommitIdentity(row)
    if (Option.isSome(kept)) return kept
    const kind = yield* rowKind(row)
    const plugin =
      input.plugin.pluginId === row.pluginId
        ? input.plugin
        : yield* ownerCopy(row.pluginId)
    if (kind === undefined || plugin === undefined) return unread
    return yield* refreshLock(row.accountId).withPermit(
      Effect.gen(function* () {
        const held = yield* heldCommitIdentity(row)
        if (Option.isSome(held)) return held
        const now = yield* Clock.currentTimeMillis
        const failedAt = commitIdentityUnread.get(row.accountId)
        if (
          failedAt !== undefined &&
          now - failedAt < ACCOUNT_COMMIT_IDENTITY_ASKED_AGAIN_MILLIS
        )
          return unread
        yield* askedCommitIdentity({ row, plugin, kind }).pipe(
          Effect.timeout(ACCOUNT_COMMIT_IDENTITY_WAIT),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "An account's commit identity could not be read, so no commits are made under it for now.",
                  { accountId: row.accountId, cause: Cause.pretty(cause) },
                ),
          ),
        )
        const read = yield* heldCommitIdentity(row)
        if (Option.isNone(read)) recordCommitIdentityUnread(row.accountId, now)
        else commitIdentityUnread.delete(row.accountId)
        return read
      }),
    )
  })
}

const accountsChanged = (pluginId: string, family?: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* noteAccountChanged(database, pluginId)
    if (family === undefined) return
    for (const user of yield* familyUsers(family))
      if (user.pluginId !== pluginId)
        yield* noteAccountChanged(database, user.pluginId)
  })

const commitIdentityColumns = (identity: CommitIdentity | null | undefined) =>
  identity === null || identity === undefined
    ? {}
    : { commitName: identity.name, commitEmail: identity.email }

const modelLoginColumns = (kind: PluginAccountKind) =>
  kind.providerId === undefined
    ? { providerId: null, family: kind.family, credentialType: null }
    : {
        providerId: kind.providerId,
        family: kind.family,
        credentialType: kind.type === "api_key" ? "api_key" : "oauth",
      }

function keepAccount(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly identity: string
  readonly label?: string | null
  readonly scopes: ReadonlyArray<string>
  readonly commitIdentity?: CommitIdentity | null
  readonly secret: Redacted.Redacted
  readonly importSource?: string
}) {
  return Effect.gen(function* () {
    const rows = yield* ownedAccountRows(input.personId, input.plugin.pluginId)
    const same = rows.find(
      (row) => row.identity === input.identity && row.kindId === input.kind.id,
    )
    if (same !== undefined) {
      yield* keepAgain({ ...input, row: same })
      return same.accountId
    }
    const now = new Date().toISOString()
    const accountId = `account_${(yield* (yield* Crypto.Crypto).randomUUIDv4).replaceAll("-", "")}`
    const custody = custodyOf(input.kind)
    const secretName = yield* holdAccountSecret({
      personId: input.personId,
      accountId,
      custody,
      site: input.kind.site,
      secretName: secretNameFor({
        pluginId: input.plugin.pluginId,
        accountId,
        egressOnly: input.kind.egressOnly === true,
      }),
      secret: input.secret,
    })
    const database = yield* SqliteGatewayDatabase
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        const current = yield* familyAccountRows(input.personId, [
          input.kind.family,
        ])
        yield* database.db
          .insert(outerPluginAccounts)
          .values({
            accountId,
            personId: input.personId,
            pluginId: input.plugin.pluginId,
            identity: input.identity,
            label: input.label ?? input.identity,
            kindId: input.kind.id,
            secretName,
            scopesJson: JSON.stringify(input.scopes),
            isDefault: current.some((row) => row.isDefault === 1) ? 0 : 1,
            egressOnly: input.kind.egressOnly === true ? 1 : 0,
            problem: null,
            ...modelLoginColumns(input.kind),
            version: 1,
            custody,
            lentBy: null,
            importSource: input.importSource ?? null,
            receivedFrom: null,
            carriedFrom: null,
            ...commitIdentityColumns(input.commitIdentity),
            createdAt: now,
            updatedAt: now,
          })
          .run()
          .pipe(Effect.orDie)
      }),
      database,
    )
    const twins = yield* keepSmallestTwin({
      personId: input.personId,
      pluginId: input.plugin.pluginId,
      kindId: input.kind.id,
      identity: input.identity,
    })
    return twins.kept ?? accountId
  }).pipe(
    Effect.tap(() => accountsChanged(input.plugin.pluginId, input.kind.family)),
  )
}

export function keepSmallestTwin(input: {
  readonly personId: string
  readonly pluginId: string
  readonly kindId: string
  readonly identity: string
}) {
  return Effect.gen(function* () {
    const [kept, ...extra] = (yield* ownedAccountRows(
      input.personId,
      input.pluginId,
    ))
      .filter(
        (row) =>
          row.kindId === input.kindId &&
          row.identity === input.identity &&
          row.carriedFrom === null,
      )
      .toSorted((a, b) => (a.accountId < b.accountId ? -1 : 1))
    const replaced =
      kept === undefined
        ? []
        : extra.map((row) => ({
            accountId: row.accountId,
            keptId: kept.accountId,
          }))
    yield* noteReplacedAccounts({ personId: input.personId, replaced })
    yield* Effect.forEach(extra, removePluginAccount, { discard: true })
    yield* followReplacedAccounts({ personId: input.personId, replaced })
    return { kept: kept?.accountId ?? null, removed: extra }
  })
}

function keepAgain(input: {
  readonly row: PluginAccountRow
  readonly kind: PluginAccountKind
  readonly identity: string
  readonly scopes: ReadonlyArray<string>
  readonly commitIdentity?: CommitIdentity | null
  readonly secret: Redacted.Redacted
  readonly importSource?: string
}) {
  return Effect.gen(function* () {
    if (input.identity !== input.row.identity) {
      const problem = `That ${input.kind.label} is ${input.identity}'s, not ${input.row.identity}'s.`
      return yield* refuse("refused", problem)
    }
    const custody = custodyOf(input.kind)
    const secretName = yield* holdAccountSecret({
      personId: input.row.personId,
      accountId: input.row.accountId,
      custody,
      site: input.kind.site,
      secretName: input.row.secretName,
      secret: input.secret,
    })
    if (input.row.custody === "lent") forgetLentAccess(input.row.accountId)
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .update(outerPluginAccounts)
      .set({
        scopesJson: JSON.stringify(input.scopes),
        problem: null,
        secretName,
        custody,
        lentBy: null,
        importSource: input.importSource ?? null,
        receivedFrom: null,
        ...commitIdentityColumns(input.commitIdentity),
        version: input.row.version + 1,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(outerPluginAccounts.accountId, input.row.accountId))
      .run()
      .pipe(Effect.orDie, Effect.asVoid)
  }).pipe(
    Effect.tap(() => accountsChanged(input.row.pluginId, input.row.family)),
  )
}

export function keepImportedAccount(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly identity: string
  readonly secret: Redacted.Redacted
  readonly importSource: string
}) {
  return Effect.gen(function* () {
    const held = (yield* ownedAccountRows(
      input.personId,
      input.plugin.pluginId,
    )).some(
      (row) =>
        row.kindId === input.kind.id &&
        (row.identity === input.identity ||
          row.importSource === input.importSource),
    )
    if (held) return false
    yield* keepAccount({ ...input, scopes: [] })
    return true
  })
}

const tombstone = (rows: ReadonlyArray<PluginAccountRow>) =>
  Effect.gen(function* () {
    if (rows.length === 0) return
    const removedAt = new Date().toISOString()
    yield* (yield* SqliteGatewayDatabase).db
      .insert(outerPluginAccountRemovals)
      .values(
        rows.map((row) => ({
          accountId: row.accountId,
          personId: row.personId,
          version: row.version + 1,
          removedAt,
        })),
      )
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
  })

export function dropPluginAccountRow(row: PluginAccountRow) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(outerPluginAccounts)
      .where(eq(outerPluginAccounts.accountId, row.accountId))
      .run()
      .pipe(Effect.orDie)
    yield* tombstone([row])
    if (row.isDefault !== 1) return
    const next = (yield* familyAccountRows(row.personId, [row.family]))[0]
    if (next !== undefined)
      yield* database.db
        .update(outerPluginAccounts)
        .set({ isDefault: 1, version: next.version + 1 })
        .where(eq(outerPluginAccounts.accountId, next.accountId))
        .run()
        .pipe(Effect.orDie)
  })
}

export function forgetDroppedPluginAccount(row: PluginAccountRow) {
  return Effect.gen(function* () {
    yield* forgetSecret(row)
    yield* accountsChanged(row.pluginId, row.family)
  })
}

function undoAtProvider(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly row: PluginAccountRow
}) {
  return Effect.gen(function* () {
    if (!pastes(input.kind)) return
    const adapter = yield* hostAdapter({
      ...input,
      operation: "account.remove",
    })
    if (Option.isNone(adapter)) return
    const secret = yield* heldSecret(input.row)
    yield* adapter.value.remove(Redacted.value(secret), input.row.identity)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A removed account's provider did not undo what its check set up",
            {
              pluginId: input.plugin.pluginId,
              accountId: input.row.accountId,
              cause: Cause.pretty(cause),
            },
          ),
    ),
  )
}

export function removePluginAccount(row: PluginAccountRow) {
  return Effect.gen(function* () {
    yield* withSqliteTransaction(
      dropPluginAccountRow(row),
      yield* SqliteGatewayDatabase,
    )
    yield* forgetDroppedPluginAccount(row)
  })
}

export function removeKeychainTokens(input: {
  readonly personId: string
  readonly names: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (input.names.length === 0) return
    const account = yield* accountSpaceOf(personRef(input.personId))
    const vault = yield* Effect.serviceOption(PasswordVault)
    if (account === null || Option.isNone(vault)) return
    const { keychain } = yield* vault.value.places(account.id)
    if (keychain === null) return
    const held = yield* vault.value.entriesFor(keychain, input.names)
    for (const entry of held) {
      if (!input.names.includes(entry.username)) continue
      yield* vault.value
        .remove({
          spaceId: account.id,
          holder: "keychain",
          site: entry.site,
          username: entry.username,
        })
        .pipe(Effect.ignore)
    }
  }).pipe(Effect.ignore)
}

export function purgePluginAccounts(input: {
  readonly personId: string
  readonly pluginId: string
  readonly before: string
}) {
  return Effect.gen(function* () {
    const rows = (yield* ownedAccountRows(
      input.personId,
      input.pluginId,
    )).filter((row) => row.createdAt <= input.before)
    if (rows.length === 0) return
    const database = yield* SqliteGatewayDatabase
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        yield* database.db
          .delete(outerPluginAccounts)
          .where(
            inArray(
              outerPluginAccounts.accountId,
              rows.map((row) => row.accountId),
            ),
          )
          .run()
          .pipe(Effect.orDie)
        yield* tombstone(rows)
      }),
      database,
    )
    yield* accountsChanged(input.pluginId)
    for (const row of rows) yield* forgetSecret(row)
  })
}

function makeDefault(row: PluginAccountRow) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const chosenAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        const rows = yield* familyAccountRows(row.personId, [row.family])
        for (const held of rows)
          if (held.isDefault === 1 && held.accountId !== row.accountId)
            yield* database.db
              .update(outerPluginAccounts)
              .set({
                isDefault: 0,
                version: held.version + 1,
                updatedAt: chosenAt,
              })
              .where(eq(outerPluginAccounts.accountId, held.accountId))
              .run()
              .pipe(Effect.orDie)
        yield* database.db
          .update(outerPluginAccounts)
          .set({ isDefault: 1, version: row.version + 1, updatedAt: chosenAt })
          .where(eq(outerPluginAccounts.accountId, row.accountId))
          .run()
          .pipe(Effect.orDie)
      }),
      database,
    )
  }).pipe(Effect.tap(() => accountsChanged(row.pluginId, row.family)))
}

function chooseForSpace(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly space: string
  readonly row: PluginAccountRow | null
}) {
  return Effect.gen(function* () {
    const name = input.plugin.artifact.manifest.displayName
    const space = yield* spaceOfViewer(input.personId, input.space)
    if (Option.isNone(space))
      return yield* refuse(
        "not_found",
        `${input.space} is not a Space you can use.`,
      )
    const owned = space.value
    if (!owned.owned) {
      const owner = yield* spaceOwnerLabel(owned.id)
      return yield* refuse(
        "not_owner",
        `Only ${owner.name}, who owns ${owned.slug}, chooses which ${name} account its Tasks use.`,
      )
    }
    const pins = (yield* (yield* SpaceRulesStore)
      .current(owned.id)
      .pipe(
        Effect.catch(() => refuse("not_found", `${owned.slug} has no rules.`)),
      )).file.plugins
    const pin = pins.find((candidate) => candidate.id === input.plugin.pluginId)
    if (pin === undefined)
      return yield* refuse(
        "not_found",
        `${name} is not turned on in ${owned.slug}, so it has no account there.`,
      )
    const next: Types.Mutable<SpacePluginPin> = { ...pin }
    if (input.row === null) delete next.account
    else next.account = input.row.identity
    return yield* changeSpacePins({
      personId: input.personId,
      spaceId: owned.id,
      changes: [{ kind: "pin", pin: next }],
    }).pipe(
      Effect.catch((cause) =>
        refuse(
          "refused",
          `${owned.slug}'s rules could not be changed: ${cause.message}`,
        ),
      ),
    )
  })
}

function signedInIdentity(credential: GatewayProviderAuthCredential) {
  return (
    providerAuthAccountLabel(credential) ??
    (credential.type === "oauth" ? credential.accountId?.trim() : undefined) ??
    "Signed-in account"
  )
}

function finishSignIn(input: {
  readonly owner: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly target: SignInTarget
  readonly loginId: string | null
  readonly result: ProviderOAuthSessionResult
}) {
  return Effect.gen(function* () {
    const step = input.result.step
    const credential = input.result.credential
    if (step.state === "success" || step.state === "error")
      if (input.loginId !== null) signIns.delete(input.loginId)
    if (step.state !== "success" || credential === undefined)
      return { signIn: { kindId: input.kind.id, step }, accountId: null }
    const identity = signedInIdentity(credential)
    const scopes = input.result.scopes ?? []
    const commitIdentity = input.result.commitIdentity ?? null
    const secret = Redacted.make(JSON.stringify(credential))
    const again =
      input.target.accountId === null
        ? undefined
        : (yield* familyAccountRows(input.target.personId, [
            input.kind.family,
          ])).find((row) => row.accountId === input.target.accountId)
    const accountId =
      again === undefined
        ? yield* keepAccount({
            personId: input.target.personId,
            plugin: input.owner,
            kind: input.kind,
            identity,
            scopes,
            commitIdentity,
            secret,
          })
        : yield* keepAgain({
            row: again,
            kind: input.kind,
            identity,
            scopes,
            commitIdentity,
            secret,
          }).pipe(Effect.as(again.accountId))
    return { signIn: { kindId: input.kind.id, step }, accountId }
  })
}

function sessions() {
  return Effect.serviceOption(OuterProviderOAuthSessionManager).pipe(
    Effect.flatMap((manager) =>
      Option.isSome(manager)
        ? Effect.succeed(manager.value)
        : refuse("refused", "Sign-ins are not running here."),
    ),
  )
}

function familySignInScopes(input: {
  readonly personId: string
  readonly family: string
  readonly also: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const on = new Set(
      (yield* loadedPluginCopies)
        .filter((copy) =>
          copy.places.some((place) => place.person === input.personId),
        )
        .map((copy) => copy.pluginId),
    )
    const users = (yield* familyUsers(input.family)).filter(
      (user) => on.has(user.pluginId) || input.also.includes(user.pluginId),
    )
    return [
      ...new Set(
        users.flatMap((user) => usedScopes(user.declaration, input.family)),
      ),
    ]
  })
}

function startSignIn(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly owner: LoadedPlugin
  readonly kind: PluginAccountKind
  readonly accountId: string | null
  readonly returnBaseUrl: string | undefined
  readonly scopes: ReadonlyArray<string>
  readonly loginHint: string | undefined
}) {
  return Effect.gen(function* () {
    const name = input.owner.artifact.manifest.displayName
    const adapter = yield* hostAdapter({
      personId: input.personId,
      plugin: input.owner,
      kind: input.kind,
      operation: "oauth.login",
    })
    if (Option.isNone(adapter))
      return yield* refuse(
        "refused",
        `${name} cannot sign in to ${input.kind.label} here.`,
      )
    const signIn = adapter.value
    const client = yield* oauthClientFor({
      personId: input.personId,
      ownerId: input.owner.pluginId,
      ownerName: name,
      kind: input.kind,
    })
    const login: Types.Mutable<SignInRequest> = {}
    if (input.scopes.length > 0) login.scopes = input.scopes
    if (input.loginHint !== undefined) login.loginHint = input.loginHint
    if (client !== undefined) login.client = client
    const sessionProviderId = `plugin-account:${input.owner.pluginId}:${input.kind.id}`
    const provider: PluginModelAccessProviderDefinition = {
      id: sessionProviderId,
      name: input.kind.label,
      methods: [{ type: input.kind.type, label: input.kind.label }],
      oauth: {
        name: input.kind.label,
        usesCallbackServer: false,
        login: (callbacks) =>
          Effect.runPromise(
            signIn
              .login(callbacks, login)
              .pipe(Effect.map((result) => result.credentials)),
          ),
      },
    }
    const result = yield* (yield* sessions())
      .start({
        personId: input.personId,
        providerId: sessionProviderId,
        provider,
        ...(input.returnBaseUrl === undefined
          ? {}
          : { returnBaseUrl: input.returnBaseUrl }),
      })
      .pipe(Effect.catch((failed) => refuse("refused", failed.message)))
    const now = yield* Clock.currentTimeMillis
    const target: SignInTarget = {
      personId: input.personId,
      pluginId: input.plugin.pluginId,
      owner: input.owner,
      kind: input.kind,
      accountId: input.accountId,
      sessionProviderId,
      createdAt: now,
    }
    const loginId = "loginId" in result.step ? result.step.loginId : null
    if (loginId !== null) {
      pruneSignIns(now)
      signIns.set(loginId, target)
    }
    return yield* finishSignIn({
      owner: input.owner,
      kind: input.kind,
      target,
      loginId,
      result,
    })
  })
}

function continueSignIn(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly loginId: string
  readonly value: string | undefined
  readonly cancel: boolean
}) {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const target = signIns.get(input.loginId)
    if (
      target === undefined ||
      now - target.createdAt >= SIGN_IN_TTL_MILLIS ||
      target.personId !== input.personId ||
      target.pluginId !== input.plugin.pluginId
    ) {
      if (target !== undefined && now - target.createdAt >= SIGN_IN_TTL_MILLIS)
        signIns.delete(input.loginId)
      return yield* refuse(
        "not_found",
        "That sign-in has ended. Start it again.",
      )
    }
    const kind = target.kind
    const manager = yield* sessions()
    if (input.cancel) {
      signIns.delete(input.loginId)
      yield* manager.cancel({
        personId: input.personId,
        providerId: target.sessionProviderId,
        loginId: input.loginId,
      })
      return {
        signIn: {
          kindId: kind.id,
          step: {
            state: "error" as const,
            message: "The sign-in was cancelled.",
          },
        },
        accountId: null,
      }
    }
    const result = yield* manager
      .continue({
        personId: input.personId,
        providerId: target.sessionProviderId,
        loginId: input.loginId,
        ...(input.value === undefined ? {} : { value: input.value }),
      })
      .pipe(Effect.catch((failed) => refuse("refused", failed.message)))
    return yield* finishSignIn({
      owner: target.owner,
      kind,
      target,
      loginId: input.loginId,
      result,
    })
  })
}

function spacesUsing(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
}) {
  return Effect.gen(function* () {
    const owned = yield* (yield* OuterSpacesRepository)
      .listUserSpaces(personRef(input.personId))
      .pipe(Effect.orElseSucceed(() => []))
    const rules = yield* SpaceRulesStore
    const uses = yield* Effect.forEach(
      owned,
      (space) =>
        Effect.gen(function* () {
          const pinned = (yield* rules
            .current(space.id)
            .pipe(Effect.orElseSucceed(() => null)))?.file.plugins.some(
            (pin) => pin.id === input.plugin.pluginId,
          )
          if (pinned !== true) return []
          const resolved = yield* spacePluginAccount({
            spaceId: space.id,
            pluginId: input.plugin.pluginId,
            name: input.plugin.artifact.manifest.displayName,
          })
          return resolved.account === null
            ? []
            : [
                {
                  accountId: resolved.account.accountId,
                  space: space.slug,
                  name: space.displayName,
                  chosen: resolved.login !== null,
                },
              ]
        }),
      { concurrency: 4 },
    )
    return uses.flat()
  })
}

export function offeredKinds(input: {
  readonly plugin: LoadedPlugin
  readonly declaration: PluginAccountsDeclaration
}) {
  return Effect.gen(function* () {
    const owned = new Set(input.declaration.kinds.map((kind) => kind.family))
    const own = input.declaration.kinds.map(
      (kind): OwnedKind => ({
        ownerId: input.plugin.pluginId,
        ownerName: input.plugin.artifact.manifest.displayName,
        kind,
      }),
    )
    const used = (yield* familyKinds(
      declaredFamilies(input.declaration).filter(
        (family) => !owned.has(family),
      ),
    )).filter((entry) => entry.ownerId !== input.plugin.pluginId)
    const firstOwner = new Map<string, string>()
    for (const entry of used)
      if (!firstOwner.has(entry.kind.family))
        firstOwner.set(entry.kind.family, entry.ownerId)
    return [
      ...own,
      ...used.filter(
        (entry) => firstOwner.get(entry.kind.family) === entry.ownerId,
      ),
    ]
  })
}

function rowKinds(rows: ReadonlyArray<PluginAccountRow>) {
  return Effect.gen(function* () {
    const kinds = new Map<string, PluginAccountKind>()
    for (const row of rows) {
      const kind = yield* rowKind(row)
      if (kind !== undefined) kinds.set(row.accountId, kind)
    }
    return kinds
  })
}

export function pluginAccountsView(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
}) {
  return Effect.gen(function* () {
    const declared = pluginAccountsDeclaration(input.plugin)
    if (Option.isNone(declared)) return null
    const declaration = declared.value
    const rows = yield* familyAccountRows(
      input.personId,
      declaredFamilies(declaration),
    )
    const kinds = yield* rowKinds(rows)
    const offered = yield* offeredKinds({ plugin: input.plugin, declaration })
    const logins = modelLoginsOnly(declaration)
    const uses = rows.length === 0 || logins ? [] : yield* spacesUsing(input)
    const agents = logins
      ? Object.entries(
          (yield* accountSettingsForPerson(input.personId))?.agents ?? {},
        )
      : []
    const usedBy = (row: PluginAccountRow) =>
      agents.flatMap(([agent, settings]) =>
        settings.harnesses.some((harness) =>
          Object.values(harness.accounts ?? {}).includes(row.accountId),
        )
          ? [{ agent, name: settings.name }]
          : [],
      )
    const ordered = [
      ...rows.filter((row) => row.isDefault === 1),
      ...rows.filter((row) => row.isDefault !== 1),
    ]
    const missingHere = new Set(
      (yield* Effect.forEach(ordered, (row) =>
        secretMissingOnComputer(row).pipe(
          Effect.map((missing) => (missing ? [row.accountId] : [])),
        ),
      )).flat(),
    )
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const keepers = new Map<string, string>()
    for (const row of rows)
      if (row.custody === "lent" && row.lentBy !== null)
        keepers.set(
          row.lentBy,
          Option.isNone(pairings)
            ? "another of your computers"
            : yield* pairedComputerName(pairings.value, row.lentBy),
        )
    return {
      kinds: offered.map(({ ownerId, ownerName, kind }) => {
        const offeredKind: Types.Mutable<UserPluginAccounts["kinds"][number]> =
          {
            kindId: kind.id,
            label: kind.label,
            description: kind.description,
            type: kind.type,
            instructions: kind.instructions ?? null,
            command: kind.command ?? null,
            fields: (kind.fields ?? []).map((field) => ({
              key: field.key,
              label: field.label,
              placeholder: field.placeholder ?? null,
              description: field.description ?? null,
              format: field.format ?? null,
            })),
            ...(kind.commitIdentity === true ? { commitIdentity: true } : {}),
            family: kind.family,
          }
        if (ownerId !== input.plugin.pluginId)
          offeredKind.owner = { pluginId: ownerId, displayName: ownerName }
        return offeredKind
      }),
      accounts: ordered.map((row) => {
        const kind = kinds.get(row.accountId)
        const problem =
          row.problem ??
          (missingHere.has(row.accountId)
            ? unreadableHere({ type: kind?.type ?? null })
            : null)
        return {
          accountId: row.accountId,
          identity: row.identity,
          label: row.label,
          kindId: row.kindId,
          added: kind?.label ?? row.kindId,
          default: row.isDefault === 1,
          family: row.family,
          state: problem === null ? "connected" : "problem",
          problem,
          repair: problem === null ? null : againOf(kind),
          covers:
            row.pluginId === input.plugin.pluginId
              ? coversOf(declaration, row)
              : null,
          egressOnly: row.egressOnly === 1,
          keptOn:
            row.custody === "lent" && row.lentBy !== null
              ? (keepers.get(row.lentBy) ?? null)
              : null,
          usedBy: usedBy(row),
          lastLogin:
            row.providerId !== null &&
            rows.filter((other) => other.providerId === row.providerId)
              .length === 1,
          usedIn: uses
            .filter((use) => use.accountId === row.accountId)
            .map((use) => ({
              space: use.space,
              name: use.name,
              chosen: use.chosen,
            })),
        }
      }),
    } satisfies UserPluginAccounts
  })
}

type PluginAccountsChanged = {
  readonly signIn: UserPluginAccountsChangeResult["signIn"]
  readonly accountId: string | null
}

function ownerOfKind(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly ownerId: string
  readonly ownerName: string
}) {
  return Effect.gen(function* () {
    if (input.ownerId === input.plugin.pluginId) return input.plugin
    const pinned = (yield* (yield* LoadedPlugins).accountPinsFor({
      person: input.personId,
    })).find(
      (pin): pin is LoadedPlugin =>
        "artifact" in pin && pin.pluginId === input.ownerId,
    )
    const owner = pinned ?? (yield* ownerCopy(input.ownerId))
    if (owner === undefined)
      return yield* refuse(
        "refused",
        `${input.ownerName} is not installed here, so ${input.plugin.artifact.manifest.displayName} cannot add its accounts. Install ${input.ownerName} first.`,
      )
    return owner
  })
}

export const lackedScopes = (input: {
  readonly declaration: PluginAccountsDeclaration
  readonly row: PluginAccountRow
}) => {
  const held = scopesOf(input.row)
  return usedScopes(input.declaration, input.row.family).filter(
    (scope) => !held.includes(scope),
  )
}

export function changePluginAccounts(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly change: UserPluginAccountsChangeInput
  readonly returnBaseUrl?: string
}) {
  return Effect.gen(function* () {
    const declared = pluginAccountsDeclaration(input.plugin)
    const name = input.plugin.artifact.manifest.displayName
    if (Option.isNone(declared))
      return yield* refuse("no_accounts", `${name} has no accounts.`)
    const declaration = declared.value
    const families = declaredFamilies(declaration)
    const change = input.change
    const noSignIn: PluginAccountsChanged = { signIn: null, accountId: null }
    const unknownKind = (kindId: string) =>
      refuse("unknown_kind", `${name} has no kind of account called ${kindId}.`)
    const offered = yield* offeredKinds({ plugin: input.plugin, declaration })
    if (change.action === "add" || change.action === "sign_in") {
      const entry = offered.find(
        (candidate) => candidate.kind.id === change.kindId,
      )
      if (entry === undefined) return yield* unknownKind(change.kindId)
      const kind = entry.kind
      const owner = yield* ownerOfKind({
        personId: input.personId,
        plugin: input.plugin,
        ownerId: entry.ownerId,
        ownerName: entry.ownerName,
      })
      if (change.action === "add") {
        if (!pastes(kind))
          return yield* refuse(
            "unknown_kind",
            `${kind.label} is added by signing in, not by pasting a secret.`,
          )
        const pasted = yield* pastedSecret(kind, change.secret)
        const checked = yield* checkSecret({
          personId: input.personId,
          plugin: owner,
          kind,
          secret: pasted,
          fields: yield* filledFields(kind, change.fields),
        })
        const accountId = yield* keepAccount({
          personId: input.personId,
          plugin: owner,
          kind,
          ...checked,
          secret: keptSecretOf(kind, pasted, checked),
        })
        return { signIn: null, accountId }
      }
      if (pastes(kind))
        return yield* refuse(
          "unknown_kind",
          `${kind.label} is added by pasting it, not by signing in.`,
        )
      const again =
        change.accountId === undefined
          ? null
          : (yield* familyAccountRows(input.personId, [kind.family])).find(
              (row) => row.accountId === change.accountId,
            )
      if (again === undefined)
        return yield* refuse("not_found", `You have no such ${name} account.`)
      const lacking =
        again === null ? [] : lackedScopes({ declaration, row: again })
      const wanted =
        lacking.length > 0
          ? lacking
          : yield* familySignInScopes({
              personId: input.personId,
              family: kind.family,
              also: [input.plugin.pluginId],
            })
      const scopes =
        again === null ? wanted : [...new Set([...scopesOf(again), ...wanted])]
      return yield* startSignIn({
        personId: input.personId,
        plugin: input.plugin,
        owner,
        kind,
        accountId: again?.accountId ?? null,
        returnBaseUrl: input.returnBaseUrl,
        scopes,
        loginHint: again?.identity,
      })
    }
    if (
      change.action === "sign_in_continue" ||
      change.action === "sign_in_cancel"
    )
      return yield* continueSignIn({
        personId: input.personId,
        plugin: input.plugin,
        loginId: change.loginId,
        value: change.action === "sign_in_continue" ? change.value : undefined,
        cancel: change.action === "sign_in_cancel",
      })
    const rows = yield* familyAccountRows(input.personId, families)
    if (change.action === "choose_for_space") {
      if (modelLoginsOnly(declaration))
        return yield* refuse(
          "refused",
          `An agent chooses which ${name} account its harnesses use: choose it on the agent's page in Agents.`,
        )
      const row =
        change.accountId === null
          ? null
          : rows.find((candidate) => candidate.accountId === change.accountId)
      if (row === undefined)
        return yield* refuse("not_found", `You have no such ${name} account.`)
      yield* chooseForSpace({
        personId: input.personId,
        plugin: input.plugin,
        space: change.space,
        row,
      })
      return noSignIn
    }
    const row = rows.find(
      (candidate) => candidate.accountId === change.accountId,
    )
    if (row === undefined)
      return yield* refuse("not_found", `You have no such ${name} account.`)
    const kind = yield* rowKind(row)
    if (change.action === "rename") {
      const database = yield* SqliteGatewayDatabase
      yield* database.db
        .update(outerPluginAccounts)
        .set({
          label: change.label.trim(),
          version: row.version + 1,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(outerPluginAccounts.accountId, row.accountId))
        .run()
        .pipe(Effect.orDie)
      return noSignIn
    }
    const owner =
      kind === undefined
        ? undefined
        : yield* ownerOfKind({
            personId: input.personId,
            plugin: input.plugin,
            ownerId: row.pluginId,
            ownerName: row.pluginId,
          }).pipe(Effect.option, Effect.map(Option.getOrUndefined))
    if (change.action === "replace") {
      if (kind === undefined || owner === undefined || !pastes(kind))
        return yield* refuse(
          "unknown_kind",
          `${row.label} is not an account whose secret is pasted.`,
        )
      const pasted = yield* pastedSecret(kind, change.secret)
      const checked = yield* checkSecret({
        personId: input.personId,
        plugin: owner,
        kind,
        secret: pasted,
        fields: yield* filledFields(kind, change.fields),
      })
      yield* keepAgain({
        row,
        kind,
        ...checked,
        secret: keptSecretOf(kind, pasted, checked),
      })
      return noSignIn
    }
    if (change.action === "make_default") {
      yield* makeDefault(row)
      return noSignIn
    }
    if (kind !== undefined && owner !== undefined)
      yield* undoAtProvider({
        personId: input.personId,
        plugin: owner,
        kind,
        row,
      })
    yield* removePluginAccount(row)
    return noSignIn
  })
}

type SpacePluginAccount = {
  readonly ownerId: string | null
  readonly ownerName: string
  readonly shared: boolean
  readonly login: string | null
  readonly account: PluginAccountRow | null
  readonly reason: string | null
}

export function spaceOwnership(spaceId: string) {
  return Effect.gen(function* () {
    const owner = yield* spaceOwnerLabel(spaceId)
    const standers = yield* spaceStanders(
      yield* SqliteGatewayDatabase,
      spaceId,
    ).pipe(Effect.orDie)
    return { owner, shared: standers.length > 1 || owner.personId === null }
  })
}

export function spacePluginAccount(input: {
  readonly spaceId: string
  readonly pluginId: string
  readonly name: string
}) {
  return Effect.gen(function* () {
    const { owner, shared } = yield* spaceOwnership(input.spaceId)
    const pin = (yield* (yield* SpaceRulesStore)
      .current(input.spaceId)
      .pipe(Effect.orElseSucceed(() => null)))?.file.plugins.find(
      (candidate) => candidate.id === input.pluginId,
    )
    const login = pin?.account ?? null
    const declared = yield* accountsDeclarationOf(input.pluginId)
    const noFamilies: ReadonlyArray<string> = []
    const families = Option.match(declared, {
      onNone: () => noFamilies,
      onSome: (entry) => {
        const primary = primaryFamily(entry.declaration)
        const all = declaredFamilies(entry.declaration)
        return primary === null
          ? all
          : [primary, ...all.filter((family) => family !== primary)]
      },
    })
    const owns = Option.exists(declared, (entry) =>
      entry.declaration.kinds.some((kind) => kind.family === families[0]),
    )
    const accountName =
      families[0] === undefined || owns
        ? input.name
        : (yield* familyNames(families[0])).name
    const answer = (
      account: PluginAccountRow | null,
      reason: string | null,
    ): SpacePluginAccount => ({
      ownerId: owner.personId,
      ownerName: owner.name,
      shared,
      login,
      account,
      reason,
    })
    if (owner.personId === null)
      return answer(
        null,
        `A collective's Space uses no person's ${accountName} account.`,
      )
    const rows =
      families.length === 0
        ? yield* ownedAccountRows(owner.personId, input.pluginId)
        : yield* familyAccountRows(owner.personId, families)
    const chosen =
      login === null
        ? shared
          ? undefined
          : defaultOf(rows, families)
        : rows.find((row) => row.identity.toLowerCase() === login.toLowerCase())
    if (chosen === undefined)
      return answer(
        null,
        login !== null
          ? `${login} is not one of ${owner.name}'s ${accountName} accounts, so ${owner.name} must choose one for this Space in its settings.`
          : shared
            ? `${owner.name} has not chosen a ${accountName} account for this shared Space; only they can, in its settings.`
            : `${owner.name} has no ${accountName} account in Outer.`,
      )
    if (chosen.problem !== null)
      return answer(
        chosen,
        `${owner.name}'s ${accountName} account ${chosen.identity} is not working: ${chosen.problem}`,
      )
    const borrowed = Option.exists(declared, (entry) =>
      borrowedFamilies(entry.declaration).includes(chosen.family),
    )
    if (borrowed && !(pin?.grants?.accounts ?? []).includes(chosen.family))
      return answer(
        null,
        `${owner.name} has not let ${input.name} use their ${(yield* familyNames(chosen.family)).name} accounts; turning it on again in the Space asks them.`,
      )
    return answer(chosen, null)
  })
}

const presentedToken = (secret: Redacted.Redacted) =>
  Option.match(decodeSignedIn(Redacted.value(secret)), {
    onNone: () => secret,
    onSome: (credential) =>
      credential.type === "oauth" ? Redacted.make(credential.access) : secret,
  })

export function spacePluginAccountBearer(input: {
  readonly spaceId: string
  readonly pluginId: string
  readonly name: string
  readonly scopes?: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const resolved = yield* spacePluginAccount(input)
    if (resolved.account === null || resolved.reason !== null)
      return {
        kind: "withheld" as const,
        message:
          resolved.reason ?? `No ${input.name} account is set for this Space.`,
      }
    const held = scopesOf(resolved.account)
    const lacking = (input.scopes ?? []).filter(
      (scope) => !held.includes(scope),
    )
    if (lacking.length > 0)
      return {
        kind: "withheld" as const,
        message: `${resolved.ownerName}'s ${(yield* familyNames(resolved.account.family)).name} account ${resolved.account.identity} has not allowed ${input.name} what it needs (${lacking.join(", ")}); ${resolved.ownerName} can press Allow ${input.name} in the Space's settings.`,
      }
    const plugin = yield* ownerCopy(resolved.account.pluginId)
    return yield* openPluginAccountSecret({
      row: resolved.account,
      reader: { kind: "proxy", name: "the remote MCP proxy" },
      ...(plugin === undefined ? {} : { plugin }),
      use: (token) =>
        Effect.succeed({
          kind: "granted" as const,
          authorization: `Bearer ${Redacted.value(presentedToken(token))}`,
        }),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed({
            kind: "withheld" as const,
            message: `The ${input.name} account for this Space could not be read.`,
          }),
    ),
  )
}

export function refreshSpacePluginAccountBearer(input: {
  readonly spaceId: string
  readonly pluginId: string
  readonly name: string
}) {
  return Effect.gen(function* () {
    const resolved = yield* spacePluginAccount(input)
    if (resolved.account === null || resolved.reason !== null) return
    const plugin = yield* ownerCopy(resolved.account.pluginId)
    yield* openPluginAccountSecret({
      row: resolved.account,
      reader: { kind: "proxy", name: "the remote MCP proxy" },
      now: true,
      ...(plugin === undefined ? {} : { plugin }),
      use: () => Effect.void,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
    ),
  )
}

export function accountPushRefusal(input: {
  readonly declaration: PluginAccountsDeclaration
  readonly row: PluginAccountRow
  readonly name: string
}) {
  const push = input.declaration.repositories?.push
  if (push === undefined || scopesOf(input.row).includes(push)) return null
  const says =
    input.declaration.covers?.without.find((entry) => entry.scope === push)
      ?.says ?? `no ${push} scope`
  return `${input.name} account ${input.row.identity}: ${says}.`
}

export function spacePluginAccountToken(input: {
  readonly spaceId: string
  readonly pluginId: string
  readonly name: string
  readonly accountId: string
  readonly plugin?: LoadedPlugin
}) {
  return Effect.gen(function* () {
    const resolved = yield* spacePluginAccount(input)
    if (
      resolved.account === null ||
      resolved.reason !== null ||
      resolved.account.accountId !== input.accountId
    )
      return Option.none<Redacted.Redacted>()
    const plugin = input.plugin ?? (yield* ownerCopy(resolved.account.pluginId))
    return yield* openPluginAccountSecret({
      row: resolved.account,
      reader: { kind: "proxy", name: "the git proxy" },
      ...(plugin === undefined ? {} : { plugin }),
      use: (token) => Effect.succeed(Option.some(presentedToken(token))),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed(Option.none<Redacted.Redacted>()),
    ),
  )
}

const PluginAccountSecretRequestSchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
})

export function pluginOwnAccountSecret(input: {
  readonly pluginId: string
  readonly personId: string
  readonly request: unknown
}) {
  return Effect.gen(function* () {
    const plugin = (yield* (yield* LoadedPlugins).accountPinsFor({
      person: input.personId,
    })).find(
      (pin): pin is LoadedPlugin =>
        "artifact" in pin && pin.pluginId === input.pluginId,
    )
    const request = yield* Schema.decodeUnknownEffect(
      PluginAccountSecretRequestSchema,
    )(input.request ?? {}).pipe(
      Effect.catch(() =>
        refuse("refused", "An account read names at most an accountId."),
      ),
    )
    const rows = yield* ownedAccountRows(input.personId, input.pluginId)
    const row =
      request.accountId === undefined
        ? rows.find((candidate) => candidate.isDefault === 1)
        : rows.find((candidate) => candidate.accountId === request.accountId)
    if (row === undefined)
      return yield* refuse(
        "not_found",
        `There is no such ${input.pluginId} account to read.`,
      )
    return yield* openPluginAccountSecret({
      row,
      reader: { kind: "plugin", pluginId: input.pluginId },
      ...(plugin === undefined ? {} : { plugin }),
      use: (secret) =>
        Effect.succeed({
          accountId: row.accountId,
          identity: row.identity,
          secret: Redacted.value(secret),
        }),
    })
  })
}

function heldAccountSecretNames(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const account = yield* accountSpaceOf(personRef(input.personId))
    const vault = yield* Effect.serviceOption(PasswordVault)
    if (account === null || Option.isNone(vault)) return []
    const { keychain } = yield* vault.value.places(account.id)
    if (keychain === null) return []
    const prefix = readableSecretPrefix(input.pluginId)
    return (yield* vault.value.entries(keychain))
      .map((entry) => entry.username)
      .filter((name) => name.startsWith(prefix))
  })
}

export function personPluginAccountSecret(input: {
  readonly personId: string
  readonly pluginId: string
  readonly kindId?: string
}) {
  return Effect.gen(function* () {
    const rows = (yield* ownedAccountRows(
      input.personId,
      input.pluginId,
    )).filter(
      (row) => input.kindId === undefined || row.kindId === input.kindId,
    )
    const row = rows.find((candidate) => candidate.isDefault === 1) ?? rows[0]
    if (row !== undefined)
      return Option.some(
        yield* openPluginAccountSecret({
          row,
          reader: { kind: "plugin", pluginId: input.pluginId },
          use: (secret) => Effect.succeed(secret),
        }),
      )
    const held = (yield* heldAccountSecretNames(input)).at(-1)
    if (held === undefined) return Option.none<Redacted.Redacted>()
    const spaceId = yield* accountSpaceId(input.personId)
    return Option.some(
      yield* openNamedSecret({
        spaceId,
        name: held,
        use: (_entry, secret) => Effect.succeed(secret),
      }),
    )
  })
}

export function personHasPluginAccount(input: {
  readonly personId: string
  readonly pluginId: string
  readonly kindId?: string
}) {
  return Effect.gen(function* () {
    const rows = yield* ownedAccountRows(input.personId, input.pluginId)
    if (
      rows.some(
        (row) => input.kindId === undefined || row.kindId === input.kindId,
      )
    )
      return true
    return (yield* heldAccountSecretNames(input)).length > 0
  })
}

const CARRIED_ACCOUNT_CHECK_MILLIS = 20_000

function carriedAccountChecked(input: {
  readonly personId: string
  readonly pluginId: string
  readonly kind: PluginAccountKind
  readonly secret: Redacted.Redacted
}) {
  const named = {
    identity: `${input.kind.label} …${Redacted.value(input.secret).slice(-4)}`,
    label: null,
    scopes: [],
    commitIdentity: null,
  }
  return Effect.gen(function* () {
    const plugin = (yield* (yield* LoadedPlugins).accountPinsFor({
      person: input.personId,
    })).find(
      (pin): pin is LoadedPlugin =>
        "artifact" in pin && pin.pluginId === input.pluginId,
    )
    if (plugin === undefined) return named
    return yield* checkSecret({
      personId: input.personId,
      plugin,
      kind: input.kind,
      secret: input.secret,
      fields: {},
    }).pipe(Effect.timeout(CARRIED_ACCOUNT_CHECK_MILLIS))
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logInfo(
            "A carried-over account is named by its key's last characters: its plugin could not check it.",
            { pluginId: input.pluginId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(named)),
    ),
  )
}

export function carryOverPluginAccount(input: {
  readonly personId: string
  readonly pluginId: string
  readonly kind: PluginAccountKind
  readonly secret: Redacted.Redacted
}) {
  return Effect.gen(function* () {
    const rows = yield* ownedAccountRows(input.personId, input.pluginId)
    if (rows.some((row) => row.kindId === input.kind.id)) return false
    const accountId = `account_${(yield* (yield* Crypto.Crypto).randomUUIDv4).replaceAll("-", "")}`
    const custody = custodyOf(input.kind)
    const checked = yield* carriedAccountChecked(input)
    const secretName = yield* holdAccountSecret({
      personId: input.personId,
      accountId,
      custody,
      site: input.kind.site,
      secretName: secretNameFor({
        pluginId: input.pluginId,
        accountId,
        egressOnly: input.kind.egressOnly === true,
      }),
      secret: input.secret,
    })
    const now = new Date().toISOString()
    const database = yield* SqliteGatewayDatabase
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        const current = yield* familyAccountRows(input.personId, [
          input.kind.family,
        ])
        yield* database.db
          .insert(outerPluginAccounts)
          .values({
            accountId,
            personId: input.personId,
            pluginId: input.pluginId,
            ...modelLoginColumns(input.kind),
            identity: checked.identity,
            label: checked.identity,
            kindId: input.kind.id,
            secretName,
            custody,
            scopesJson: JSON.stringify(checked.scopes),
            isDefault: current.some((row) => row.isDefault === 1) ? 0 : 1,
            egressOnly: input.kind.egressOnly === true ? 1 : 0,
            problem: null,
            ...commitIdentityColumns(checked.commitIdentity),
            createdAt: now,
            updatedAt: now,
          })
          .run()
          .pipe(Effect.orDie)
      }),
      database,
    )
    yield* accountsChanged(input.pluginId, input.kind.family)
    return true
  })
}
