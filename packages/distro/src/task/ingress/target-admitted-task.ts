import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { type TaskRecord } from "@outer/gate/contracts/task"
import { authoredTurnLaneFor } from "#outer/task/ingress/authored-turn-root"

export const RUNTIME_COMMAND_TASK_SOURCE = "gateway_runtime_command"

type TargetAdmission = {
  readonly kind: "subtree_command" | "runtime_command"
  readonly ingressId: string
}

function targetAdmissionForTask(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    if (row !== undefined) {
      const task = yield* storedTaskOfRow(database, row)
      const authored = Schema.decodeUnknownOption(
        Schema.Struct({
          commandId: Schema.String,
          treeKey: Schema.optional(Schema.String),
        }),
      )(task.metadata?.authoredFrom)
      if (Option.isSome(authored) && task.returnTo !== undefined)
        return Option.some<TargetAdmission>({
          kind: "subtree_command",
          ingressId: authored.value.commandId,
        })
      if (task.metadata?.source === RUNTIME_COMMAND_TASK_SOURCE)
        return Option.some<TargetAdmission>({
          kind: "runtime_command",
          ingressId: taskId,
        })
    }
    return Option.none<TargetAdmission>()
  })
}

export function turnOutputMutation(input: {
  readonly task: Pick<
    TaskRecord,
    | "taskId"
    | "rootRef"
    | "metadata"
    | "identity"
    | "consequenceClass"
    | "admissionDisposition"
    | "currentOutputId"
  >
  readonly turnId: string
}) {
  return Effect.gen(function* () {
    const authored = yield* authoredTurnLaneFor(input)
    if (Option.isSome(authored)) return "none" as const
    if (Option.isSome(yield* targetAdmissionForTask(input.task.taskId)))
      return "none" as const
    const consequence =
      input.task.consequenceClass ??
      input.task.admissionDisposition?.consequenceClass
    if (
      consequence !== "reversible" &&
      consequence !== "consequential" &&
      consequence !== "irreversible"
    )
      return "none" as const
    return input.task.currentOutputId === null
      ? ("create_initial" as const)
      : ("replace_current" as const)
  })
}
