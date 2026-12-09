import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  rememberTaskRowProjection,
  taskCheckpointRowColumns,
} from "#outer/lead/task-checkpoint-projection"
import { cachedTaskSpaceId } from "#outer/task/persistence/task-space"
import { taskRowsChanged } from "#outer/task/persistence/task-row-generations"
import { readJournalContent, type JournalContent } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  journalSpaceScope,
  type JournalEntry,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import { mergeableSettingOutranks } from "#outer/journal/mergeable-setting"
import {
  readAuthorEntries,
  readJournalEntries,
} from "#outer/journal/record-reads"
import {
  opensItsRoot,
  TASK_ADMITTED,
  TASK_KIND_VERSION,
} from "#outer/task/persistence/task-admission-author"
import { admittedGoalOf } from "#outer/task/persistence/task-goals"

export const TASK_TITLE_SET = "task.title.set"
export const TASK_TITLE_SET_VERSION = 2

export const TaskTitleSetSchema = Schema.Struct({
  taskId: Schema.String.check(Schema.isMinLength(1)),
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
})

export const decodeTitleSet = (value: FleetFactJsonValue) =>
  Schema.decodeUnknownEffect(TaskTitleSetSchema)(value, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        "A retitle's value is not an exact current contract.",
        cause,
      ),
    ),
  )
const titleSetVersions = journalReadableRecordSchemaVersions(
  TASK_TITLE_SET,
  TASK_TITLE_SET_VERSION,
)

export function opensTask(entry: JournalEntry, taskId: string) {
  return (
    entry.kind === TASK_ADMITTED &&
    entry.group === "conversation" &&
    entry.subject === taskId &&
    (opensItsRoot(entry) ||
      (typeof entry.value === "object" &&
        entry.value !== null &&
        "rootId" in entry.value &&
        entry.value.rootId !== taskId))
  )
}

function titleDigest(entry: JournalEntry) {
  return entry.kind === TASK_TITLE_SET
    ? entry.content[0]
    : opensItsRoot(entry)
      ? entry.content[2]
      : entry.content[0]
}

const missingTitle = (entry: JournalEntry) =>
  journalRefusal(
    "content_missing",
    `Task title entry ${entry.entryId} arrived without the title it carries.`,
  )

export function titleText(
  content: JournalContent,
  entry: JournalEntry,
): Effect.Effect<string | null, ReturnType<typeof journalRefusal>> {
  const digest = titleDigest(entry)
  const value = digest === undefined ? undefined : content.get(digest)
  if (entry.kind === TASK_TITLE_SET || opensItsRoot(entry))
    return value === null || (typeof value === "string" && value.length > 0)
      ? Effect.succeed(value)
      : Effect.fail(missingTitle(entry))
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return Effect.fail(missingTitle(entry))
  const title = "title" in value ? value.title : undefined
  return Effect.succeed(
    typeof title === "string" && title.length > 0 ? title : null,
  )
}

type KeptTitle = {
  readonly entry: JournalEntry
  readonly revision: number
}

export function keptTitle(
  opening: JournalEntry,
  entries: ReadonlyArray<JournalEntry>,
) {
  return Effect.gen(function* () {
    let kept: KeptTitle = { entry: opening, revision: 1 }
    for (const entry of entries) {
      if (
        entry.stream !== null ||
        entry.kind !== TASK_TITLE_SET ||
        entry.subject !== opening.subject ||
        canonicalJson(entry.scope) !== canonicalJson(opening.scope) ||
        !entry.causes.some((cause) => cause.factId === opening.entryId)
      )
        continue
      const candidate = {
        entry,
        revision: (yield* decodeTitleSet(entry.value)).revision,
      }
      if (
        mergeableSettingOutranks(
          { revision: candidate.revision, entryId: entry.entryId },
          { revision: kept.revision, entryId: kept.entry.entryId },
        )
      )
        kept = candidate
    }
    return kept
  })
}

export function readTaskOpening(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const spaceId = yield* cachedTaskSpaceId(input.database, input.taskId).pipe(
      Effect.mapError(journalPersistence("The Task row is unreadable.")),
    )
    if (spaceId === undefined) return null
    const scope = journalSpaceScope(spaceId)
    const admissions = yield* readJournalEntries({
      database: input.database,
      scope,
      groups: ["conversation"],
      subject: input.taskId,
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        TASK_ADMITTED,
        TASK_KIND_VERSION,
      ),
    })
    for (const entry of admissions)
      if (opensTask(entry, input.taskId)) return { entry, spaceId }
    return null
  })
}

export function readTaskTitleEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly opening: JournalEntry
}) {
  return readAuthorEntries({
    database: input.database,
    scope: input.opening.scope,
    group: "task_settings",
    recordSchemaVersions: titleSetVersions,
    subject: input.opening.subject,
  })
}

export function readTaskTitle(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const opening = yield* readTaskOpening(input)
    if (opening === null) return null
    const kept = yield* keptTitle(
      opening.entry,
      yield* readTaskTitleEntries({
        database: input.database,
        opening: opening.entry,
      }),
    )
    const keptDigest = titleDigest(kept.entry)
    const content = yield* readJournalContent({
      database: input.database,
      digests: keptDigest === undefined ? [] : [keptDigest],
    })
    const title = yield* titleText(content, kept.entry).pipe(
      Effect.catchIf(
        (cause) => cause.code === "content_missing",
        () => Effect.succeed(null),
      ),
    )
    return {
      entry: opening.entry,
      spaceId: opening.spaceId,
      title,
      titleRevision: kept.revision,
    }
  })
}

export function readRootOpening(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    const opened = yield* readTaskTitle({
      database: input.database,
      taskId: input.rootId,
    })
    if (opened === null || !opensItsRoot(opened.entry)) return null
    const goalDigest = opened.entry.content[1]
    const content = yield* readJournalContent({
      database: input.database,
      digests: goalDigest === undefined ? [] : [goalDigest],
    })
    const goal = goalDigest === undefined ? undefined : content.get(goalDigest)
    if (goal === undefined) return null
    const admitted = yield* admittedGoalOf(goal)
    return { ...opened, provenance: admitted.provenance }
  })
}

export function keepTaskRowTitle(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly opening: JournalEntry
  readonly entries: ReadonlyArray<JournalEntry>
  readonly entry?: JournalEntry
}) {
  return Effect.gen(function* () {
    const kept = yield* keptTitle(input.opening, input.entries)
    const digest = titleDigest(kept.entry)
    const content = yield* readJournalContent({
      database: input.database,
      digests: digest === undefined ? [] : [digest],
    })
    const title = yield* titleText(content, kept.entry).pipe(Effect.option)
    if (Option.isNone(title)) return
    const before =
      input.entry === undefined
        ? undefined
        : yield* input.database.db
            .select(taskCheckpointRowColumns)
            .from(taskRows)
            .where(eq(taskRows.taskId, input.opening.subject))
            .get()
            .pipe(
              Effect.mapError(
                journalPersistence("The Task's row could not be read."),
              ),
            )
    yield* input.database.db
      .update(taskRows)
      .set({ title: title.value })
      .where(eq(taskRows.taskId, input.opening.subject))
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence("The Task's kept title could not be recorded."),
        ),
      )
    if (input.entry !== undefined && before !== undefined)
      yield* rememberTaskRowProjection(
        input.database,
        input.entry.entryId,
        before,
        { ...before, title: title.value },
        false,
      ).pipe(
        Effect.mapError(
          journalPersistence(
            "The Task's title checkpoint state could not be recorded.",
          ),
        ),
      )
    yield* taskRowsChanged(input.database, [input.opening.subject])
  })
}
