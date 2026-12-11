import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import type { FleetSpaceCredentialGrantV2 } from "@outer/gate/contracts/fleet-space-credential"
import {
  PASSWORD_ONE_TIME_CODE_FIELD,
  PASSWORD_REQUEST_ANSWER_TYPE,
  PASSWORD_REQUEST_PAYLOAD_KEY,
  type PasswordCustodyHolder,
  type PasswordEntry,
  type PasswordExternalSourceSummary,
  type PasswordHolder,
  type PasswordKind,
  type PasswordRefusalCode,
  type PasswordRequest,
  type PasswordScope,
  passwordApprovalOf,
  passwordFieldsOf,
  passwordNameOf,
  passwordScopeOf,
  passwordSiteIsLocal,
  passwordSiteIsLocalSuffix,
  passwordSiteIsLoopback,
} from "@outer/gate/contracts/passwords"
import { canonicalJson } from "@outer/utils/canonical-json"
import { parse } from "tldts"
import {
  Clock,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  type Types,
} from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { sha256Hex } from "#outer/crypto/hash"
import {
  FleetSpaceCredentialAuthority,
  type SpaceCredentialIdentity,
  type SpaceCredentialSubjectField,
} from "#outer/fleet/space-credential-authority"
import { makeSpaceCredentialUpkeep } from "#outer/fleet/space-credential-upkeep"
import { Journal } from "#outer/journal/journal"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  discoverExternalPasswordSources,
  inspectExternalPasswordSource,
  openExternalPassword,
  saveExternalPassword,
  type ExternalHeldPassword,
  type ExternalSourceSnapshot,
} from "#outer/passwords/external-sources"
import {
  readPasswordPolicies,
  recordPasswordPolicy,
  type PasswordPolicy,
} from "#outer/passwords/password-policy"
import { PASSWORD_USED, passwordUsedKind } from "#outer/passwords/password-used"
import { oneTimeCode, oneTimeCodeSetup } from "#outer/passwords/one-time-code"
import { askPasswordUseApproval } from "#outer/passwords/use-approval"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { PluginRuntimeLogger } from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import { personAccountSpace, personMainMount } from "#outer/spaces/main-mount"
import { activeSpaceMemberships } from "#outer/spaces/permissions/space-permission-sources"
import { resolveSpaceOwner } from "#outer/spaces/task-space-access"
import { RequestTaskService } from "#outer/task/core/request-task"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  custodyRefused,
  holdPasswordVault,
  isAccountToken,
  PasswordRefused,
  PasswordVault,
  passwordVaultRuntimeServicesOf,
} from "#outer/passwords/vault-service"
import * as Crypto from "@outer/utils/crypto"

const refuse = (code: PasswordRefusalCode, message: string) =>
  Effect.fail(new PasswordRefused({ code, message }))

export const KEYCHAIN_NOT_REACHABLE =
  "A shared Space never reaches anyone's keychain, so this password belongs to the Space."
const NOT_SHARED_HERE =
  "This password was not shared to this computer, so it is used only on the computers it was shared to. Run the Task on one of them, or save the password again here."

const passwordRequester = "passwords"

const requireOwnSite = (site: string) => {
  if (passwordSiteIsLoopback(site))
    return refuse(
      "invalid_request",
      `${site} is a loopback address, which names whichever computer the browser runs on, so a password cannot belong to it. Name the device's own network address or local name instead, such as 192.168.1.10 or router.local.`,
    )
  if (passwordSiteIsLocalSuffix(site))
    return refuse(
      "invalid_request",
      `${site} names every computer on the local network, so a password cannot belong to it. Name the device itself instead, such as router.${site}.`,
    )
  const parsed = parse(site, { allowPrivateDomains: true })
  if (
    passwordSiteIsLocal(site) &&
    parsed.isIcann !== true &&
    parsed.isPrivate !== true
  )
    return Effect.void
  if (parsed.isIp === true)
    return refuse(
      "invalid_request",
      `${site} is a public network address, so a password cannot belong to it. Name the site's domain instead, such as github.com.`,
    )
  return parsed.domain === null
    ? refuse(
        "invalid_request",
        `${site} is shared by many sites, like github.io or co.uk, so a password cannot belong to it. Name the site's own address instead, such as you.github.io.`,
      )
    : Effect.void
}

const GENERATED_PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_"
const GENERATED_PASSWORD_LENGTH = 24

type HolderPlace = {
  readonly holder: PasswordCustodyHolder
  readonly owner: FleetOwnerRef
  readonly spaceId: string
}

type HeldPassword = {
  readonly kind: "custody"
  readonly place: HolderPlace
  readonly identity: SpaceCredentialIdentity
  readonly grantFactId: string
  readonly sharedTo: ReadonlyArray<string>
  readonly entry: PasswordEntry
}

type ExternalVaultPassword = ExternalHeldPassword & {
  readonly kind: "external"
}

type ReachablePassword = HeldPassword | ExternalVaultPassword

type FieldValues = Readonly<Record<string, string>>

const NO_FIELDS: FieldValues = {}

const fieldNames = (
  fields: FieldValues,
): { readonly fields?: ReadonlyArray<string> } => {
  const names = Object.keys(fields).toSorted()
  return names.length === 0 ? {} : { fields: names }
}

const ONE_TIME_CODE_SETUP_INVALID =
  "The one-time code setup is neither a base32 key nor an otpauth://totp/ address, so nothing was saved."

export const makePasswordVault = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const custody = yield* FleetSpaceCredentialAuthority
  const upkeep = yield* makeSpaceCredentialUpkeep
  const tasks = yield* TaskQueryService
  const journal = yield* Journal
  const conversations = yield* ConversationReader
  const interactions = yield* TaskInteractionService
  const crypto = yield* Crypto.Crypto
  const computers = yield* Effect.serviceOption(LocalComputerIdentity)
  const requestTasks = yield* Effect.serviceOption(RequestTaskService)
  const loadedPlugins = yield* Effect.serviceOption(LoadedPlugins)
  const artifactHost = yield* Effect.serviceOption(PluginArtifactHost)
  const runtimeLogger = yield* Effect.serviceOption(PluginRuntimeLogger)

  const externalSnapshots = (input: {
    readonly personId: string
    readonly spaceId: string
  }): Effect.Effect<ReadonlyArray<ExternalSourceSnapshot>> => {
    const heldServices = passwordVaultRuntimeServicesOf(database)
    const loaded = Option.isSome(loadedPlugins)
      ? loadedPlugins.value
      : heldServices.loadedPlugins
    const host = Option.isSome(artifactHost)
      ? artifactHost.value
      : heldServices.artifactHost
    const logger = Option.isSome(runtimeLogger)
      ? runtimeLogger.value
      : heldServices.runtimeLogger
    if (loaded === undefined || host === undefined || logger === undefined)
      return Effect.succeed([])
    return Effect.gen(function* () {
      const handles = yield* discoverExternalPasswordSources(input)
      return yield* Effect.forEach(
        handles,
        (handle) =>
          inspectExternalPasswordSource({
            handle,
            personId: input.personId,
            spaceId: input.spaceId,
          }),
        { concurrency: 4 },
      )
    }).pipe(
      Effect.provideService(LoadedPlugins, loaded),
      Effect.provideService(PluginArtifactHost, host),
      Effect.provideService(PluginRuntimeLogger, logger),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
    )
  }

  const runOpenExternal = (input: {
    readonly held: ExternalHeldPassword
    readonly personId: string
    readonly spaceId: string
    readonly wantedFields: ReadonlyArray<string>
  }): Effect.Effect<
    {
      readonly secret: Redacted.Redacted
      readonly fields: Redacted.Redacted<FieldValues>
    },
    PasswordRefused
  > => {
    const heldServices = passwordVaultRuntimeServicesOf(database)
    const loaded = Option.isSome(loadedPlugins)
      ? loadedPlugins.value
      : heldServices.loadedPlugins
    const host = Option.isSome(artifactHost)
      ? artifactHost.value
      : heldServices.artifactHost
    const logger = Option.isSome(runtimeLogger)
      ? runtimeLogger.value
      : heldServices.runtimeLogger
    if (loaded === undefined || host === undefined || logger === undefined)
      return refuse(
        "source_unavailable",
        `${input.held.handle.displayName} is not reachable right now, so the password was not opened.`,
      )
    return openExternalPassword(input).pipe(
      Effect.provideService(LoadedPlugins, loaded),
      Effect.provideService(PluginArtifactHost, host),
      Effect.provideService(PluginRuntimeLogger, logger),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
    )
  }

  const runSaveExternal = (input: {
    readonly handle: ExternalHeldPassword["handle"]
    readonly personId: string
    readonly spaceId: string
    readonly site: string
    readonly username: string
    readonly kind: PasswordKind
    readonly secret: Redacted.Redacted
    readonly fields: Redacted.Redacted<FieldValues>
    readonly vault?: string | undefined
  }): Effect.Effect<PasswordEntry, PasswordRefused> => {
    const heldServices = passwordVaultRuntimeServicesOf(database)
    const loaded = Option.isSome(loadedPlugins)
      ? loadedPlugins.value
      : heldServices.loadedPlugins
    const host = Option.isSome(artifactHost)
      ? artifactHost.value
      : heldServices.artifactHost
    const logger = Option.isSome(runtimeLogger)
      ? runtimeLogger.value
      : heldServices.runtimeLogger
    if (loaded === undefined || host === undefined || logger === undefined)
      return refuse(
        "source_unavailable",
        `${input.handle.displayName} is not reachable right now, so nothing was saved.`,
      )
    return saveExternalPassword(input).pipe(
      Effect.provideService(LoadedPlugins, loaded),
      Effect.provideService(PluginArtifactHost, host),
      Effect.provideService(PluginRuntimeLogger, logger),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
    )
  }

  const runUseApproval = (input: {
    readonly taskId: string
    readonly entry: PasswordEntry
    readonly purpose: "fill" | "use" | "enroll"
  }): Effect.Effect<void, PasswordRefused> => {
    const heldServices = passwordVaultRuntimeServicesOf(database)
    const reqTasks = Option.isSome(requestTasks)
      ? requestTasks.value
      : heldServices.requestTasks
    const base = askPasswordUseApproval(input).pipe(
      Effect.provideService(TaskInteractionService, interactions),
      Effect.provideService(TaskQueryService, tasks),
      Effect.provideService(Crypto.Crypto, crypto),
    )
    return reqTasks === undefined
      ? base
      : base.pipe(Effect.provideService(RequestTaskService, reqTasks))
  }
  const refuseUnlessSharedHere = (password: HeldPassword) =>
    Option.isNone(computers)
      ? Effect.void
      : computers.value.current().pipe(
          Effect.mapError(custodyRefused),
          Effect.flatMap((here) =>
            password.sharedTo.includes(here.computerId)
              ? Effect.void
              : refuse("custody_unavailable", NOT_SHARED_HERE),
          ),
        )
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((at) => new Date(at).toISOString()),
  )
  const digest = (value: Schema.Json) =>
    sha256Hex([canonicalJson(value)]).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
    )

  const ownerOfSpace = (spaceId: string) =>
    resolveSpaceOwner(spaceId).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.map((space): FleetOwnerRef => space.owner),
      Effect.mapError(
        () =>
          new PasswordRefused({
            code: "invalid_request",
            message: "The Task's Space is not held on this computer.",
          }),
      ),
    )

  const isPersonal = (spaceId: string, owner: FleetOwnerRef) =>
    owner.kind !== "context_identity"
      ? Effect.succeed(false)
      : activeSpaceMemberships(spaceId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.map((members) =>
            members.every(
              (member) => member.principalId === owner.contextIdentityId,
            ),
          ),
        )

  const places = (spaceId: string) =>
    Effect.gen(function* () {
      const owner = yield* ownerOfSpace(spaceId)
      const space: HolderPlace = { holder: "space", owner, spaceId }
      if (
        owner.kind !== "context_identity" ||
        !(yield* isPersonal(spaceId, owner))
      )
        return { space, personal: false, keychain: null }
      const main = yield* personMainMount(database.db, owner.contextIdentityId)
      if (main !== undefined)
        return {
          space,
          personal: true,
          keychain: {
            holder: "keychain",
            owner,
            spaceId: main.spaceId,
          } satisfies HolderPlace,
        }
      const account = yield* personAccountSpace(
        database.db,
        owner.contextIdentityId,
      )
      return {
        space,
        personal: true,
        keychain:
          account === undefined
            ? null
            : ({
                holder: "space",
                owner,
                spaceId: account.spaceId,
              } satisfies HolderPlace),
      }
    })

  const reachedPlaces = (reached: {
    readonly space: HolderPlace
    readonly keychain: HolderPlace | null
  }) =>
    reached.keychain === null ||
    (reached.keychain.holder === reached.space.holder &&
      reached.keychain.spaceId === reached.space.spaceId)
      ? [reached.space]
      : [reached.space, reached.keychain]

  const credentialIdentity = (input: {
    readonly place: HolderPlace
    readonly site: string
    readonly username: string
  }) =>
    digest({
      holder: input.place.holder,
      site: input.site,
      username: input.username,
    }).pipe(
      Effect.map(
        (hex): SpaceCredentialIdentity => ({
          owner: input.place.owner,
          spaceId: input.place.spaceId,
          credentialId: `password-${hex}`,
        }),
      ),
    )

  const renewIfDue = (identity: SpaceCredentialIdentity) =>
    upkeep.renewIfDue(identity, { what: "A saved password" })

  const entryOf = (
    place: HolderPlace,
    record: FleetSpaceCredentialGrantV2,
    policy?: PasswordPolicy,
  ): PasswordEntry | null =>
    record.subject.kind === "password" &&
    record.subject.holder === place.holder &&
    record.status === "active"
      ? {
          site: record.subject.site,
          username: record.subject.username,
          kind:
            policy?.awsSigV4 === true
              ? "aws_sigv4"
              : record.subject.passwordKind,
          holder: place.holder,
          ...passwordScopeOf(record.subject),
          ...passwordFieldsOf(record.subject),
          ...passwordNameOf(record.subject),
          ...(policy?.requireApproval === true
            ? { requireApproval: true as const }
            : {}),
        }
      : null

  const heldAmong = (
    place: HolderPlace,
    credentialIds: ReadonlyArray<string>,
    renew: boolean,
  ) =>
    Effect.gen(function* () {
      const policies = yield* readPasswordPolicies({
        database,
        owner: place.owner,
        spaceId: place.spaceId,
      })
      const found: Array<HeldPassword> = []
      for (const credentialId of credentialIds) {
        const identity = {
          owner: place.owner,
          spaceId: place.spaceId,
          credentialId,
        }
        if (renew) yield* renewIfDue(identity)
        const current = yield* custody.current(identity).pipe(Effect.option)
        if (Option.isNone(current)) continue
        const entry = entryOf(
          place,
          current.value.record,
          policies.get(credentialId),
        )
        if (entry === null) continue
        found.push({
          kind: "custody",
          place,
          identity,
          grantFactId: current.value.factId,
          sharedTo: current.value.record.recipients.map(
            (recipient) => recipient.computer.computerId,
          ),
          entry,
        })
      }
      return found
    })

  const held = (place: HolderPlace, renew: boolean) =>
    custody
      .activeCredentialIds({ owner: place.owner, spaceId: place.spaceId })
      .pipe(
        Effect.mapError(custodyRefused),
        Effect.flatMap((credentialIds) =>
          heldAmong(place, credentialIds, renew),
        ),
      )

  const heldNamed = (
    place: HolderPlace,
    field: SpaceCredentialSubjectField,
    values: ReadonlyArray<string>,
    renew: boolean,
  ) =>
    custody
      .activeCredentialIdsNamed({
        owner: place.owner,
        spaceId: place.spaceId,
        field,
        values,
      })
      .pipe(
        Effect.mapError(custodyRefused),
        Effect.flatMap((credentialIds) =>
          heldAmong(place, credentialIds, renew),
        ),
      )

  const taskPlaces = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* tasks
        .getTask(taskId)
        .pipe(
          Effect.flatMap((found) =>
            Option.isSome(found)
              ? Effect.succeed(found.value)
              : refuse("invalid_request", "The calling Task is not held here."),
          ),
        )
      return { task, ...(yield* places(task.spaceRef.spaceId)) }
    })

  const heldForTask = (taskId: string, renew: boolean) =>
    Effect.gen(function* () {
      const reached = yield* taskPlaces(taskId)
      const custodyPasswords = yield* Effect.forEach(
        reachedPlaces(reached),
        (place) =>
          held(place, renew).pipe(
            Effect.map((found) =>
              place === reached.keychain
                ? found.map((password) => ({
                    ...password,
                    entry: { ...password.entry, holder: "keychain" as const },
                  }))
                : found,
            ),
          ),
      )
      const snapshots = yield* externalSnapshots({
        personId: reached.task.identity.personId,
        spaceId: reached.task.spaceRef.spaceId,
      })
      const externalPasswords: ReadonlyArray<ExternalVaultPassword> = snapshots
        .flatMap((snapshot) => snapshot.passwords)
        .map((password) => ({ ...password, kind: "external" as const }))
      const passwords: ReadonlyArray<ReachablePassword> = [
        ...custodyPasswords.flat(),
        ...externalPasswords,
      ]
      return {
        ...reached,
        snapshots,
        passwords,
      }
    })

  const choose = (input: {
    readonly passwords: ReadonlyArray<ReachablePassword>
    readonly site: string
    readonly username?: string | undefined
  }) =>
    Effect.gen(function* () {
      const matching = input.passwords.filter(
        (password) =>
          password.entry.site === input.site &&
          (input.username === undefined ||
            password.entry.username === input.username),
      )
      const preferred = matching.some(
        (password) => password.entry.holder === "space",
      )
        ? matching.filter((password) => password.entry.holder === "space")
        : matching.some((password) => password.entry.holder === "keychain")
          ? matching.filter((password) => password.entry.holder === "keychain")
          : matching
      if (preferred.length === 0)
        return yield* refuse(
          "password_not_found",
          input.username === undefined
            ? `No password for ${input.site} is saved where this Task can reach it.`
            : `No password for ${input.username} on ${input.site} is saved where this Task can reach it.`,
        )
      if (preferred.length > 1)
        return yield* refuse(
          "invalid_request",
          `Several logins are saved for ${input.site}; name the username to use.`,
        )
      return preferred[0]!
    })

  const placeOf = (input: {
    readonly spaceId: string
    readonly holder: PasswordCustodyHolder
  }) =>
    places(input.spaceId).pipe(
      Effect.flatMap((reached) =>
        input.holder === "space"
          ? Effect.succeed(reached.space)
          : reached.keychain === null
            ? refuse("keychain_not_reachable", KEYCHAIN_NOT_REACHABLE)
            : Effect.succeed(reached.keychain),
      ),
    )

  const resolveWritableExternalSource = (input: {
    readonly personId: string
    readonly spaceId: string
    readonly sourceId?: string | undefined
  }) =>
    Effect.gen(function* () {
      const snapshots = yield* externalSnapshots({
        personId: input.personId,
        spaceId: input.spaceId,
      })
      const writable = snapshots.filter((snapshot) => snapshot.writable)
      if (input.sourceId !== undefined) {
        const match = snapshots.find(
          (snapshot) => snapshot.handle.sourceId === input.sourceId,
        )
        if (match === undefined)
          return yield* refuse(
            "source_unavailable",
            `No external password source named ${input.sourceId} is enabled in this Space.`,
          )
        if (match.status === "locked")
          return yield* refuse(
            "source_locked",
            `${match.handle.displayName} is locked; unlock it before saving.`,
          )
        if (match.status !== "ready")
          return yield* refuse(
            "source_unavailable",
            `${match.handle.displayName} is not available right now${match.reason === undefined ? "." : `: ${match.reason}`}`,
          )
        if (!match.writable)
          return yield* refuse(
            "invalid_request",
            `${match.handle.displayName} is read-only and cannot save passwords.`,
          )
        return match
      }
      if (writable.length === 0) {
        const locked = snapshots.find(
          (snapshot) =>
            snapshot.status === "locked" && snapshot.handle.writableDeclared,
        )
        if (locked !== undefined)
          return yield* refuse(
            "source_locked",
            `${locked.handle.displayName} is locked; unlock it before saving.`,
          )
        return yield* refuse(
          "source_unavailable",
          "No writable external password source is enabled in this Space.",
        )
      }
      if (writable.length > 1)
        return yield* refuse(
          "invalid_request",
          "Several external password sources are enabled in this Space; name sourceId to save into one.",
        )
      return writable[0]!
    })

  const save = (input: {
    readonly spaceId: string
    readonly holder: PasswordHolder
    readonly site: string
    readonly username: string
    readonly kind: PasswordKind
    readonly scope: PasswordScope
    readonly secret: Redacted.Redacted
    readonly fields: Redacted.Redacted<FieldValues>
    readonly name?: string | undefined
    readonly requireApproval?: true | undefined
    readonly sourceId?: string | undefined
    readonly personId?: string | undefined
  }) =>
    Effect.gen(function* () {
      yield* requireOwnSite(input.site)
      const fields = Redacted.value(input.fields)
      const seed = fields[PASSWORD_ONE_TIME_CODE_FIELD]
      if (seed !== undefined && Option.isNone(oneTimeCodeSetup(seed)))
        return yield* refuse("invalid_request", ONE_TIME_CODE_SETUP_INVALID)
      if (
        input.name !== undefined &&
        (input.kind !== "token" || input.username !== input.name)
      )
        return yield* refuse(
          "invalid_request",
          `Only a token takes a name, and its username is its name, so ${input.name} was not saved.`,
        )
      if (input.holder === "external") {
        if (input.name !== undefined)
          return yield* refuse(
            "invalid_request",
            "Named secrets belong to Outer's vault or your keychain, not an external password source.",
          )
        const owner = yield* ownerOfSpace(input.spaceId)
        const personId =
          input.personId ??
          (owner.kind === "context_identity"
            ? owner.contextIdentityId
            : undefined)
        if (personId === undefined)
          return yield* refuse(
            "source_unavailable",
            "Saving to an external password source requires a person.",
          )
        const snapshot = yield* resolveWritableExternalSource({
          personId,
          spaceId: input.spaceId,
          sourceId: input.sourceId,
        })
        return yield* runSaveExternal({
          handle: snapshot.handle,
          personId,
          spaceId: input.spaceId,
          site: input.site,
          username: input.username,
          kind: input.kind,
          secret: input.secret,
          fields: input.fields,
          vault: snapshot.vault,
        })
      }
      const place = yield* placeOf({
        spaceId: input.spaceId,
        holder: input.holder,
      })
      const named =
        input.name === undefined
          ? undefined
          : (yield* held(place, false)).find(
              (password) =>
                password.entry.name === input.name &&
                password.entry.site !== input.site,
            )
      if (named !== undefined)
        return yield* refuse(
          "invalid_request",
          `The name ${input.name ?? ""} already belongs to the token for ${named.entry.site} here, so it was not saved. Remove that token first, or choose another name.`,
        )
      const identity = yield* credentialIdentity({
        place,
        site: input.site,
        username: input.username,
      })
      yield* upkeep
        .hold({
          ...identity,
          subject: {
            kind: "password",
            holder: place.holder,
            site: input.site,
            username: input.username,
            passwordKind: input.kind === "login" ? "login" : "token",
            ...input.scope,
            ...fieldNames(fields),
            ...passwordNameOf(input),
          },
          credential: Redacted.make({
            type: "password" as const,
            secret: Redacted.value(input.secret),
            ...(Object.keys(fields).length === 0 ? {} : { fields }),
          }),
        })
        .pipe(Effect.mapError(custodyRefused))
      const existingPolicies = yield* readPasswordPolicies({
        database,
        owner: place.owner,
        spaceId: place.spaceId,
      })
      const priorPolicy = existingPolicies.get(identity.credentialId)
      const nextAwsSigV4 = input.kind === "aws_sigv4"
      const nextRequireApproval = input.requireApproval === true
      if (
        nextAwsSigV4 ||
        nextRequireApproval ||
        priorPolicy?.awsSigV4 === true ||
        priorPolicy?.requireApproval === true
      ) {
        const authorPersonId =
          input.personId ??
          (place.owner.kind === "context_identity"
            ? place.owner.contextIdentityId
            : undefined)
        if (authorPersonId !== undefined)
          yield* recordPasswordPolicy({
            journal,
            owner: place.owner,
            spaceId: place.spaceId,
            credentialId: identity.credentialId,
            awsSigV4: nextAwsSigV4,
            requireApproval: nextRequireApproval,
            authorPersonId,
          }).pipe(Effect.mapError(custodyRefused))
      }
      return {
        site: input.site,
        username: input.username,
        kind: input.kind,
        holder: place.holder,
        ...input.scope,
        ...fieldNames(fields),
        ...passwordNameOf(input),
        ...passwordApprovalOf(input),
      } satisfies PasswordEntry
    })

  const openedFields = (stored: FieldValues, wanted: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      return Object.fromEntries(
        wanted.flatMap((name) => {
          const value = stored[name]
          if (value === undefined) return []
          if (name !== PASSWORD_ONE_TIME_CODE_FIELD) return [[name, value]]
          return Option.match(oneTimeCodeSetup(value), {
            onNone: () => [],
            onSome: (setup) => [[name, oneTimeCode(setup, at)]],
          })
        }),
      ) satisfies FieldValues
    })

  const use = <A, E, R>(input: {
    readonly taskId: string
    readonly useId: string
    readonly site: string
    readonly username?: string | undefined
    readonly holder?: PasswordHolder | undefined
    readonly purpose: "fill" | "use" | "enroll"
    readonly fields?: ReadonlyArray<string> | undefined
    readonly optionalFields?: ReadonlyArray<string> | undefined
    readonly use: (
      entry: PasswordEntry,
      secret: Redacted.Redacted,
      fields: Redacted.Redacted<FieldValues>,
    ) => Effect.Effect<A, E, R>
  }) =>
    Effect.gen(function* () {
      const reached = yield* heldForTask(input.taskId, true)
      const chosen = yield* choose({
        passwords: reached.passwords.filter(
          (password) =>
            !isAccountToken(password.entry) &&
            (input.holder === undefined ||
              password.entry.holder === input.holder),
        ),
        site: input.site,
        username: input.username,
      })
      const requiredFields = input.fields ?? []
      const missing = requiredFields.find(
        (name) => !(chosen.entry.fields ?? []).includes(name),
      )
      if (missing !== undefined)
        return yield* refuse(
          "password_not_found",
          `The saved login ${chosen.entry.username} on ${chosen.entry.site} keeps no ${missing}.`,
        )
      const wanted = [
        ...new Set([
          ...requiredFields,
          ...(input.optionalFields ?? []).filter((name) =>
            (chosen.entry.fields ?? []).includes(name),
          ),
        ]),
      ]
      if (chosen.entry.requireApproval === true)
        yield* runUseApproval({
          taskId: input.taskId,
          entry: chosen.entry,
          purpose: input.purpose,
        })
      const record = Effect.gen(function* () {
        yield* commitTaskEntry({
          journal,
          place: yield* conversations.placeOfTask(input.taskId),
          taskId: input.taskId,
          kind: passwordUsedKind,
          value: {
            spaceId: reached.task.spaceRef.spaceId,
            site: chosen.entry.site,
            holder: chosen.entry.holder === "space" ? "space" : "keychain",
            purpose: input.purpose,
          },
          content: [],
          idempotencyKey: [PASSWORD_USED, input.taskId, input.useId],
          author: { kind: "runtime", personId: reached.task.identity.personId },
        }).pipe(Effect.provideService(Crypto.Crypto, crypto))
      }).pipe(
        Effect.mapError(
          () =>
            new PasswordRefused({
              code: "custody_unavailable",
              message:
                "The password's use could not be recorded, so it was not used.",
            }),
        ),
      )
      if (chosen.kind === "external") {
        const opened = yield* runOpenExternal({
          held: chosen,
          personId: reached.task.identity.personId,
          spaceId: reached.task.spaceRef.spaceId,
          wantedFields: wanted,
        })
        yield* record
        return yield* input.use(chosen.entry, opened.secret, opened.fields)
      }
      yield* refuseUnlessSharedHere(chosen)
      yield* custody
        .install(chosen.identity)
        .pipe(Effect.mapError(custodyRefused))
      return yield* custody
        .withPassword({
          ...chosen.identity,
          grantFactId: chosen.grantFactId,
          use: (secret, stored) =>
            record.pipe(
              Effect.andThen(openedFields(Redacted.value(stored), wanted)),
              Effect.flatMap((fields) =>
                input.use(chosen.entry, secret, Redacted.make(fields)),
              ),
            ),
        })
        .pipe(
          Effect.catchTag("FleetCredentialCustodyError", () =>
            Effect.fail(custodyRefused()),
          ),
        )
    })

  const askedBefore = (requestId: string) =>
    interactions.requestTaskId(requestId).pipe(
      Effect.flatMap((requestTaskId) => tasks.getTask(requestTaskId)),
      Effect.map(
        Option.map((requestTask) =>
          requestTask.settlement?.lifecycle !== "terminal"
            ? ("pending" as const)
            : requestTask.settlement.externalResult?.outcome === "answered"
              ? ("saved" as const)
              : ("not_saved" as const),
        ),
      ),
      Effect.orElseSucceed(() =>
        Option.none<"pending" | "saved" | "not_saved">(),
      ),
    )

  const request = (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly site: string
    readonly username?: string | undefined
    readonly kind: PasswordKind
    readonly holder?: PasswordHolder | undefined
    readonly scope: PasswordScope
    readonly fields?: ReadonlyArray<string> | undefined
    readonly keepsPassword?: true | undefined
    readonly name?: string | undefined
    readonly requireApproval?: true | undefined
    readonly sourceId?: string | undefined
  }) =>
    Effect.gen(function* () {
      yield* requireOwnSite(input.site)
      if (
        input.name !== undefined &&
        (input.kind !== "token" ||
          (input.username !== undefined && input.username !== input.name))
      )
        return yield* refuse(
          "invalid_request",
          `Only a token takes a name, and its username is its name, so nothing was asked.`,
        )
      const reached = yield* taskPlaces(input.taskId)
      if (input.holder === "keychain" && reached.keychain === null)
        return yield* refuse("keychain_not_reachable", KEYCHAIN_NOT_REACHABLE)
      const snapshots =
        input.name !== undefined
          ? []
          : yield* externalSnapshots({
              personId: reached.task.identity.personId,
              spaceId: reached.task.spaceRef.spaceId,
            })
      const writableExternal: ReadonlyArray<PasswordExternalSourceSummary> =
        snapshots
          .filter((snapshot) => snapshot.writable)
          .map((snapshot) => ({
            sourceId: snapshot.handle.sourceId,
            displayName: snapshot.handle.displayName,
            ...(snapshot.vault === undefined ? {} : { vault: snapshot.vault }),
          }))
      if (input.holder === "external" && writableExternal.length === 0)
        return yield* refuse(
          "source_unavailable",
          "No writable external password source is enabled in this Space.",
        )
      const author = yield* tasks.getTaskAuthor(input.taskId).pipe(
        Effect.mapError(
          () =>
            new PasswordRefused({
              code: "invalid_request",
              message: "The asking Task's author could not be resolved.",
            }),
        ),
      )
      const addressee =
        author?.kind === "context_identity"
          ? author
          : reached.space.owner.kind === "context_identity"
            ? reached.space.owner
            : yield* refuse(
                "invalid_request",
                "A password request needs a person to answer it.",
              )
      const defaultHolders: ReadonlyArray<PasswordHolder> = [
        "space",
        ...(reachedPlaces(reached).length > 1 ? (["keychain"] as const) : []),
        ...(writableExternal.length > 0 ? (["external"] as const) : []),
      ]
      const passwordRequest: Types.Mutable<PasswordRequest> = {
        answerType: PASSWORD_REQUEST_ANSWER_TYPE,
        site: input.site,
        username: input.name ?? input.username ?? null,
        kind: input.kind,
        holders: input.holder === undefined ? defaultHolders : [input.holder],
        ...input.scope,
        ...passwordFieldsOf(input),
        ...passwordNameOf(input),
        ...passwordApprovalOf(input),
      }
      if (writableExternal.length > 0)
        passwordRequest.externalSources = writableExternal
      if (input.sourceId !== undefined)
        passwordRequest.sourceId = input.sourceId
      if (input.keepsPassword === true) passwordRequest.keepsPassword = true
      let asking = 0
      let requestId = ""
      while (true) {
        requestId = `password-request-${yield* digest({
          taskId: input.taskId,
          attemptId: input.attemptId,
          request: passwordRequest,
          asking,
        })}`
        const earlier = yield* askedBefore(requestId)
        if (Option.isNone(earlier)) break
        if (earlier.value === "pending")
          return { requestId, holders: passwordRequest.holders }
        if (earlier.value === "saved")
          return yield* refuse(
            "invalid_request",
            `This Attempt already asked for this password for ${input.site} and the person saved it, so it was not asked again. Use it with use_password or fill_login.`,
          )
        asking += 1
      }
      const asked = { requestId, holders: passwordRequest.holders }
      const createdAt = yield* now
      const login =
        input.name !== undefined
          ? `the token named ${input.name}`
          : input.username === undefined
            ? "a login"
            : `the login ${input.username}`
      const its =
        input.fields === undefined ? "" : `its ${input.fields.join(", ")}`
      const who = its === "" ? login : `${login} with ${its}`
      const limits = [
        ...(input.scope.paths === undefined
          ? []
          : [`on ${input.scope.paths.join(" or ")}`]),
        ...(input.scope.methods === undefined
          ? []
          : [`with ${input.scope.methods.join(" or ")}`]),
      ]
      const site =
        limits.length === 0
          ? input.site
          : `${input.site}, sent only ${limits.join(" ")}`
      yield* interactions
        .request({
          requester: passwordRequester,
          interaction: {
            id: requestId,
            personId: reached.task.identity.personId,
            kind: "question",
            status: "pending",
            response: null,
            createdAt,
            updatedAt: createdAt,
            payload: {
              addressee: { kind: "person", principals: [addressee] },
              scope: {
                taskId: input.taskId,
                attemptId: input.attemptId,
              },
              [PASSWORD_REQUEST_PAYLOAD_KEY]: passwordRequest,
              presentation: {
                title: `Save a password for ${input.site}`,
                message:
                  input.keepsPassword === true
                    ? `This Space's agent saved a new password for ${login} on ${site} and needs ${its}. Type them once and they are kept with the login; the agent only learns that they were saved.`
                    : passwordRequest.holders.length === 1 &&
                        passwordRequest.holders[0] === "space"
                      ? `This Space's agent needs ${who} for ${site}. Type it once and it is saved in this Space for every member's agents; the agent only learns that it was saved.`
                      : `This Space's agent needs ${who} for ${site}. Type it once and choose whether this Space or your keychain keeps it; the agent only learns that it was saved.`,
                options: [],
              },
              wait: true,
            },
          },
        })
        .pipe(
          Effect.catch(() =>
            askedBefore(requestId).pipe(
              Effect.flatMap((raced) =>
                Option.isSome(raced) && raced.value === "pending"
                  ? Effect.void
                  : refuse(
                      "invalid_request",
                      "The password request could not be raised.",
                    ),
              ),
            ),
          ),
        )
      return asked
    })

  const remove = (input: {
    readonly spaceId: string
    readonly holder: PasswordHolder
    readonly site: string
    readonly username: string
  }) =>
    Effect.gen(function* () {
      if (input.holder === "external")
        return yield* refuse(
          "invalid_request",
          "Remove passwords in your external password manager directly.",
        )
      const identity = yield* credentialIdentity({
        place: yield* placeOf({
          spaceId: input.spaceId,
          holder: input.holder,
        }),
        site: input.site,
        username: input.username,
      })
      return yield* upkeep
        .release(identity)
        .pipe(Effect.mapError(custodyRefused))
    })

  const addFields = (input: {
    readonly spaceId: string
    readonly holder: PasswordHolder
    readonly site: string
    readonly username: string
    readonly fields: Redacted.Redacted<FieldValues>
  }) =>
    Effect.gen(function* () {
      if (input.holder === "external")
        return yield* refuse(
          "invalid_request",
          "Additional fields for an external password must be saved when creating it or edited in the external password manager.",
        )
      const place = yield* placeOf({
        spaceId: input.spaceId,
        holder: input.holder,
      })
      const found = (yield* held(place, false)).find(
        (password) =>
          password.entry.site === input.site &&
          password.entry.username === input.username,
      )
      if (found === undefined)
        return yield* refuse(
          "password_not_found",
          `The login ${input.username} on ${input.site} is no longer saved, so its fields were not saved.`,
        )
      yield* custody
        .install(found.identity)
        .pipe(Effect.mapError(custodyRefused))
      const current = yield* custody
        .withPassword({
          ...found.identity,
          grantFactId: found.grantFactId,
          use: (secret, fields) => Effect.succeed({ secret, fields }),
        })
        .pipe(
          Effect.catchTag("FleetCredentialCustodyError", () =>
            Effect.fail(custodyRefused()),
          ),
        )
      return yield* save({
        spaceId: input.spaceId,
        holder: input.holder,
        site: input.site,
        username: input.username,
        kind: found.entry.kind,
        scope: passwordScopeOf(found.entry),
        ...passwordNameOf(found.entry),
        ...passwordApprovalOf(found.entry),
        secret: current.secret,
        fields: Redacted.make({
          ...Redacted.value(current.fields),
          ...Redacted.value(input.fields),
        }),
      })
    })

  const openNamed = <A, E, R>(input: {
    readonly spaceId: string
    readonly name: string
    readonly use: (
      entry: PasswordEntry,
      secret: Redacted.Redacted,
    ) => Effect.Effect<A, E, R>
  }) =>
    Effect.suspend(() => {
      const phases: Array<string> = []
      let startedAt = 0
      const reachedPhase = (phase: string) =>
        Effect.map(Clock.currentTimeMillis, (at) => {
          phases.push(`${phase} at ${at - startedAt} ms`)
        })
      return Effect.gen(function* () {
        startedAt = yield* Clock.currentTimeMillis
        const reached = yield* places(input.spaceId).pipe(
          Effect.mapError((cause) =>
            cause instanceof PasswordRefused ? cause : custodyRefused(),
          ),
        )
        yield* reachedPhase("places")
        const reachable = yield* Effect.forEach(
          reachedPlaces(reached),
          (place) => heldNamed(place, "name", [input.name], true),
        )
        yield* reachedPhase("held")
        const found = reachable
          .flat()
          .find((password) => password.entry.name === input.name)
        if (found === undefined)
          return yield* refuse(
            "password_not_found",
            `No token named ${input.name} is saved in this Space's vault or a keychain it reaches.`,
          )
        yield* refuseUnlessSharedHere(found)
        yield* custody
          .install(found.identity)
          .pipe(Effect.mapError(custodyRefused))
        yield* reachedPhase("installed")
        return yield* custody
          .withPassword({
            ...found.identity,
            grantFactId: found.grantFactId,
            use: (secret) => input.use(found.entry, secret),
          })
          .pipe(
            Effect.catchTag("FleetCredentialCustodyError", () =>
              Effect.fail(custodyRefused()),
            ),
            Effect.tap(() => reachedPhase("opened")),
          )
      }).pipe(
        Effect.onExit((exit) =>
          Effect.flatMap(Clock.currentTimeMillis, (at) => {
            const totalMs = at - startedAt
            const outcome = exit._tag === "Success" ? "opened" : "refused"
            const log =
              outcome === "opened" && totalMs < 1_000
                ? Effect.logDebug
                : Effect.logInfo
            return log("A saved secret was opened from the vault.", {
              code: "vault_secret_opened",
              spaceId: input.spaceId,
              outcome,
              totalMs,
              phases: phases.join(", "),
            })
          }),
        ),
      )
    })

  const holdsNamed = (input: {
    readonly spaceId: string
    readonly name: string
  }) =>
    Effect.gen(function* () {
      const reached = yield* places(input.spaceId)
      const reachable = yield* Effect.forEach(reachedPlaces(reached), (place) =>
        heldNamed(place, "name", [input.name], true),
      )
      const found = reachable
        .flat()
        .find((password) => password.entry.name === input.name)
      if (found === undefined) return false
      return yield* refuseUnlessSharedHere(found).pipe(
        Effect.andThen(custody.install(found.identity)),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    }).pipe(Effect.orElseSucceed(() => false))

  const savedHere = (input: {
    readonly spaceId: string
    readonly holder: PasswordHolder
    readonly site: string
    readonly username: string
  }) =>
    Effect.gen(function* () {
      if (input.holder === "external") return false
      const place = yield* placeOf({
        spaceId: input.spaceId,
        holder: input.holder,
      })
      const identity = yield* credentialIdentity({
        place,
        site: input.site,
        username: input.username,
      })
      const current = yield* custody.current(identity).pipe(Effect.option)
      return (
        Option.isSome(current) && entryOf(place, current.value.record) !== null
      )
    })

  return {
    places,
    externalSnapshots,
    savedHere,
    holdsNamed,
    openNamed,
    entries: (place: HolderPlace) =>
      held(place, false).pipe(
        Effect.map((found) => found.map((password) => password.entry)),
      ),
    entriesFor: (place: HolderPlace, usernames: ReadonlyArray<string>) =>
      heldNamed(place, "username", usernames, false).pipe(
        Effect.map((found) => found.map((password) => password.entry)),
      ),
    remove,
    list: (taskId: string) =>
      heldForTask(taskId, false).pipe(
        Effect.map((reached) =>
          reached.passwords.map((password) => password.entry),
        ),
      ),
    save,
    addFields,
    saveNewForTask: (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly holder: PasswordHolder
      readonly site: string
      readonly username: string
      readonly scope: PasswordScope
      readonly fields?: ReadonlyArray<string> | undefined
      readonly requireApproval?: true | undefined
      readonly sourceId?: string | undefined
    }) =>
      Effect.gen(function* () {
        const reached = yield* taskPlaces(input.taskId)
        const characters = yield* Effect.forEach(
          Array.from({ length: GENERATED_PASSWORD_LENGTH }),
          () =>
            crypto
              .randomIntBetween(0, GENERATED_PASSWORD_ALPHABET.length, {
                halfOpen: true,
              })
              .pipe(
                Effect.map((index) => GENERATED_PASSWORD_ALPHABET[index] ?? ""),
              ),
        )
        const saved = yield* save({
          spaceId: reached.space.spaceId,
          holder: input.holder,
          site: input.site,
          username: input.username,
          kind: "login",
          scope: input.scope,
          secret: Redacted.make(characters.join("")),
          fields: Redacted.make(NO_FIELDS),
          ...passwordApprovalOf(input),
          sourceId: input.sourceId,
          personId: reached.task.identity.personId,
        })
        if (input.fields === undefined) return { saved, asked: null }
        const asked = yield* request({
          taskId: input.taskId,
          attemptId: input.attemptId,
          site: input.site,
          username: input.username,
          kind: "login",
          holder: input.holder,
          scope: input.scope,
          fields: input.fields,
          keepsPassword: true,
          ...passwordApprovalOf(input),
          sourceId: input.sourceId,
        })
        return { saved, asked }
      }),
    use,
    request,
  }
})

export const passwordVaultLayer = Layer.effect(
  PasswordVault,
  Effect.gen(function* () {
    const vault = yield* makePasswordVault
    yield* holdPasswordVault(yield* SqliteGatewayDatabase, vault)
    return vault
  }),
)
