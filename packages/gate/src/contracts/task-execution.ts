import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { Schema, SchemaGetter, Struct } from "effect"

const TaskExecutionNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const TaskExecutionPositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export function taskCwdIssue(cwd: string): string | undefined {
  if (cwd.includes("\0")) return "A Task's cwd never contains a NUL byte."
  if (cwd.startsWith("/") || cwd.startsWith("\\") || /^[A-Za-z]:/u.test(cwd))
    return "A Task's cwd is relative to the Task's copy of the folder, never absolute."
  let depth = 0
  for (const segment of cwd.split(/[/\\]/u)) {
    if (segment === "" || segment === ".") continue
    depth = segment === ".." ? depth - 1 : depth + 1
    if (depth < 0)
      return "A Task's cwd stays inside the Task's copy of the folder."
  }
  return undefined
}

export const TASK_CWD_DESCRIPTION =
  "The directory the Task runs in, relative to the folder it starts in: its start Folder's folder, or the Space folder; that folder's root when omitted. Never absolute and never outside the folder."

export const TaskCwdSchema = TaskExecutionNonEmptyStringSchema.check(
  Schema.makeFilter(taskCwdIssue),
).annotate({
  identifier: "TaskCwd",
  description: TASK_CWD_DESCRIPTION,
})

export function taskStartFolderIssue(name: string): string | undefined {
  return name === "." || name === ".." || /[/\\\0]/u.test(name)
    ? "A Task's start Folder is one folder name in the Task folder, such as aster."
    : undefined
}

export const TASK_START_FOLDER_DESCRIPTION =
  "The Folder the Task starts in, by its folder name in your Task folder, such as aster; it starts in the Space folder when omitted. The Task's cwd is relative to that folder, and the AGENTS.md files on the way to its cwd reach its first message."

export const TaskStartFolderSchema = TaskExecutionNonEmptyStringSchema.check(
  Schema.makeFilter(taskStartFolderIssue),
).annotate({
  identifier: "TaskStartFolder",
  description: TASK_START_FOLDER_DESCRIPTION,
})

export const TaskForkTurnsSchema = Schema.Union([
  Schema.Literal("all"),
  TaskExecutionPositiveIntegerSchema,
]).annotate({
  identifier: "TaskForkTurns",
  description:
    "The creator's conversation turns copied into the new Task's prompt: \"all\", or the last N turns. Omitted, none are copied.",
})
export type TaskForkTurns = Schema.Schema.Type<typeof TaskForkTurnsSchema>

export const TaskForkedTurnSchema = Schema.Struct({
  speaker: Schema.Literals(["person", "task"]),
  text: TaskExecutionNonEmptyStringSchema,
})
export type TaskForkedTurn = Schema.Schema.Type<typeof TaskForkedTurnSchema>

export const TaskForkedTurnsSchema = Schema.Struct({
  fromTaskId: TaskExecutionNonEmptyStringSchema,
  turns: TaskForkTurnsSchema,
  copied: Schema.Array(TaskForkedTurnSchema),
}).annotate({
  identifier: "TaskForkedTurns",
  description:
    "The creating Task's conversation turns copied into this Task's prompt when it was created.",
})
export type TaskForkedTurns = Schema.Schema.Type<typeof TaskForkedTurnsSchema>

const BudgetLimitSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

export const TaskBudgetPeriodSchema = Schema.Literals(["total", "month"])
export type TaskBudgetPeriod = Schema.Schema.Type<typeof TaskBudgetPeriodSchema>

export const TaskUsdBudgetSchema = Schema.Struct({
  usdMicros: BudgetLimitSchema.annotate({
    description: "Dollars in millionths of a dollar.",
  }),
  period: TaskBudgetPeriodSchema.annotate({
    description:
      "total counts every dollar the tree ever spent; month counts the calendar month in the person's time zone and starts again at the next.",
  }),
}).annotate({
  identifier: "TaskUsdBudget",
  description:
    "A dollar limit on model and VM spending by this Task and every Task below it.",
})
export type TaskUsdBudget = Schema.Schema.Type<typeof TaskUsdBudgetSchema>

export const TaskBudgetsSchema = Schema.Struct({
  tokens: Schema.optional(BudgetLimitSchema),
  turns: Schema.optional(BudgetLimitSchema),
  time: Schema.optional(
    BudgetLimitSchema.annotate({
      description: "Seconds of execution across the tree's Attempts.",
    }),
  ),
  usd: Schema.optional(TaskUsdBudgetSchema),
}).annotate({
  identifier: "TaskBudgets",
  description:
    "Optional Task limits. Each covers this Task and every Task below it, to any depth and on any of the person's computers. A child's own limit is a narrower cap inside its creator's, never wider than what the creator's tree has left. When a limit is used up the tree pauses and the person is asked to add budget. Unset limits are uncapped except for the person's configured daily budgets.",
})
export type TaskBudgets = Schema.Schema.Type<typeof TaskBudgetsSchema>

export const TaskBudgetMeterSchema = Schema.Literals([
  "tokens",
  "turns",
  "time",
  "usd",
])
export type TaskBudgetMeter = Schema.Schema.Type<typeof TaskBudgetMeterSchema>

export const TaskBudgetUseSchema = Schema.Struct({
  taskId: Schema.String.annotate({
    description: "The Task whose limit this is.",
  }),
  meter: TaskBudgetMeterSchema,
  period: TaskBudgetPeriodSchema,
  limit: BudgetLimitSchema,
  spent: BudgetLimitSchema.annotate({
    description:
      "What the Task and every Task below it have spent against the limit, in the meter's unit: tokens, turns, seconds or millionths of a dollar.",
  }),
  left: BudgetLimitSchema,
  month: Schema.optional(Schema.String).annotate({
    description: "For a month limit, the month counted, as YYYY-MM.",
  }),
}).annotate({
  identifier: "TaskBudgetUse",
  description: "One limit and what its Task's tree has spent and has left.",
})
export type TaskBudgetUse = Schema.Schema.Type<typeof TaskBudgetUseSchema>

export const TaskInstructionsSchema = Schema.String.check(
  Schema.isPattern(/\S/u),
).annotate({
  identifier: "TaskInstructions",
  description:
    "The role and the job beyond the goal, such as \"You are a security reviewer; look for…\". Given as harness instructions after the shared Space instructions, separately from the Task's goal and conversation messages. A change refreshes the Task's session. They grant nothing, and a child does not inherit them.",
})

export const TaskWakeSchema = Schema.Literals(["each", "all"]).annotate({
  identifier: "TaskWake",
  description:
    'How the Task wakes on the Tasks it waits on: "each" for a new Attempt as each one settles, or "all" (the default) once all have settled or one has failed.',
})
export type TaskWake = Schema.Schema.Type<typeof TaskWakeSchema>

export const TASK_EXECUTOR_KINDS = ["agent", "program", "person"] as const
export const TaskExecutorKindSchema = Schema.Literals(TASK_EXECUTOR_KINDS)
export type TaskExecutorKind = Schema.Schema.Type<typeof TaskExecutorKindSchema>

export const SavedProgramNameSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
).annotate({
  identifier: "SavedProgramName",
  description:
    "The name of a saved Code Mode program. Define exactly one .outer/workflows/<name>.ts or .outer/workflows/<name>.js entry in the Space Folder or plugin.",
})
export type SavedProgramName = Schema.Schema.Type<typeof SavedProgramNameSchema>

export const SAVED_PROGRAMS_DIRECTORY = ".outer/workflows" as const

export function savedProgramPath(name: SavedProgramName) {
  return `${SAVED_PROGRAMS_DIRECTORY}/${name}.js`
}

export const TaskProgramSchema = Schema.Struct({
  kind: Schema.Literal("program"),
  language: Schema.Literals(["shell", "code_mode"]),
  source: Schema.String.check(Schema.isMinLength(1)),
  saved: Schema.optional(SavedProgramNameSchema),
  plugin: Schema.optional(TaskExecutionNonEmptyStringSchema),
})
export type TaskProgram = Schema.Schema.Type<typeof TaskProgramSchema>

export const TaskSavedProgramSchema = Schema.Struct({
  kind: Schema.Literal("program"),
  saved: SavedProgramNameSchema,
  plugin: Schema.optional(TaskExecutionNonEmptyStringSchema),
}).annotate({
  identifier: "TaskSavedProgram",
  description:
    "A saved workflow runs the Code Mode program in .outer/workflows/<saved>.ts or .outer/workflows/<saved>.js. Task creation captures the entry and its relative helpers from the Space Folder head or the selected plugin version. Keep one entry per name.",
})
export type TaskSavedProgram = Schema.Schema.Type<typeof TaskSavedProgramSchema>

export const TaskPersonExecutorSchema = Schema.Struct({
  kind: Schema.Literal("person"),
  person: ContextIdentityOwnerPrincipalRefSchema,
})

export type TaskPersonExecutor = Schema.Schema.Type<
  typeof TaskPersonExecutorSchema
>

export const TaskAgentExecutorSchema = Schema.Struct({
  kind: Schema.Literal("agent"),
})

export const TaskExecutorSchema = Schema.Union([
  TaskAgentExecutorSchema,
  TaskProgramSchema,
  TaskPersonExecutorSchema,
])
export type TaskExecutor = Schema.Schema.Type<typeof TaskExecutorSchema>

export const TASK_EXECUTOR_DECLARATIONS = {
  agent: {
    takesSteers: true,
    runsWithoutModel: false,
  },
  program: {
    takesSteers: false,
    runsWithoutModel: true,
  },
  person: {
    takesSteers: false,
    runsWithoutModel: false,
  },
} as const satisfies Record<
  TaskExecutorKind,
  {
    readonly takesSteers: boolean
    readonly runsWithoutModel: boolean
  }
>

export function taskExecutorDeclares(executor: TaskExecutor | undefined) {
  return TASK_EXECUTOR_DECLARATIONS[executor?.kind ?? "agent"]
}

export const TaskCreateExecutorSchema = Schema.Union([
  TaskAgentExecutorSchema,
  TaskProgramSchema,
  TaskSavedProgramSchema,
])
export type TaskCreateExecutor = Schema.Schema.Type<
  typeof TaskCreateExecutorSchema
>

const RecordedTaskAgentExecutorSchema = Schema.Struct({
  ...TaskAgentExecutorSchema.fields,
  modelHint: Schema.optional(Schema.String),
}).pipe(
  Schema.decodeTo(TaskAgentExecutorSchema, {
    decode: SchemaGetter.transform((recorded) =>
      Struct.omit(recorded, ["modelHint"]),
    ),
    encode: SchemaGetter.transform((executor) => executor),
  }),
)

export const RecordedTaskCreateExecutorSchema = Schema.Union([
  RecordedTaskAgentExecutorSchema,
  TaskProgramSchema,
  TaskSavedProgramSchema,
])

export function isSavedProgram(
  executor: TaskCreateExecutor | TaskExecutor | undefined,
): executor is TaskSavedProgram {
  return executor?.kind === "program" && !("source" in executor)
}

export function programLanguageOf(
  executor: TaskCreateExecutor | TaskExecutor | undefined,
) {
  if (executor?.kind !== "program") return undefined
  return "language" in executor ? executor.language : "code_mode"
}

export const TASK_TOOLS_DESCRIPTION =
  "The tools this Task's agent may use, by name, narrowed from its creator's: a harness's own tools, Outer's tools and program_run for Code Mode. Omitted, the Task keeps its creator's tools."

export const TaskToolsSchema = Schema.Array(
  Schema.Trim.check(Schema.isMinLength(1)),
)
  .check(
    Schema.makeFilter((tools) =>
      new Set(tools).size === tools.length
        ? undefined
        : "A Task names each tool at most once.",
    ),
  )
  .annotate({
    identifier: "TaskTools",
    description: TASK_TOOLS_DESCRIPTION,
  })
export type TaskTools = Schema.Schema.Type<typeof TaskToolsSchema>
