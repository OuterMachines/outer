import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { AuthoringAddressRefSchema } from "@outer/gate/contracts/space-thread"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { desc, eq } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import { outerAuthoringAddresses } from "#outer/database/authoring-admission-schema"
import { AdmissionReceiptRepository } from "#outer/task/ingress/admission-receipts"
import { taskRows } from "#outer/execution-core/task-row-schema"

export class TaskReturnAddressError extends Data.TaggedError(
  "TaskReturnAddressError",
)<{
  readonly taskId: string
  readonly message: string
}> {}

export function loadReturnAddressForTask(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const read = (id: string) =>
      Effect.gen(function* () {
        const row = yield* db
          .select()
          .from(taskRows)
          .where(eq(taskRows.taskId, id))
          .get()
        if (row === undefined) return Option.none()
        const task = yield* storedTaskOfRow(database, row)
        if (task.taskId !== row.taskId || task.rootRef.taskId !== row.rootId)
          return yield* new TaskReturnAddressError({
            taskId: id,
            message:
              "The return Task disagrees with its durable root Task binding.",
          })
        return Option.some(task)
      })
    const addresses = yield* AdmissionReceiptRepository
    const visited = new Set<string>()
    let currentId = taskId
    while (!visited.has(currentId)) {
      visited.add(currentId)
      const current = yield* read(currentId)
      if (Option.isNone(current)) return null
      const destination = current.value.returnTo
      if (destination !== undefined) {
        const target = yield* read(destination.taskId)
        if (
          Option.isNone(target) ||
          target.value.rootRef.taskId !== destination.rootRef.taskId
        )
          return null
        currentId = destination.taskId
        continue
      }
      const row = yield* db
        .select({ id: outerAuthoringAddresses.authoringAddressId })
        .from(outerAuthoringAddresses)
        .where(eq(outerAuthoringAddresses.taskId, currentId))
        .orderBy(
          desc(outerAuthoringAddresses.createdAt),
          desc(outerAuthoringAddresses.authoringAddressId),
        )
        .limit(1)
        .get()
      if (row === undefined) return null
      const address = yield* addresses.loadAuthoringAddress(
        yield* Schema.decodeUnknownEffect(AuthoringAddressRefSchema)({
          kind: "authoring_address",
          authoringAddressId: row.id,
        }),
      )
      const relation: "authored" | "delegated" =
        currentId === taskId ? "authored" : "delegated"
      return address === null
        ? null
        : {
            address,
            relation,
          }
    }
    return yield* new TaskReturnAddressError({
      taskId,
      message: "A Task return address contains a cycle.",
    })
  })
}

export function loadAuthoringAddressForTask(taskId: string) {
  return loadReturnAddressForTask(taskId).pipe(
    Effect.map((result) => result?.address ?? null),
  )
}
