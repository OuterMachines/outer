import { Schema } from "effect"

export const IDLE_COMPACTION_MODES = [
  "on_return",
  "before_expiry",
  "never",
] as const

export const IdleCompactionModeSchema = Schema.Literals(
  IDLE_COMPACTION_MODES,
).annotate({
  identifier: "IdleCompactionMode",
  description:
    'When Outer has a Task\'s own harness compact a long conversation, one whose last request to its model carried more than 200,000 input tokens, or 60% of its model\'s context window when that is less. "on_return": when the Task\'s next turn arrives after the prompt cache of that request has run out, the conversation is compacted first and the turn then runs; it is never compacted while it only sits idle. "before_expiry": the conversation is compacted in the background shortly before that cache runs out, so the next turn never waits for it; a compaction that could not run then runs right after the next turn\'s answer. "never": Outer does not compact it between turns; the harness still compacts it when its context fills.',
})
export type IdleCompactionMode = Schema.Schema.Type<
  typeof IdleCompactionModeSchema
>

export const TaskIdleCompactionSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  mode: IdleCompactionModeSchema,
  setBy: Schema.Literals(["task", "space", "default"]).annotate({
    description:
      'Where the mode comes from. "task": set on this Task. "space": this Task is its Space\'s standing conversation, whose mode is the Space\'s idle compaction setting, idleCompaction.enabled in .outer/space.json: on (the default) is "before_expiry", off is "never". "default": nothing set, so "on_return".',
  }),
}).annotate({
  identifier: "TaskIdleCompaction",
  description:
    "When Outer compacts a Task's long conversation between turns, and where that comes from.",
})
export type TaskIdleCompaction = Schema.Schema.Type<
  typeof TaskIdleCompactionSchema
>

export const TaskIdleCompactionRequestSchema = Schema.Struct({
  mode: IdleCompactionModeSchema,
}).annotate({
  identifier: "TaskIdleCompactionRequest",
  description:
    "A person's choice of when Outer compacts one Task's long conversation between turns. A Space's standing conversation takes its Space's idle compaction setting instead and refuses this with set_by_space.",
})
