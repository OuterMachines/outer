import { TaskRewindBoundarySchema } from "@outer/gate/contracts/task-tree"
import { Effect, Schema } from "effect"
import { journalRefusal, type JournalEntry } from "#outer/journal/entry"
import { mergeableSettingOutranks } from "#outer/journal/mergeable-setting"

export const TASK_REWIND_SET = "task.rewind.set"
export const TASK_REWIND_SET_VERSION = 1

const Text = Schema.String.check(Schema.isMinLength(1))

export const TaskRewoundSchema = Schema.Struct({
  rootId: Text,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  childTaskId: Schema.NullOr(Text),
  boundary: TaskRewindBoundarySchema,
})
export type TaskRewound = Schema.Schema.Type<typeof TaskRewoundSchema>

const decodeRewound = Schema.decodeUnknownEffect(TaskRewoundSchema, {
  onExcessProperty: "error",
})

export function taskRewoundOf(entry: JournalEntry) {
  return entry.kind === TASK_REWIND_SET &&
    entry.version === TASK_REWIND_SET_VERSION
    ? decodeRewound(entry.value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A root Task rewind value is not an exact current contract.",
            cause,
          ),
        ),
        Effect.map((value) => [value]),
      )
    : Effect.succeed([])
}

export function rewindOutranks(
  left: { readonly value: TaskRewound; readonly entry: JournalEntry },
  right: { readonly value: TaskRewound; readonly entry: JournalEntry },
) {
  return mergeableSettingOutranks(
    { revision: left.value.revision, entryId: left.entry.entryId },
    { revision: right.value.revision, entryId: right.entry.entryId },
  )
}

export function keptRewinds<
  Item extends {
    readonly entry: JournalEntry
    readonly value: TaskRewound
  },
>(items: ReadonlyArray<Item>): ReadonlyArray<Item> {
  const kept = new Map<string, Item>()
  for (const item of items) {
    const current = kept.get(item.value.boundary.parentTaskId)
    if (current === undefined || rewindOutranks(item, current))
      kept.set(item.value.boundary.parentTaskId, item)
  }
  const winners = new Set(kept.values())
  return items.filter((item) => winners.has(item))
}
