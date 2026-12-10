import {
  leadFolderHeadKey,
  LeadFolderHeadValueSchema,
} from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  outerSpaceFolderHeads,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { journalPersistence } from "#outer/journal/entry"
import { readJournalEntry } from "#outer/journal/record-reads"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { outerLeadWriteOutbox, outerRecords } from "#outer/lead/records-schema"
import { announceFolderHead } from "#outer/folders/folder-head-changes"
import {
  FOLDER_HEAD_ADVANCED,
  FOLDER_REGISTERED,
  FolderHeadAdvancedSchema,
  FolderRegisteredSchema,
  type FolderVersionRecord,
} from "#outer/folders/folder-entry"

const decodeHeadAdvanced = Schema.decodeUnknownOption(FolderHeadAdvancedSchema)
const decodeRegistered = Schema.decodeUnknownOption(FolderRegisteredSchema)

export function readFolderHead(
  database: SqliteGatewayDatabaseService,
  folderId: string,
) {
  return database.db
    .select({ versionId: outerSpaceFolderHeads.versionId })
    .from(outerSpaceFolderHeads)
    .where(eq(outerSpaceFolderHeads.folderId, folderId))
    .get()
    .pipe(
      Effect.map((row) => row?.versionId ?? null),
      Effect.mapError(journalPersistence("A Folder head is unreadable.")),
    )
}

export function moveFolderHead(
  database: SqliteGatewayDatabaseService,
  version: FolderVersionRecord,
) {
  const head = {
    folderId: version.ref.folderId,
    versionId: version.ref.versionId,
    generation: version.ref.folderGeneration,
    updatedAt: version.createdAt,
  }
  return database.db
    .insert(outerSpaceFolderHeads)
    .values(head)
    .onConflictDoUpdate({
      target: outerSpaceFolderHeads.folderId,
      set: {
        versionId: head.versionId,
        generation: head.generation,
        updatedAt: head.updatedAt,
      },
    })
    .run()
    .pipe(
      Effect.asVoid,
      Effect.mapError(journalPersistence("A Folder head could not be moved.")),
    )
}

export function readFolderHeadRow(
  database: SqliteGatewayDatabaseService,
  folderId: string,
) {
  return database.db
    .select()
    .from(outerSpaceFolderHeads)
    .where(eq(outerSpaceFolderHeads.folderId, folderId))
    .get()
    .pipe(Effect.mapError(journalPersistence("A Folder head is unreadable.")))
}

export function restoreFolderHead(
  database: SqliteGatewayDatabaseService,
  head: typeof outerSpaceFolderHeads.$inferSelect,
) {
  return database.db
    .update(outerSpaceFolderHeads)
    .set({
      versionId: head.versionId,
      generation: head.generation,
      updatedAt: head.updatedAt,
    })
    .where(eq(outerSpaceFolderHeads.folderId, head.folderId))
    .run()
    .pipe(
      Effect.asVoid,
      Effect.mapError(
        journalPersistence("A Folder head could not be put back."),
      ),
    )
}

const LINEAGE_STEPS_MAX = 100_000

type VersionLine = {
  readonly parent: string | null
  readonly ordinal: number
}

export function descendsFrom(
  database: SqliteGatewayDatabaseService,
  input: { readonly versionId: string; readonly ancestor: string },
) {
  const lineOf = (versionId: string) =>
    database.db
      .select({
        parent: outerSpaceFolderVersions.parentVersionId,
        ordinal: outerSpaceFolderVersions.ordinal,
      })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, versionId))
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("A Folder version's lineage is unreadable."),
        ),
      )
  return Effect.gen(function* () {
    const ancestor = yield* lineOf(input.ancestor)
    if (ancestor === undefined) return false
    let at: string | null = input.versionId
    for (let steps = 0; at !== null && steps < LINEAGE_STEPS_MAX; steps += 1) {
      if (at === input.ancestor) return true
      const line: VersionLine | undefined = yield* lineOf(at)
      if (line === undefined || line.ordinal < ancestor.ordinal) return false
      at = line.parent
    }
    return false
  })
}

const LegacyFolderHeadObjectSchema = Schema.Struct({
  entry: Schema.String.check(Schema.isMinLength(1)),
  kind: Schema.String.check(Schema.isMinLength(1)),
})

const decodeHeadObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFolderHeadValueSchema),
)

const decodeLegacyHeadObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(LegacyFolderHeadObjectSchema),
)

type FolderHeadObjectState =
  | {
      readonly kind: "version"
      readonly versionId: string
      readonly entryId: string
    }
  | {
      readonly kind: "no_baseline"
      readonly entryId: string
    }
  | {
      readonly kind: "entry_missing"
      readonly entryId: string
    }
  | {
      readonly kind: "non_version_entry"
      readonly entryId: string
      readonly entryKind: string
    }
  | {
      readonly kind: "invalid"
    }

export const folderHeadWriterComputer = (
  database: SqliteGatewayDatabaseService,
  input: { readonly owner: string; readonly folderId: string },
) =>
  Effect.gen(function* () {
    const object = yield* database.db
      .select({ valueJson: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, input.owner),
          eq(outerLeadObjects.key, leadFolderHeadKey(input.folderId)),
        ),
      )
      .get()
    if (object === undefined) return null
    const parsed = decodeHeadObject(object.valueJson)
    if (Option.isNone(parsed)) return null
    const record = yield* database.db
      .select({ computer: outerRecords.authorComputerId })
      .from(outerRecords)
      .where(eq(outerRecords.recordId, parsed.value.entry))
      .get()
    return record?.computer ?? null
  }).pipe(Effect.orElseSucceed(() => null))

export const followFolderHeadObject = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly owner: string
    readonly folderId: string
    readonly forwardOnly?: boolean
    readonly neverBack?: boolean
  },
) =>
  Effect.gen(function* () {
    const key = leadFolderHeadKey(input.folderId)
    const object = yield* database.db
      .select({ valueJson: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, input.owner),
          eq(outerLeadObjects.key, key),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("A Folder's head object is unreadable."),
        ),
      )
    if (object === undefined) return false
    const queued = yield* database.db
      .select({ writeId: outerLeadWriteOutbox.writeId })
      .from(outerLeadWriteOutbox)
      .where(
        and(
          eq(outerLeadWriteOutbox.owner, input.owner),
          eq(outerLeadWriteOutbox.objectKey, key),
        ),
      )
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "This computer's queued head writes are unreadable.",
          ),
        ),
      )
    if (queued !== undefined) return false
    const named = decodeHeadObject(object.valueJson)
    if (Option.isNone(named)) return false
    const entry = yield* readJournalEntry({
      database,
      entryId: named.value.entry,
    }).pipe(Effect.orElseSucceed(() => null))
    if (entry === null || entry.kind !== FOLDER_HEAD_ADVANCED) return false
    const decodedValue = decodeHeadAdvanced(entry.value)
    if (Option.isNone(decodedValue)) return false
    const value = decodedValue.value
    if (value.version.ref.folderId !== input.folderId) return false
    const recorded = yield* database.db
      .select({ versionId: outerSpaceFolderVersions.versionId })
      .from(outerSpaceFolderVersions)
      .where(
        eq(outerSpaceFolderVersions.versionId, value.version.ref.versionId),
      )
      .get()
      .pipe(
        Effect.mapError(journalPersistence("A Folder version is unreadable.")),
      )
    if (recorded === undefined) return false
    const before = yield* readFolderHead(database, input.folderId)
    if (before === value.version.ref.versionId) return false
    if (
      input.forwardOnly === true &&
      before !== null &&
      !(yield* descendsFrom(database, {
        versionId: value.version.ref.versionId,
        ancestor: before,
      }))
    )
      return false
    if (
      input.neverBack === true &&
      before !== null &&
      (yield* descendsFrom(database, {
        versionId: before,
        ancestor: value.version.ref.versionId,
      }))
    )
      return false
    yield* moveFolderHead(database, value.version)
    if (entry.scope.kind === "space")
      yield* announceFolderHead(database, {
        folderId: input.folderId,
        spaceId: entry.scope.space.spaceId,
        versionId: value.version.ref.versionId,
        parentVersionId: before,
        admittedByComputerId: entry.writtenBy.computer.computerId,
      })
    return true
  })

export const headObjectHere = (
  database: SqliteGatewayDatabaseService,
  input: { readonly owner: string; readonly folderId: string },
) =>
  Effect.gen(function* () {
    const key = leadFolderHeadKey(input.folderId)
    const object = yield* database.db
      .select({
        version: outerLeadObjects.version,
        valueJson: outerLeadObjects.valueJson,
      })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, input.owner),
          eq(outerLeadObjects.key, key),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("A Folder's head object is unreadable."),
        ),
      )
    if (object === undefined) return Option.none()
    const queued = yield* database.db
      .select({ writeId: outerLeadWriteOutbox.writeId })
      .from(outerLeadWriteOutbox)
      .where(
        and(
          eq(outerLeadWriteOutbox.owner, input.owner),
          eq(outerLeadWriteOutbox.objectKey, key),
        ),
      )
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "This computer's queued head writes are unreadable.",
          ),
        ),
      )
    const named = decodeHeadObject(object.valueJson)
    let state: FolderHeadObjectState
    if (Option.isNone(named)) {
      const legacy = decodeLegacyHeadObject(object.valueJson)
      state = Option.isSome(legacy)
        ? {
            kind: "non_version_entry",
            entryId: legacy.value.entry,
            entryKind: legacy.value.kind,
          }
        : { kind: "invalid" }
    } else {
      const entryId = named.value.entry
      const entry = yield* readJournalEntry({
        database,
        entryId,
      }).pipe(Effect.orElseSucceed(() => null))
      if (entry === null) {
        state = { kind: "entry_missing", entryId }
      } else if (entry.kind === FOLDER_HEAD_ADVANCED) {
        const decoded = decodeHeadAdvanced(entry.value)
        state = Option.isSome(decoded)
          ? {
              kind: "version",
              versionId: decoded.value.version.ref.versionId,
              entryId,
            }
          : { kind: "invalid" }
      } else if (entry.kind === FOLDER_REGISTERED) {
        const decoded = decodeRegistered(entry.value)
        state = Option.isNone(decoded)
          ? { kind: "invalid" }
          : decoded.value.baseline !== null
            ? {
                kind: "version",
                versionId: decoded.value.baseline.ref.versionId,
                entryId,
              }
            : { kind: "no_baseline", entryId }
      } else {
        state = {
          kind: "non_version_entry",
          entryId,
          entryKind: entry.kind,
        }
      }
    }
    return Option.some({
      version: object.version,
      state,
      queuedHere: queued !== undefined,
    })
  })
