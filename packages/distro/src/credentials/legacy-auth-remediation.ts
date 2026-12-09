import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  type GatewayJsonValue,
  GatewayJsonObjectSchema,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import { RunnerAuthPlaceholderDocumentSchema } from "@outer/invocation-runtime-protocol"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { PlatformError } from "effect/PlatformError"
import { type Path as EffectPath, Path } from "effect/Path"
import { durableIdentityPathSegment, sha256Hex } from "#outer/crypto/hash"
import { outerLegacyAuthRemediations } from "#outer/database/ambient-execution-schema"
import { OuterUsersRepository } from "#outer/users/repository"
import * as Crypto from "@outer/utils/crypto"

const LEGACY_AUTH_REMEDIATION_SCHEMA_VERSION =
  "legacy-auth-remediation.v1" as const

const LegacyAuthRemediationRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(LEGACY_AUTH_REMEDIATION_SCHEMA_VERSION),
  remediationId: Schema.NonEmptyString,
  sourceFingerprint: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  sourceClass: Schema.Literals(["auth_file", "symbolic_link"]),
  relativePath: Schema.String.check(
    Schema.isPattern(/^users\/(?!\.{1,2}\/)[^/\\]+\/shared-auth\/auth\.json$/u),
  ),
  personId: Schema.NullOr(Schema.NonEmptyString),
  providerIds: Schema.Array(Schema.NonEmptyString),
  disposition: Schema.Literals(["removed", "refused"]),
  remediationAction: Schema.Literals([
    "external_rotation_required",
    "local_credential_disabled_external_rotation_required",
    "retry_cleanup_before_credential_use",
  ]),
  remediatedAt: Schema.NonEmptyString,
})
export type LegacyAuthRemediationRecord = Schema.Schema.Type<
  typeof LegacyAuthRemediationRecordSchema
>

type LegacyAuthRemediationNotification = {
  readonly providerId: string | null
  readonly action:
    | "external_rotation_required"
    | "local_credential_disabled_external_rotation_required"
  readonly remediatedAt: string
}

export class LegacyAuthRemediationError extends Data.TaggedError(
  "LegacyAuthRemediationError",
)<{
  readonly code: "cleanup_refused" | "io"
  readonly message: string
  readonly affectedSourceFingerprints: ReadonlyArray<string>
}> {}

export type LegacyAuthRemediationServiceApi = {
  readonly remediateBeforeTaskAdmission: (input: {
    readonly dataRoot: string
    readonly now?: string
  }) => Effect.Effect<
    ReadonlyArray<LegacyAuthRemediationRecord>,
    LegacyAuthRemediationError,
    Crypto.Crypto
  >
}

export class LegacyAuthRemediationService extends Context.Service<
  LegacyAuthRemediationService,
  LegacyAuthRemediationServiceApi
>()("@outer/distro/LegacyAuthRemediationService") {}

const decodeRecord = Schema.decodeUnknownEffect(
  LegacyAuthRemediationRecordSchema,
  { onExcessProperty: "error" },
)
const LegacyAuthRemediationRecordJsonSchema = Schema.fromJsonString(
  LegacyAuthRemediationRecordSchema,
)
const decodeRecordJson = Schema.decodeUnknownEffect(
  LegacyAuthRemediationRecordJsonSchema,
  { onExcessProperty: "error" },
)
const encodeRecordJson = Schema.encodeEffect(
  LegacyAuthRemediationRecordJsonSchema,
)
const decodeGatewayJsonValue = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatewayJsonValueSchema),
)
const decodeGatewayJsonObject = Schema.decodeUnknownEffect(
  GatewayJsonObjectSchema,
)
const decodeGatewayJsonString = Schema.decodeUnknownEffect(Schema.String)
const decodeCurrentPlaceholderDocument = Schema.decodeUnknownEffect(
  RunnerAuthPlaceholderDocumentSchema,
  { onExcessProperty: "error" },
)

const NotSymbolicLinkCauseSchema = Schema.Struct({
  code: Schema.Literal("EINVAL"),
})

function missingPath(cause: PlatformError) {
  return cause.reason._tag === "NotFound"
}

function sourceFingerprint(relativePath: string) {
  return sha256Hex([`legacy-auth-path.v1\0${relativePath}`]).pipe(
    Effect.map((digest) => `sha256:${digest}` as const),
  )
}

export function listLegacyAuthRemediationNotifications(personId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ recordJson: outerLegacyAuthRemediations.recordJson })
      .from(outerLegacyAuthRemediations)
      .where(eq(outerLegacyAuthRemediations.disposition, "removed"))
      .all()
    const notifications = new Map<string, LegacyAuthRemediationNotification>()
    for (const { recordJson } of rows) {
      const decoded = yield* decodeRecordJson(recordJson).pipe(Effect.option)
      if (Option.isNone(decoded)) continue
      const remediation = decoded.value
      if (remediation.personId !== personId) continue
      if (
        remediation.remediationAction === "retry_cleanup_before_credential_use"
      )
        continue
      const providerIds =
        remediation.providerIds.length > 0
          ? remediation.providerIds
          : ([null] as const)
      for (const providerId of providerIds) {
        const key = providerId ?? "*"
        const current = notifications.get(key)
        if (!current || current.remediatedAt < remediation.remediatedAt) {
          notifications.set(key, {
            providerId,
            action: remediation.remediationAction,
            remediatedAt: remediation.remediatedAt,
          })
        }
      }
    }
    return [...notifications.values()].sort((left, right) =>
      String(left.providerId).localeCompare(String(right.providerId)),
    )
  })
}

function safeRelativeAuthPath(input: {
  readonly dataRoot: string
  readonly userEntry: string
  readonly pathService: EffectPath
}) {
  return Effect.sync(() => {
    const usersRoot = input.pathService.resolve(input.dataRoot, "users")
    const candidate = input.pathService.resolve(
      usersRoot,
      input.userEntry,
      "shared-auth",
      "auth.json",
    )
    const relative = input.pathService
      .relative(input.pathService.resolve(input.dataRoot), candidate)
      .split(input.pathService.sep)
      .join("/")
    return relative.startsWith("users/") && !relative.includes("../")
      ? { candidate, relative }
      : null
  })
}

function userPathSegment(localAuthUserId: string) {
  return durableIdentityPathSegment("user", "outer.runtime-path.user", [
    localAuthUserId,
  ])
}

function isCurrentPlaceholderDocument(value: GatewayJsonValue) {
  return decodeCurrentPlaceholderDocument(value).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  )
}

function legacyProviderIds(value: GatewayJsonValue) {
  const found = new Set<string>()
  const visit = (
    candidate: GatewayJsonValue,
    key?: string,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const stringValue = yield* decodeGatewayJsonString(candidate).pipe(
        Effect.option,
      )
      if (Option.isSome(stringValue) && key === "providerId") {
        const providerId = stringValue.value.trim()
        if (providerId) found.add(providerId)
        return
      }
      if (Array.isArray(candidate)) {
        yield* Effect.forEach(candidate, (entry) => visit(entry), {
          discard: true,
        })
        return
      }
      const object = yield* decodeGatewayJsonObject(candidate).pipe(
        Effect.option,
      )
      if (Option.isNone(object)) return
      if (key === "providers") {
        for (const providerId of Object.keys(object.value)) {
          if (providerId.trim()) found.add(providerId.trim())
        }
      }
      yield* Effect.forEach(
        Object.entries(object.value),
        ([nestedKey, nested]) => visit(nested, nestedKey),
        { discard: true },
      )
    })
  return visit(value).pipe(Effect.map(() => [...found].sort()))
}

export const legacyAuthRemediationServiceLayer = Layer.effect(
  LegacyAuthRemediationService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const fileSystem = yield* FileSystem
    const pathService = yield* Path
    const users = yield* OuterUsersRepository
    const identities = yield* ContextIdentityPersistenceRepository

    const readLink = (absolutePath: string) =>
      fileSystem.readLink(absolutePath).pipe(
        Effect.map(Option.some),
        Effect.catch((cause) =>
          missingPath(cause) ||
          (cause.reason._tag === "Unknown" &&
            Schema.is(NotSymbolicLinkCauseSchema)(cause.reason.cause))
            ? Effect.succeed(Option.none())
            : Effect.fail(cause),
        ),
      )

    const inspectDirectory = (
      absolutePath: string,
      ownerUid: Option.Option<number>,
    ) =>
      Effect.gen(function* () {
        const linked = yield* readLink(absolutePath)
        if (Option.isSome(linked))
          return yield* Effect.fail(
            new LegacyAuthRemediationError({
              code: "cleanup_refused",
              message:
                "Legacy auth cleanup refuses symbolic-link directory custody.",
              affectedSourceFingerprints: [],
            }),
          )
        const info = yield* fileSystem.stat(absolutePath).pipe(
          Effect.map(Option.some),
          Effect.catch((cause) =>
            missingPath(cause)
              ? Effect.succeed(Option.none())
              : Effect.fail(cause),
          ),
        )
        if (Option.isNone(info)) return false
        const canonical = yield* fileSystem.realPath(absolutePath)
        if (
          info.value.type !== "Directory" ||
          canonical !== absolutePath ||
          (info.value.mode & 0o022) !== 0 ||
          (Option.isSome(ownerUid) &&
            (Option.isNone(info.value.uid) ||
              info.value.uid.value !== ownerUid.value))
        )
          return yield* Effect.fail(
            new LegacyAuthRemediationError({
              code: "cleanup_refused",
              message:
                "Legacy auth cleanup directory custody does not match the runtime root.",
              affectedSourceFingerprints: [],
            }),
          )
        return true
      })

    const validateAuthParents = (
      canonicalRoot: string,
      relativePath: string,
      ownerUid: Option.Option<number>,
    ) =>
      Effect.gen(function* () {
        const userEntry = relativePath.split("/")[1]
        if (!userEntry || userEntry === "." || userEntry === "..")
          return yield* Effect.fail(
            new LegacyAuthRemediationError({
              code: "cleanup_refused",
              message: "Legacy auth cleanup refused an invalid user path.",
              affectedSourceFingerprints: [],
            }),
          )
        for (const directory of [
          pathService.join(canonicalRoot, "users"),
          pathService.join(canonicalRoot, "users", userEntry),
          pathService.join(canonicalRoot, "users", userEntry, "shared-auth"),
        ]) {
          if (!(yield* inspectDirectory(directory, ownerUid))) return false
        }
        return true
      })

    const authFilePresent = (absolutePath: string) =>
      Effect.gen(function* () {
        if (Option.isSome(yield* readLink(absolutePath))) return true
        return yield* fileSystem.stat(absolutePath).pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            missingPath(cause) ? Effect.succeed(false) : Effect.fail(cause),
          ),
        )
      })

    const persist = (record: LegacyAuthRemediationRecord) =>
      Effect.gen(function* () {
        const recordJson = yield* encodeRecordJson(record)
        return yield* database.db
          .insert(outerLegacyAuthRemediations)
          .values({
            remediationId: record.remediationId,
            sourceFingerprint: record.sourceFingerprint,
            sourceClass: record.sourceClass,
            disposition: record.disposition,
            recordJson,
            remediatedAt: record.remediatedAt,
          })
          .onConflictDoUpdate({
            target: outerLegacyAuthRemediations.sourceFingerprint,
            set: {
              sourceClass: record.sourceClass,
              disposition: record.disposition,
              recordJson,
              remediatedAt: record.remediatedAt,
            },
          })
          .run()
      })

    const pending = () =>
      database.db
        .select({ recordJson: outerLegacyAuthRemediations.recordJson })
        .from(outerLegacyAuthRemediations)
        .where(eq(outerLegacyAuthRemediations.disposition, "refused"))
        .all()

    const remediateOne = (input: {
      readonly absolutePath: string
      readonly relativePath: string
      readonly now: string
      readonly existing?: LegacyAuthRemediationRecord
      readonly personId: string | null
      readonly canonicalRoot: string
      readonly ownerUid: Option.Option<number>
    }) =>
      Effect.gen(function* () {
        const fingerprint = yield* sourceFingerprint(input.relativePath).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
        )
        yield* validateAuthParents(
          input.canonicalRoot,
          input.relativePath,
          input.ownerUid,
        )
        const link = yield* readLink(input.absolutePath)
        const sourceClass = Option.isSome(link)
          ? ("symbolic_link" as const)
          : ("auth_file" as const)
        let discoveredProviderIds: ReadonlyArray<string> = []
        if (sourceClass === "auth_file") {
          const fileInfo = yield* fileSystem.stat(input.absolutePath)
          const canonicalFile = yield* fileSystem.realPath(input.absolutePath)
          if (
            fileInfo.type !== "File" ||
            canonicalFile !== input.absolutePath ||
            (Option.isSome(input.ownerUid) &&
              (Option.isNone(fileInfo.uid) ||
                fileInfo.uid.value !== input.ownerUid.value))
          )
            return yield* Effect.fail(
              new LegacyAuthRemediationError({
                code: "cleanup_refused",
                message:
                  "Legacy auth file custody does not match the runtime root.",
                affectedSourceFingerprints: [fingerprint],
              }),
            )
        }
        if (sourceClass === "auth_file") {
          const content = yield* fileSystem.readFileString(input.absolutePath)
          const decoded = yield* decodeGatewayJsonValue(content).pipe(
            Effect.option,
          )
          const currentPlaceholder =
            Option.isSome(decoded) &&
            (yield* isCurrentPlaceholderDocument(decoded.value))
          if (currentPlaceholder && !input.existing) return null
          if (!currentPlaceholder) {
            discoveredProviderIds = yield* Option.match(decoded, {
              onNone: () => Effect.succeed([]),
              onSome: legacyProviderIds,
            })
          }
        }
        const enrolledProviderIds = new Set(
          input.personId
            ? (yield* users.listProviderAuth(input.personId)).map(
                ({ providerId }) => providerId,
              )
            : [],
        )
        const identifiedProviders =
          discoveredProviderIds.length > 0 &&
          discoveredProviderIds.every((providerId) =>
            enrolledProviderIds.has(providerId),
          )
            ? discoveredProviderIds
            : enrolledProviderIds
        const providerIds = [
          ...new Set([
            ...(input.existing?.providerIds ?? []),
            ...identifiedProviders,
          ]),
        ].sort()
        const planned = yield* decodeRecord({
          schemaVersion: LEGACY_AUTH_REMEDIATION_SCHEMA_VERSION,
          remediationId:
            input.existing?.remediationId ??
            `legacy-auth-remediation:${yield* crypto.randomUUIDv4}`,
          sourceFingerprint: fingerprint,
          sourceClass,
          relativePath: input.relativePath,
          personId: input.existing?.personId ?? input.personId,
          providerIds,
          disposition: "refused",
          remediationAction: "retry_cleanup_before_credential_use",
          remediatedAt: input.now,
        })
        yield* persist(planned)
        if (
          !(yield* validateAuthParents(
            input.canonicalRoot,
            input.relativePath,
            input.ownerUid,
          ))
        )
          return planned
        const removed = yield* fileSystem
          .remove(input.absolutePath, { force: true })
          .pipe(Effect.exit)
        if (removed._tag === "Failure") return planned
        if (yield* authFilePresent(input.absolutePath)) return planned
        const personId = input.personId
        if (personId) {
          const blocked = yield* Effect.forEach(
            providerIds,
            (providerId) =>
              users.removeProviderAccounts({
                personId,
                providerId,
              }),
            { concurrency: 1 },
          ).pipe(Effect.exit)
          if (blocked._tag === "Failure") return planned
        }
        const completed = yield* decodeRecord({
          ...planned,
          disposition: "removed",
          remediationAction:
            input.personId && providerIds.length > 0
              ? "local_credential_disabled_external_rotation_required"
              : "external_rotation_required",
        })
        yield* persist(completed)
        return completed
      })

    return LegacyAuthRemediationService.of({
      remediateBeforeTaskAdmission: (input) =>
        Effect.gen(function* () {
          const now =
            input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
          const canonicalRoot = yield* fileSystem.realPath(input.dataRoot)
          const rootInfo = yield* fileSystem.stat(canonicalRoot)
          const usersRoot = pathService.join(canonicalRoot, "users")
          yield* inspectDirectory(usersRoot, rootInfo.uid)
          const knownUsers = yield* users.listUsers()
          const personIdsByPathSegment = new Map(
            (yield* Effect.forEach(knownUsers, (user) =>
              Effect.gen(function* () {
                const binding =
                  yield* identities.getActiveLocalAuthContextBinding(user.id)
                if (binding?.identity.kind !== "context_identity") return []
                const pathSegment = yield* userPathSegment(user.id).pipe(
                  Effect.provideService(Crypto.Crypto, crypto),
                )
                return [
                  [pathSegment, binding.identity.contextIdentityId] as const,
                ]
              }),
            )).flat(),
          )
          const userEntries = yield* fileSystem
            .readDirectory(usersRoot)
            .pipe(
              Effect.catch((cause) =>
                missingPath(cause) ? Effect.succeed([]) : Effect.fail(cause),
              ),
            )
          const candidateOptions = yield* Effect.forEach(
            userEntries,
            (userEntry) =>
              safeRelativeAuthPath({
                dataRoot: canonicalRoot,
                userEntry,
                pathService,
              }),
          )
          const candidates = candidateOptions.filter(
            (candidate): candidate is NonNullable<typeof candidate> =>
              candidate !== null,
          )
          const knownPending = yield* pending()
          const pendingRecords = yield* Effect.forEach(
            knownPending,
            ({ recordJson }) => decodeRecordJson(recordJson),
          )
          const byRelativePath = new Map(
            pendingRecords.map((record) => [record.relativePath, record]),
          )
          for (const record of pendingRecords) {
            const absolutePath = pathService.resolve(
              canonicalRoot,
              record.relativePath,
            )
            const parentsPresent = yield* validateAuthParents(
              canonicalRoot,
              record.relativePath,
              rootInfo.uid,
            )
            if (!parentsPresent || !(yield* authFilePresent(absolutePath))) {
              const personId =
                record.personId ??
                personIdsByPathSegment.get(
                  record.relativePath.split("/")[1]!,
                ) ??
                null
              const affected = new Set(record.providerIds)
              if (personId && affected.size === 0) {
                for (const profile of yield* users.listProviderAuth(personId)) {
                  affected.add(profile.providerId)
                }
              }
              const recovering = yield* decodeRecord({
                ...record,
                personId,
                providerIds: [...affected].sort(),
              })
              yield* persist(recovering)
              if (personId) {
                yield* Effect.forEach(
                  affected,
                  (providerId) =>
                    users.removeProviderAccounts({ personId, providerId }),
                  { concurrency: 1 },
                )
              }
              yield* persist(
                yield* decodeRecord({
                  ...recovering,
                  disposition: "removed",
                  remediationAction:
                    personId && affected.size > 0
                      ? "local_credential_disabled_external_rotation_required"
                      : "external_rotation_required",
                  remediatedAt: now,
                }),
              )
            }
          }
          const results = yield* Effect.forEach(
            candidates,
            (candidate) =>
              validateAuthParents(
                canonicalRoot,
                candidate.relative,
                rootInfo.uid,
              ).pipe(
                Effect.flatMap((parentsPresent) =>
                  parentsPresent
                    ? authFilePresent(candidate.candidate)
                    : Effect.succeed(false),
                ),
                Effect.flatMap((exists) =>
                  exists
                    ? remediateOne({
                        absolutePath: candidate.candidate,
                        canonicalRoot,
                        ownerUid: rootInfo.uid,
                        relativePath: candidate.relative,
                        now,
                        existing: byRelativePath.get(candidate.relative),
                        personId:
                          personIdsByPathSegment.get(
                            candidate.relative.split("/")[1]!,
                          ) ?? null,
                      })
                    : Effect.succeed(null),
                ),
              ),
            { concurrency: 4 },
          )
          const records = results.filter(
            (record): record is LegacyAuthRemediationRecord => record !== null,
          )
          const refused = records.filter(
            (record) => record.disposition === "refused",
          )
          if (refused.length > 0) {
            return yield* Effect.fail(
              new LegacyAuthRemediationError({
                code: "cleanup_refused",
                message:
                  "Legacy auth material could not be removed before Task admission.",
                affectedSourceFingerprints: refused.map(
                  (record) => record.sourceFingerprint,
                ),
              }),
            )
          }
          return records
        }).pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterrupts(cause)) return Effect.interrupt
            const failure = Cause.findErrorOption(cause)
            return Effect.fail(
              !Cause.hasDies(cause) &&
                Option.isSome(failure) &&
                failure.value instanceof LegacyAuthRemediationError
                ? failure.value
                : new LegacyAuthRemediationError({
                    code: "io",
                    message:
                      "Legacy auth remediation failed before Task admission.",
                    affectedSourceFingerprints: [],
                  }),
            )
          }),
        ),
    })
  }),
)
