import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { FleetFactScope } from "@outer/gate/contracts/fleet-fact"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import {
  type ContentObjectError,
  ContentObjects,
} from "#outer/content-objects/content-objects"
import { answeredFilesOf } from "#outer/conversation/task-answered-files"
import { handedFilesOf } from "#outer/conversation/task-message-files"
import { TurnAttachedFileSchema } from "#outer/conversation/turn-attachments"
import { outerContentCollections } from "#outer/database/content-mention-schema"
import { outerJournalContent } from "#outer/database/fleet-fact-schema"
import {
  pairedUploadChunks,
  pairedUploads,
} from "#outer/database/paired-upload-schema"
import { exportJournalContent } from "#outer/journal/content"
import { journalScopeIdentityId } from "#outer/journal/entry"
import { contentAddressesStillNamed } from "#outer/retention/named-content"

const UPLOAD_REFERENCE_PREFIX = "app-upload:"
const COLLECTED_PER_ROUND = 200

const decodeAttachedFile = Schema.decodeUnknownOption(TurnAttachedFileSchema)
const decodeObject = Schema.decodeUnknownOption(Schema.JsonObject)

type AttachedFile = Schema.Schema.Type<typeof TurnAttachedFileSchema>

function attachedFilesIn(value: Schema.Schema.Type<typeof Schema.Json>) {
  const files: Array<AttachedFile> = []
  const pending: Array<Schema.Schema.Type<typeof Schema.Json>> = [value]
  while (pending.length > 0) {
    const candidate = pending.pop()
    const file = decodeAttachedFile(candidate)
    const object = decodeObject(candidate)
    if (Option.isSome(file)) files.push(file.value)
    else if (Array.isArray(candidate)) pending.push(...candidate)
    else if (Option.isSome(object)) pending.push(...Object.values(object.value))
  }
  return files
}

export function stageMessageFilesOfErasedTasks(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly places: ReadonlyArray<{
    readonly scope: FleetFactScope
    readonly subject: string
  }>
  readonly tasks: ReadonlyArray<Pick<TaskRecord, "taskId" | "origin">>
}) {
  return Effect.gen(function* () {
    const db = input.database.db
    const digests: Array<string> = []
    for (const place of input.places)
      for (const row of yield* db
        .select({ digest: outerJournalContent.digest })
        .from(outerJournalContent)
        .where(
          and(
            eq(outerJournalContent.scopeKind, place.scope.kind),
            eq(
              outerJournalContent.scopeIdentityId,
              journalScopeIdentityId(place.scope),
            ),
            eq(outerJournalContent.subject, place.subject),
          ),
        )
        .all())
        digests.push(row.digest)
    const attached = (yield* exportJournalContent({
      database: input.database,
      digests,
    })).flatMap((content) => attachedFilesIn(content.value))
    const answered = yield* Effect.forEach(input.tasks, (task) =>
      answeredFilesOf(input.database, task.taskId),
    )
    const addresses = new Set([
      ...attached.map((file) => file.sha256),
      ...input.tasks.flatMap(handedFilesOf).map((file) => file.sha256),
      ...answered.flat().map((file) => file.sha256),
    ])
    const stagedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    for (const address of addresses)
      yield* db
        .insert(outerContentCollections)
        .values({ address, stagedAt })
        .onConflictDoNothing()
        .run()
    const uploadIds = [
      ...new Set(
        attached.flatMap((file) =>
          file.reference?.startsWith(UPLOAD_REFERENCE_PREFIX) === true
            ? [file.reference.slice(UPLOAD_REFERENCE_PREFIX.length)]
            : [],
        ),
      ),
    ]
    if (uploadIds.length === 0) return addresses.size
    yield* db
      .delete(pairedUploadChunks)
      .where(inArray(pairedUploadChunks.uploadId, uploadIds))
      .run()
    yield* db
      .delete(pairedUploads)
      .where(inArray(pairedUploads.uploadId, uploadIds))
      .run()
    return addresses.size
  })
}

function collectRound(
  database: SqliteGatewayDatabaseService,
  collected: { readonly removed: number; readonly kept: number },
): Effect.Effect<
  { readonly removed: number; readonly kept: number },
  | Effect.Error<ReturnType<typeof contentAddressesStillNamed>>
  | ContentObjectError,
  ContentObjects
> {
  return Effect.gen(function* () {
    const staged = (yield* database.db
      .select({ address: outerContentCollections.address })
      .from(outerContentCollections)
      .orderBy(asc(outerContentCollections.stagedAt))
      .limit(COLLECTED_PER_ROUND)
      .all()).map((row) => row.address)
    if (staged.length === 0) return collected
    const named = yield* contentAddressesStillNamed({
      database,
      addresses: staged,
      besidesTaskIds: [],
      byMessages: true,
    })
    const unnamed = staged.filter((address) => !named.has(address))
    const objects = yield* ContentObjects
    yield* Effect.forEach(unnamed, (address) => objects.remove(address), {
      discard: true,
    })
    yield* database.db
      .delete(outerContentCollections)
      .where(inArray(outerContentCollections.address, staged))
      .run()
    return yield* collectRound(database, {
      removed: collected.removed + unnamed.length,
      kept: collected.kept + staged.length - unnamed.length,
    })
  })
}

export function collectErasedMessageFiles(
  database: SqliteGatewayDatabaseService,
) {
  return collectRound(database, { removed: 0, kept: 0 })
}
