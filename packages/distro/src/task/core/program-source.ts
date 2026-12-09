import {
  GoalContentSchema,
  TaskGoalRefSchema,
} from "@outer/gate/contracts/root-goal"
import { TaskDependencyInputSchema } from "@outer/gate/contracts/task"
import { TaskTriggerEventSchema } from "@outer/gate/contracts/task-trigger"
import { Option, Schema } from "effect"

const ProgramStartInputSchema = Schema.Struct({
  materializedToolProgram: Schema.Struct({
    source: Schema.NonEmptyString,
    language: Schema.Literals(["shell", "code_mode"]),
  }),
})

export const ProgramDependencyResultSchema = Schema.Struct({
  taskId: Schema.String,
  releaseRef: Schema.String,
  settlementRef: Schema.String,
  outcome: Schema.Literals(["succeeded", "failed", "canceled", "blocked"]),
  result: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("inline"), text: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("reference"),
      releaseRef: Schema.String,
      bytes: Schema.Number,
    }),
  ]),
  values: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      bytes: Schema.Number,
    }),
  ),
  sent: Schema.optional(
    Schema.Struct({
      here: Schema.Boolean,
      thread: Schema.Boolean,
      last: Schema.Boolean,
    }),
  ),
  asked: Schema.optional(Schema.Literal(true)),
  hostRaised: Schema.optional(Schema.Literal(true)),
})
export type ProgramDependencyResult = Schema.Schema.Type<
  typeof ProgramDependencyResultSchema
>

export const ProgramTriggerInputSchema = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  event: TaskTriggerEventSchema,
  sender: Schema.optional(
    Schema.Struct({
      linked: Schema.Boolean,
      author: Schema.optional(Schema.Boolean),
    }).annotate({
      description:
        "Whether the source event's sender is an identity this Task's author, or one other member of its Space, linked, so the program may run its Task as that person's own turn; author is true when the sender is the Task's author themself, so a Task the program makes already runs as them.",
    }),
  ),
})

export const ProgramOptionsSchema = Schema.Record(Schema.String, Schema.Json)

export const ProgramTaskInputSchema = Schema.Struct({
  taskId: Schema.String,
  goalRef: TaskGoalRefSchema,
  goal: GoalContentSchema,
  dependencyResults: Schema.Array(ProgramDependencyResultSchema),
  previousResults: Schema.Array(TaskDependencyInputSchema),
  running: Schema.Array(Schema.String).annotate({
    description: "The Tasks this Task waits on that have not settled yet.",
  }),
  inWorkspace: Schema.Array(Schema.String).annotate({
    description:
      "The Tasks still running in this Task's own workspace: their edits appear in its copy as they work and land with it.",
  }),
  options: Schema.optional(ProgramOptionsSchema).annotate({
    description:
      "For a Task a plugin declared, or one running a plugin's saved workflow, that plugin's options in space.json as they stand when this run starts.",
  }),
  trigger: Schema.optional(ProgramTriggerInputSchema),
})

export function programTurnOf(input: { readonly startInput: unknown }) {
  const committed = Schema.decodeUnknownOption(ProgramStartInputSchema)(
    input.startInput,
  )
  if (Option.isNone(committed)) return undefined
  const program = committed.value.materializedToolProgram
  if (program.language === "shell") return undefined
  const taskInput = programTaskInputOf(input.startInput)
  return {
    source: program.source,
    ...(taskInput === undefined ? {} : { input: taskInput }),
  }
}

function programTaskInputOf(startInput: unknown) {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(
      Schema.Struct({ programTaskInput: ProgramTaskInputSchema }),
    )(startInput),
  )?.programTaskInput
}

export function shellProgramOf(startInput: unknown) {
  const committed = Schema.decodeUnknownOption(ProgramStartInputSchema)(
    startInput,
  )
  if (Option.isNone(committed)) return undefined
  const program = committed.value.materializedToolProgram
  if (program.language !== "shell") return undefined
  return {
    source: program.source,
    taskInput: programTaskInputOf(startInput),
  }
}

export type ProgramTaskInput = Schema.Schema.Type<typeof ProgramTaskInputSchema>

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function programInputResultBytes(text: string) {
  return new TextEncoder().encode(shellQuote(JSON.stringify(text))).byteLength
}

export function shellTaskReferences(
  taskInput: Schema.Schema.Type<typeof ProgramTaskInputSchema> | undefined,
) {
  return (taskInput?.dependencyResults ?? []).flatMap((dependency, index) => [
    ...(dependency.result.kind === "reference"
      ? [
          {
            file: String(index),
            dependency: {
              taskId: dependency.taskId,
              releaseRef: dependency.result.releaseRef,
              settlementRef: dependency.settlementRef,
            },
            value: undefined,
          },
        ]
      : []),
    ...dependency.values.map((value, position) => ({
      file: `${index}.${position}`,
      dependency: {
        taskId: dependency.taskId,
        releaseRef: dependency.releaseRef,
        settlementRef: dependency.settlementRef,
      },
      value: value.name,
    })),
  ])
}

export function shellTaskCommand(input: {
  readonly source: string
  readonly taskInput: ProgramTaskInput | undefined
  readonly results: string | undefined
}) {
  if (input.taskInput === undefined) return input.source
  const exported = `export OUTER_TASK_INPUT=${shellQuote(JSON.stringify(input.taskInput))};`
  if (input.results === undefined) return `${exported}\n${input.source}`
  return [
    `OUTER_TASK_RESULTS=${shellQuote(input.results)}`,
    "export OUTER_TASK_RESULTS",
    exported,
    "(",
    input.source,
    ")",
    "outer_status=$?",
    'rm -rf "$OUTER_TASK_RESULTS"',
    "exit $outer_status",
  ].join("\n")
}
