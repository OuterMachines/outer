import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { inArray } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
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
import { eraseTaskSubtree } from "#outer/roots/task-graph-erase"
import { readRootSpaceId, subtreeTaskIds } from "#outer/roots/root-space"

export const TASK_SUBTREE_PURGED = "task.subtree.purged"

const Text = Schema.String.check(Schema.isMinLength(1))

export const TaskSubtreePurgedSchema = Schema.Struct({
  rootId: Text,
  taskId: Text,
  taskIds: Schema.Array(Text),
})

export const taskSubtreePurgedKind = defineJournalKind({
  kind: TASK_SUBTREE_PURGED,
  version: 1,
  group: "conversation",
  scope: "space",
  disclosure: "private",
  consumer:
    "Every computer holding the root Task's Space rebuilds what it built from the deleted Task and the Tasks under it without them: their rows, request views, attempt views and Folder records are removed, their content objects collected, every dependency on them released and each recorded as erased, while the root Task, its other Tasks and its graph revisions stay; and the person who asks who deleted the Task and when.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space removes the deleted Task and the Tasks under it and releases what waited on them, so they stay deleted there while the computer they were deleted on is asleep.",
  },
  schema: TaskSubtreePurgedSchema,
  subject: (value) => Effect.succeed(value.rootId),
  validate: ({ entry, value }) =>
    entry.content.length === 0 &&
    entry.changes.length === 0 &&
    value.taskId !== value.rootId &&
    value.taskIds.includes(value.taskId) &&
    !value.taskIds.includes(value.rootId) &&
    new Set(value.taskIds).size === value.taskIds.length
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "A subtree purge names its Task, never the root, and each Task under it once, and carries no content.",
          ),
        ),
  summary: ({ value }) =>
    `Deleted a Task and purged the content of ${value.taskIds.length === 1 ? "it" : `it and the ${value.taskIds.length - 1} Tasks under it`}.`,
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
            "A subtree purge cites the head of each Task it purges, written by the purging computer.",
          ),
        )
      yield* eraseTaskSubtree({
        database,
        rootId: value.rootId,
        taskId: value.taskId,
      }).pipe(
        Effect.mapError(
          journalPersistence("The purged subtree could not be erased."),
        ),
      )
      yield* database.db
        .delete(outerRequestTaskProjection)
        .where(inArray(outerRequestTaskProjection.taskId, [...value.taskIds]))
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The purged Tasks' request views could not be removed.",
            ),
          ),
        )
      return yield* Effect.void
    }),
  resetFold: () => Effect.void,
})

export function commitTaskSubtreePurge(input: {
  readonly rootId: string
  readonly taskId: string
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
      kind: taskSubtreePurgedKind.kind,
      subject: input.rootId,
      idempotencyKey: `${TASK_SUBTREE_PURGED}:${input.rootId}:${input.taskId}`,
      input: { rootId: input.rootId, taskId: input.taskId },
      author: input.author,
      decide: Effect.gen(function* () {
        const subtree = [
          ...(yield* subtreeTaskIds({
            database,
            rootId: input.rootId,
            taskId: input.taskId,
          }).pipe(
            Effect.mapError(
              journalPersistence(
                "The deleted Task's subtree could not be read.",
              ),
            ),
          )),
        ].toSorted((left, right) => left.localeCompare(right))
        const heads = (yield* Effect.forEach(subtree, (taskId) =>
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
        if (heads.length !== subtree.length)
          return yield* Effect.fail(
            journalRefusal(
              "domain_refused",
              "Every Task in the deleted subtree must be held by this computer.",
            ),
          )
        return [
          {
            kind: taskSubtreePurgedKind,
            value: yield* taskSubtreePurgedKind.encode({
              rootId: input.rootId,
              taskId: input.taskId,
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
