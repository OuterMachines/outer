import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  journalPersistence,
  journalRefusal,
  journalSpaceScope,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readSeatedHead } from "#outer/journal/seated-stream"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { eraseTaskGraph } from "#outer/roots/task-graph-erase"
import { readRootSpaceId } from "#outer/roots/root-space"
import { TASK_PURGED, TASK_PURGED_VERSION } from "#outer/roots/task-purged"

const RootText = Schema.String.check(Schema.isMinLength(1))

export const TaskPurgedSchema = Schema.Struct({
  rootId: RootText,
  taskIds: Schema.Array(RootText),
})

export const taskPurgedKind = defineJournalKind({
  kind: TASK_PURGED,
  version: TASK_PURGED_VERSION,
  group: "conversation",
  scope: "space",
  disclosure: "private",
  consumer:
    "Every computer holding the deleted root Task's Space rebuilds what it built from the root Task's content without it: the root Task, its Tasks and the request views of its questions and answers are removed and its copies of the root Task's and its Tasks' content objects collected; and the person who asks who deleted the root Task and when.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space removes the deleted root Task and its content, so it stays deleted there while the computer it was deleted on is asleep.",
  },
  schema: TaskPurgedSchema,
  subject: (value) => Effect.succeed(value.rootId),
  validate: ({ entry, value }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    new Set(value.taskIds).size === value.taskIds.length
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "A root Task's purge names each of its Tasks once and carries no content.",
          ),
        ),
  summary: ({ value }) =>
    `Deleted the root Task and purged the content of its ${value.taskIds.length === 1 ? "Task" : `${value.taskIds.length} Tasks`}.`,
  fold: ({ entry, value, causes, database }) =>
    Effect.gen(function* () {
      const heldHere = (taskId: string) =>
        causes.some(
          (cause) =>
            cause.subject === taskId &&
            cause.seat !== null &&
            canonicalJson(cause.scope) === canonicalJson(entry.scope) &&
            cause.admittedBy.computer.computerId ===
              entry.admittedBy.computer.computerId,
        )
      if (!value.taskIds.every(heldHere))
        return yield* Effect.fail(
          journalRefusal(
            "domain_refused",
            "A root Task's purge cites the head of each Task it purges, written by the purging computer.",
          ),
        )
      yield* eraseTaskGraph({
        database,
        rootId: value.rootId,
        scope: entry.scope,
        subjects: value.taskIds,
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "The purged root Task's graph could not be erased.",
          ),
        ),
      )
      yield* database.db
        .delete(outerRequestTaskProjection)
        .where(eq(outerRequestTaskProjection.rootId, value.rootId))
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The purged root Task's request views could not be removed.",
            ),
          ),
        )
      return yield* Effect.void
    }),
  resetFold: () => Effect.void,
})

export function commitTaskPurge(input: {
  readonly rootId: string
  readonly author: JournalAuthorInput
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const taskTree = yield* readRootSpaceId(input.rootId)
    if (taskTree === undefined) return
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(
      taskTree.spaceId,
    )
    const local = yield* (yield* LocalComputerIdentity).current()
    yield* (yield* Journal).commit({
      owner,
      spaceId: taskTree.spaceId,
      kind: taskPurgedKind.kind,
      subject: input.rootId,
      idempotencyKey: `${TASK_PURGED}:${input.rootId}`,
      input: { rootId: input.rootId },
      author: input.author,
      decide: Effect.gen(function* () {
        const tasks = yield* database.db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(eq(taskRows.rootId, input.rootId))
          .orderBy(taskRows.taskId)
          .all()
          .pipe(
            Effect.mapError(
              journalPersistence("The root Task's Tasks could not be read."),
            ),
          )
        const heads = (yield* Effect.forEach(tasks, ({ taskId }) =>
          readSeatedHead({
            database,
            scope: journalSpaceScope(taskTree.spaceId),
            groups: ["conversation"],
            subject: taskId,
            readable: (group) => group === "conversation",
          }),
        )).flatMap(({ head }) =>
          head.kind === "head" &&
          head.entry.admittedBy.computer.computerId === local.computerId
            ? [head.entry]
            : [],
        )
        return [
          {
            kind: taskPurgedKind,
            value: yield* taskPurgedKind.encode({
              rootId: input.rootId,
              taskIds: heads.map((head) => head.subject),
            }),
            changes: [],
            causes: heads.map((head) => ({
              factId: head.entryId,
              payloadDigest: head.entryId,
            })),
            content: [],
          },
        ]
      }),
    })
  })
}
