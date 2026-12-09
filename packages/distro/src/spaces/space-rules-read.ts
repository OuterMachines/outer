import { readSpaceIdentity } from "#outer/spaces/space-identity"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  decodeSpaceRules,
  isAccountSpaceId,
  SPACE_RULES_PATH,
  type SpaceRules,
  spaceRulesLayeredOver,
} from "@outer/gate/contracts/space-rules"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { Data, Effect, Schema } from "effect"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { personMainMount } from "#outer/spaces/main-mount"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"

const SpaceRulesErrorCodeSchema = Schema.Literals([
  "space_missing",
  "rules_missing",
  "rules_invalid",
  "base_changed",
  "changed_elsewhere",
  "not_authorized",
  "seat_unavailable",
  "recovery_not_safe",
  "handoff_pending",
  "storage_failed",
  "place_owner_required",
  "managed_policy",
  "secret_in_rules",
])

export class SpaceRulesError extends Data.TaggedError("SpaceRulesError")<{
  readonly code: typeof SpaceRulesErrorCodeSchema.Type
  readonly message: string
  readonly cause?: unknown
}> {}

export function spaceRulesFailure(
  code: SpaceRulesError["code"],
  message: string,
  cause?: unknown,
) {
  return new SpaceRulesError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export type SpaceRulesRevision = {
  readonly spaceId: string
  readonly folderId: string
  readonly versionId: string
  readonly digest: string | null
  readonly revision: number
  readonly committedAt: string
}

export type SpaceRulesPin = {
  readonly versionId: string
  readonly mainVersionId: string | null
}

export function spaceRulesIdentityOf(pin: SpaceRulesPin) {
  return pin.mainVersionId === null
    ? pin.versionId
    : `${pin.versionId} over ${pin.mainVersionId}`
}

export function spaceRulesPinOfIdentity(identity: string): SpaceRulesPin {
  const [versionId = identity, mainVersionId] = identity.split(" over ")
  return { versionId, mainVersionId: mainVersionId ?? null }
}

export type SpaceRulesView = {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly owner: OwnerPrincipalRef
  readonly revision: SpaceRulesRevision
  readonly file: SpaceRules
  readonly beneath: SpaceRulesRevision | null
  readonly rules: SpaceRules
  readonly pin: SpaceRulesPin
}

function ownerOf(row: {
  readonly ownerKind: string
  readonly ownerId: string
}): OwnerPrincipalRef {
  return row.ownerKind === "collective"
    ? { kind: "collective", collectiveContextId: row.ownerId }
    : { kind: "context_identity", contextIdentityId: row.ownerId }
}

const storage = (message: string) => (cause: unknown) =>
  cause instanceof SpaceRulesError
    ? cause
    : spaceRulesFailure("storage_failed", message, cause)

export function readRulesSpace(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return readSpaceIdentity(database, spaceId).pipe(
    Effect.mapError(storage("The Space could not be read.")),
    Effect.flatMap((row) =>
      row === undefined
        ? Effect.fail(
            spaceRulesFailure(
              "space_missing",
              `Space ${spaceId} does not exist.`,
            ),
          )
        : Effect.succeed({ ...row, owner: ownerOf(row) }),
    ),
  )
}

export function readSpaceRulesTextOfDigest(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly digest: string
}) {
  return input.database.db
    .select({ text: outerSpaceFolderVersions.rulesText })
    .from(outerSpaceFolderVersions)
    .innerJoin(
      outerSpaceFolders,
      eq(outerSpaceFolders.folderId, outerSpaceFolderVersions.folderId),
    )
    .where(
      and(
        eq(outerSpaceFolders.spaceId, input.spaceId),
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolderVersions.rulesDigest, input.digest),
        isNotNull(outerSpaceFolderVersions.rulesText),
      ),
    )
    .get()
    .pipe(
      Effect.mapError(storage("The Space folder's rules could not be read.")),
      Effect.flatMap((row) =>
        row === undefined || row.text === null
          ? Effect.fail(
              spaceRulesFailure(
                "rules_missing",
                `Space ${input.spaceId}'s folder holds no ${SPACE_RULES_PATH} with digest ${input.digest}.`,
              ),
            )
          : Effect.succeed(row.text),
      ),
    )
}

const decodedSpaceRules = new Map<string, SpaceRules>()
const DECODED_SPACE_RULES_HELD = 256

export function storedSpaceRules(
  revision: SpaceRulesRevision,
  text: string | null,
) {
  return Effect.gen(function* () {
    if (revision.digest === null || text === null)
      return yield* Effect.fail(
        spaceRulesFailure(
          "rules_missing",
          `Space ${revision.spaceId}'s folder version ${revision.versionId} holds no ${SPACE_RULES_PATH}.`,
        ),
      )
    const cached = decodedSpaceRules.get(revision.digest)
    if (cached !== undefined) {
      decodedSpaceRules.delete(revision.digest)
      decodedSpaceRules.set(revision.digest, cached)
      return cached
    }
    const rules = yield* decodeSpaceRules(text).pipe(
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "rules_invalid",
          `The stored rules of Space ${revision.spaceId} do not decode.`,
          cause,
        ),
      ),
    )
    decodedSpaceRules.set(revision.digest, rules)
    for (const digest of decodedSpaceRules.keys()) {
      if (decodedSpaceRules.size <= DECODED_SPACE_RULES_HELD) break
      decodedSpaceRules.delete(digest)
    }
    return rules
  })
}

export function readMainBeneath(
  database: SqliteGatewayDatabaseService,
  owner: OwnerPrincipalRef,
  spaceId: string,
) {
  if (owner.kind !== "context_identity") return Effect.succeed(null)
  return personMainMount(database.db, owner.contextIdentityId).pipe(
    Effect.mapError(storage("The person's Main could not be read.")),
    Effect.map((row) =>
      row === undefined || row.spaceId === spaceId ? null : row.spaceId,
    ),
  )
}

function folderRevisionOf(input: {
  readonly spaceId: string
  readonly folderId: string | null
  readonly versionId: string | null
  readonly digest: string | null
  readonly revision: number | null
  readonly text: string | null
  readonly committedAt: string | null
}) {
  return input.folderId === null ||
    input.versionId === null ||
    input.committedAt === null
    ? null
    : {
        revision: {
          spaceId: input.spaceId,
          folderId: input.folderId,
          versionId: input.versionId,
          digest: input.digest,
          revision: input.revision ?? 0,
          committedAt: input.committedAt,
        } satisfies SpaceRulesRevision,
        text: input.text,
      }
}

function readRulesRevisions(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly versionId: string | null
  readonly owner: OwnerPrincipalRef
  readonly mainVersionId: string | null | undefined
}) {
  const ownFolder = alias(outerSpaceFolders, "rules_own_folder")
  const ownHead = alias(outerSpaceFolderHeads, "rules_own_head")
  const ownVersion = alias(outerSpaceFolderVersions, "rules_own_version")
  const mainFolder = alias(outerSpaceFolders, "rules_main_folder")
  const mainHead = alias(outerSpaceFolderHeads, "rules_main_head")
  const mainVersion = alias(outerSpaceFolderVersions, "rules_main_version")
  const mainSpace =
    input.owner.kind === "context_identity"
      ? sql<string | null>`(${input.database.db
          .select({ spaceId: outerSpaceMounts.spaceId })
          .from(outerSpaceMounts)
          .where(
            and(
              eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
              eq(
                outerSpaceMounts.viewerPrincipalId,
                input.owner.contextIdentityId,
              ),
              isNull(outerSpaceMounts.parentMountId),
            ),
          )
          .limit(1)})`
      : sql<string | null>`NULL`
  const mainVersionId = input.mainVersionId
  return input.database.db
    .select({
      folderId: ownFolder.folderId,
      versionId: ownVersion.versionId,
      digest: ownVersion.rulesDigest,
      revision: ownVersion.rulesRevision,
      text: ownVersion.rulesText,
      committedAt: ownVersion.createdAt,
      mainSpaceId: mainSpace,
      mainFolderId: mainFolder.folderId,
      mainVersionId: mainVersion.versionId,
      mainDigest: mainVersion.rulesDigest,
      mainRevision: mainVersion.rulesRevision,
      mainText: mainVersion.rulesText,
      mainCommittedAt: mainVersion.createdAt,
    })
    .from(ownFolder)
    .innerJoin(ownHead, eq(ownHead.folderId, ownFolder.folderId))
    .innerJoin(
      ownVersion,
      input.versionId === null
        ? eq(ownVersion.versionId, ownHead.versionId)
        : and(
            eq(ownVersion.folderId, ownFolder.folderId),
            eq(ownVersion.versionId, input.versionId),
          ),
    )
    .leftJoin(
      mainFolder,
      and(
        mainVersionId === null ? sql`0` : sql`1`,
        eq(mainFolder.spaceId, mainSpace),
        ne(mainFolder.spaceId, input.spaceId),
        eq(mainFolder.role, "space_folder"),
        eq(mainFolder.status, "active"),
      ),
    )
    .leftJoin(mainHead, eq(mainHead.folderId, mainFolder.folderId))
    .leftJoin(
      mainVersion,
      mainVersionId === undefined || mainVersionId === null
        ? eq(mainVersion.versionId, mainHead.versionId)
        : and(
            eq(mainVersion.folderId, mainFolder.folderId),
            eq(mainVersion.versionId, mainVersionId),
          ),
    )
    .where(
      and(
        eq(ownFolder.spaceId, input.spaceId),
        eq(ownFolder.role, "space_folder"),
        eq(ownFolder.status, "active"),
      ),
    )
    .get()
    .pipe(
      Effect.mapError(storage("The Space folder's rules could not be read.")),
    )
}

const keptRulesViews = tableReadFamily<SpaceRulesView>()

export function readSpaceRulesView(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly versionId: string | null
  readonly mainVersionId: string | null | undefined
}) {
  return keptRulesViews(input.database).read(
    JSON.stringify([
      input.spaceId,
      input.versionId,
      input.mainVersionId === undefined ? { head: true } : input.mainVersionId,
    ]),
    "",
    readSpaceRulesViewNow(input),
  )
}

function readSpaceRulesViewNow(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly versionId: string | null
  readonly mainVersionId: string | null | undefined
}) {
  return Effect.gen(function* () {
    const found = yield* readRulesSpace(input.database, input.spaceId)
    const row = yield* readRulesRevisions({ ...input, owner: found.owner })
    const own =
      row === undefined
        ? null
        : folderRevisionOf({ ...row, spaceId: input.spaceId })
    if (own === null)
      return yield* Effect.fail(
        spaceRulesFailure(
          "rules_missing",
          input.versionId === null
            ? `Space ${input.spaceId} has no folder, so it has no rules.`
            : `Space ${input.spaceId}'s folder has no canonical version ${input.versionId}.`,
        ),
      )
    const file = yield* storedSpaceRules(own.revision, own.text)
    const mainId =
      row === undefined ||
      row.mainSpaceId === null ||
      row.mainSpaceId === input.spaceId
        ? null
        : row.mainSpaceId
    const beneath =
      mainId === null || input.mainVersionId === null || row === undefined
        ? null
        : folderRevisionOf({
            spaceId: mainId,
            folderId: row.mainFolderId,
            versionId: row.mainVersionId,
            digest: row.mainDigest,
            revision: row.mainRevision,
            text: row.mainText,
            committedAt: row.mainCommittedAt,
          })
    if (
      beneath === null &&
      mainId !== null &&
      input.mainVersionId !== null &&
      input.mainVersionId !== undefined
    )
      return yield* Effect.fail(
        spaceRulesFailure(
          "rules_missing",
          `Space ${mainId}'s folder has no canonical version ${input.mainVersionId}.`,
        ),
      )
    const mainRules =
      beneath === null || beneath.revision.digest === null
        ? null
        : yield* storedSpaceRules(beneath.revision, beneath.text)
    const main =
      mainRules === null || !isAccountSpaceId(input.spaceId)
        ? mainRules
        : { ...mainRules, places: undefined }
    return {
      spaceId: input.spaceId,
      spaceSlug: found.slug,
      owner: found.owner,
      revision: own.revision,
      file,
      beneath: main === null || beneath === null ? null : beneath.revision,
      rules: main === null ? file : spaceRulesLayeredOver(file, main),
      pin: {
        versionId: own.revision.versionId,
        mainVersionId:
          main === null || beneath === null ? null : beneath.revision.versionId,
      },
    } satisfies SpaceRulesView
  })
}

export function readCurrentSpaceRules(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return readSpaceRulesView({
    database,
    spaceId,
    versionId: null,
    mainVersionId: undefined,
  })
}
