import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type {
  TaskDependencyInputSchema,
  TaskRecord,
  TaskView,
} from "@outer/gate/contracts/task"
import { and, eq } from "drizzle-orm"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { executionInputs } from "#outer/execution-core/schema"
import { readJournalContent } from "#outer/journal/content"
import { releasedResultsOf } from "#outer/task/core/dependency-gates"

export class ProgramTaskInputChanged extends Data.TaggedError(
  "ProgramTaskInputChanged",
)<{
  readonly taskId: string
  readonly dependencyTaskId: string
  readonly message: string
}> {}

export function dependencyResultTexts(input: {
  readonly task: Pick<
    TaskRecord,
    "taskId" | "lineage" | "returnTo" | "identity"
  >
  readonly dependencies: ReadonlyArray<
    Schema.Schema.Type<typeof TaskDependencyInputSchema>
  >
}) {
  return Effect.gen(function* () {
    const released = yield* releasedResultsOf({
      database: yield* SqliteGatewayDatabase,
      task: input.task,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      refs: input.dependencies.map((dependency) => dependency.releaseRef),
    })
    return yield* Effect.forEach(input.dependencies, (dependency) => {
      const read = released.find(
        ({ result }) => result.releaseRef === dependency.releaseRef,
      )
      const evaluated = read?.result
      return evaluated === undefined || evaluated === null
        ? Effect.fail(
            new ProgramTaskInputChanged({
              taskId: input.task.taskId,
              dependencyTaskId: dependency.taskId,
              message:
                "The dependency result this Attempt consumed is no longer held on this computer.",
            }),
          )
        : Effect.succeed({
            dependency,
            evaluated,
            text: read?.source?.resultBody || evaluated.summary,
            values: read?.source?.resultValues ?? [],
            hostRaised: read?.source?.hostRaised,
          })
    })
  })
}

export function readDependencyResult(input: {
  readonly task: Pick<
    TaskRecord,
    "taskId" | "lineage" | "returnTo" | "identity"
  >
  readonly dependency: Schema.Schema.Type<typeof TaskDependencyInputSchema>
  readonly value?: string
}) {
  return Effect.gen(function* () {
    const [read] = yield* dependencyResultTexts({
      task: input.task,
      dependencies: [input.dependency],
    })
    if (read === undefined)
      return yield* Effect.fail(
        new Error("The dependency result this Attempt received is absent."),
      )
    if (input.value === undefined) return read.text
    const value = read.values.find(
      (candidate) => candidate.name === input.value,
    )
    if (value === undefined)
      return yield* Effect.fail(
        new Error(
          `The dependency result carries no stored value named ${input.value}.`,
        ),
      )
    const stored = (yield* readJournalContent({
      database: yield* SqliteGatewayDatabase,
      digests: [value.ref],
    })).get(value.ref)
    if (stored === undefined)
      return yield* Effect.fail(
        new Error(
          `The stored value ${input.value} is not held on this computer.`,
        ),
      )
    return yield* Schema.decodeUnknownEffect(Schema.String)(stored)
  })
}

export function handedInDependency(input: {
  readonly task: TaskView
  readonly releaseRef: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const consumed = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, input.task.taskId),
          eq(executionInputs.kind, "result"),
          eq(executionInputs.ref, input.releaseRef),
        ),
      )
      .get()
    if (consumed === undefined)
      return Option.none<Schema.Schema.Type<typeof TaskDependencyInputSchema>>()
    const [read] = yield* releasedResultsOf({
      database,
      task: input.task,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      refs: [input.releaseRef],
    })
    const result = read?.result
    return result === undefined || result === null
      ? Option.none<Schema.Schema.Type<typeof TaskDependencyInputSchema>>()
      : Option.some({
          taskId: result.taskId,
          releaseRef: result.releaseRef,
          settlementRef: result.settlementRef,
        })
  })
}
