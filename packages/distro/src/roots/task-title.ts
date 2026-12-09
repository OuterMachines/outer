import type { JournalAuthorInput } from "#outer/journal/journal-service"
import type {
  FleetFactJsonValue,
  FleetFactRef,
  FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect } from "effect"
import {
  journalRefusal,
  requireJournalCause,
  journalSpaceScope,
  type JournalEntry,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { replacesPreviousRevision } from "#outer/journal/mergeable-setting"
import { JournalReader, type JournalHistoryReader } from "#outer/journal/read"
import { defineJournalKind } from "#outer/journal/registry"
import {
  decodeTitleSet,
  keepTaskRowTitle,
  keptTitle,
  opensTask,
  readTaskOpening,
  readTaskTitleEntries,
  TASK_TITLE_SET,
  TASK_TITLE_SET_VERSION,
  TaskTitleSetSchema,
  titleText,
} from "#outer/roots/task-title-fold"

const refuse = (message: string) =>
  Effect.fail(journalRefusal("domain_refused", message))

export class TaskTitleRefusal extends Data.TaggedError("TaskTitleRefusal")<{
  readonly code: "not_found" | "stale_head"
  readonly message: string
}> {}

export const taskTitleSetKind = defineJournalKind({
  kind: TASK_TITLE_SET,
  version: TASK_TITLE_SET_VERSION,
  group: "task_settings",
  scope: "space",
  disclosure: "private",
  consumer:
    "A Task's title and title revision shown everywhere the Task is listed or opened, and its row's title (any computer holding the Task's Space may retitle it, and every read keeps the highest revision over the first title its admission carries), the rename command's expected-revision check, and the person who asks who retitled the Task and when.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space lists and opens the Task under its newest title, and checks the next rename against it, while the computer that retitled it is asleep.",
  },
  schema: TaskTitleSetSchema,
  subject: (value) => Effect.succeed(value.taskId),
  validate: ({ entry }) => {
    const change = entry.changes[0]
    return entry.content.length === 1 &&
      entry.changes.length === 1 &&
      change !== undefined &&
      change.ref === "title" &&
      change.from !== null &&
      entry.causes.some((cause) => cause.factId === change.from) &&
      change.to === entry.content[0]
      ? Effect.void
      : refuse(
          "A retitle carries the new title as its one content object and names the title entry it replaces.",
        )
  },
  summary: ({ entry, content }) => {
    const digest = entry.content[0]
    const text = digest === undefined ? undefined : content.get(digest)
    return typeof text === "string"
      ? `Retitled the Task to "${text}".`
      : text === null
        ? "Cleared the Task's title."
        : "Retitled the Task to (content purged)."
  },
  fold: ({ entry, value, causes, database }) =>
    Effect.gen(function* () {
      const replaced = yield* requireJournalCause(
        entry,
        causes,
        entry.changes[0]?.from,
      )
      const opening = yield* readTaskOpening({
        database,
        taskId: value.taskId,
      })
      const replacedRevision =
        canonicalJson(replaced.scope) !== canonicalJson(entry.scope) ||
        (opening !== null &&
          !entry.causes.some((cause) => cause.factId === opening.entry.entryId))
          ? null
          : opensTask(replaced, value.taskId)
            ? opening === null || replaced.entryId === opening.entry.entryId
              ? 1
              : null
            : replaced.kind === TASK_TITLE_SET &&
                replaced.subject === entry.subject
              ? (yield* decodeTitleSet(replaced.value)).revision
              : null
      if (!replacesPreviousRevision(replacedRevision, value.revision))
        return yield* refuse(
          "A retitle replaces the Task's title entry one revision lower: its Task's admission or an earlier retitle, in the same Task and Space.",
        )
      if (opening === null) return yield* Effect.void
      return yield* keepTaskRowTitle({
        database,
        opening: opening.entry,
        entry,
        entries: [
          ...(yield* readTaskTitleEntries({
            database,
            opening: opening.entry,
          })).filter((held) => held.entryId !== entry.entryId),
          entry,
        ],
      })
    }),
  resetFold: () => Effect.void,
})

export function taskTitleHead(input: { readonly taskId: string }) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const opening = yield* readTaskOpening({
      database,
      taskId: input.taskId,
    })
    if (opening === null)
      return yield* new TaskTitleRefusal({
        code: "not_found",
        message: `Task ${input.taskId} has no admission on this computer.`,
      })
    const title = yield* keptTitle(
      opening.entry,
      yield* readTaskTitleEntries({ database, opening: opening.entry }),
    )
    return {
      opening: opening.entry,
      spaceId: opening.spaceId,
      title: title.entry,
      titleRevision: title.revision,
    }
  })
}

export function taskTitleCauses(head: {
  readonly opening: JournalEntry
  readonly title: JournalEntry
}): ReadonlyArray<FleetFactRef> {
  return [...new Set([head.opening.entryId, head.title.entryId])].map(
    (entryId) => ({ factId: entryId, payloadDigest: entryId }),
  )
}

export function retitleTask<E, R>(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly owner: FleetOwnerRef
  readonly author: JournalAuthorInput
  readonly title: string | null
  readonly expectedTitleRevision: number
  readonly idempotencyKey: string
  readonly input: FleetFactJsonValue
  readonly precondition: Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    return yield* journal.commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: taskTitleSetKind.kind,
      subject: input.taskId,
      idempotencyKey: input.idempotencyKey,
      input: input.input,
      author: input.author,
      decide: Effect.gen(function* () {
        yield* input.precondition
        const head = yield* taskTitleHead(input)
        if (head.spaceId !== input.spaceId)
          return yield* new TaskTitleRefusal({
            code: "not_found",
            message: "The Task was admitted in another Space.",
          })
        if (head.titleRevision !== input.expectedTitleRevision)
          return yield* new TaskTitleRefusal({
            code: "stale_head",
            message: "The Task's title changed before this command.",
          })
        const title = yield* journal.content(input.title)
        return [
          {
            kind: taskTitleSetKind,
            value: yield* taskTitleSetKind.encode({
              taskId: input.taskId,
              revision: head.titleRevision + 1,
            }),
            changes: [
              { ref: "title", from: head.title.entryId, to: title.digest },
            ],
            causes: taskTitleCauses(head),
            content: [title],
          },
        ]
      }),
    })
  })
}

export function taskSnapshotAsOf(input: {
  readonly snapshot: TaskSnapshot
  readonly entries: ReadonlyArray<JournalEntry>
  readonly reader: JournalHistoryReader
}) {
  return Effect.gen(function* () {
    const { root, subject } = input.snapshot
    const through = input.entries.at(-1)
    if (root.kind !== "ordinary" || through === undefined) return input.snapshot
    const reader = yield* JournalReader
    const scope = journalSpaceScope(root.spaceRef.spaceId)
    const read = (group: "task_settings" | "conversation", taskId: string) =>
      reader
        .history({ reader: input.reader, scope, group, subject: taskId })
        .pipe(
          Effect.map((items) =>
            items.flatMap((item) => (item.status === "read" ? [item] : [])),
          ),
        )
    const titled =
      through.kind === TASK_TITLE_SET ? through.subject : root.rootId
    if (titled !== root.rootId && titled !== subject.taskId)
      return input.snapshot
    const history = [
      ...(yield* read("task_settings", titled)),
      ...(yield* read("conversation", titled)),
    ]
    const byId = new Map(
      history.map((item) => [item.entry.entryId, item.entry]),
    )
    let opening: JournalEntry | undefined
    for (const item of history)
      if (opensTask(item.entry, titled)) opening = item.entry
    if (!byId.has(through.entryId) || opening === undefined)
      return yield* new TaskTitleRefusal({
        code: "not_found",
        message: `The command's entry is not in Task ${titled}'s history.`,
      })
    const past = new Set<string>()
    const pending = [through.entryId]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const entry = byId.get(next)
      if (entry === undefined || past.has(entry.entryId)) continue
      past.add(entry.entryId)
      for (const cause of entry.causes) pending.push(cause.factId)
    }
    const kept = yield* keptTitle(
      opening,
      [...byId.values()].filter((entry) => past.has(entry.entryId)),
    )
    const title = yield* titleText(
      new Map(history.flatMap((item) => [...item.content.entries()])),
      kept.entry,
    ).pipe(
      Effect.catchIf(
        (cause) => cause.code === "content_missing",
        () =>
          Effect.fail(
            new TaskTitleRefusal({
              code: "not_found",
              message: `Task ${titled}'s title was purged.`,
            }),
          ),
      ),
    )
    const retitled = { title, titleRevision: kept.revision }
    return {
      ...input.snapshot,
      root: titled === root.rootId ? { ...root, ...retitled } : root,
      subject:
        titled === subject.taskId ? { ...subject, ...retitled } : subject,
      tasks: input.snapshot.tasks.map((task) =>
        task.taskId !== titled
          ? task
          : title === null
            ? (({ title: _cleared, ...rest }) => rest)(task)
            : { ...task, title },
      ),
    } satisfies TaskSnapshot
  })
}
