import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TaskJobCancelReplySchema,
  type TaskJobCancelRequest,
  type TaskJobCancelReply,
} from "@outer/gate/contracts/space-resources/job-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Duration, Effect, Option, Schema } from "effect"
import { readStoredTask } from "#outer/execution-core/task-rows"
import { DeclaredJobHost } from "#outer/execution-host/declared-job-peer"
import {
  jobFailure,
  jobRunning,
} from "#outer/execution-host/declared-job-store"
import { askComputerService } from "#outer/fleet/computer-services"
import { taskSeatRoute } from "#outer/journal/person-command"
import { requireTaskControlAuthorPrincipal } from "#outer/task/authority/task-control-author"

const missing = () =>
  jobFailure("not_found", "This job is unavailable to this Task.")
const unavailable = () =>
  jobFailure(
    "unavailable",
    "The Task holder could not confirm the stop. Check the job’s receipt when it reconnects.",
  )

export function cancelAtTaskHolder(
  personId: string,
  input: TaskJobCancelRequest,
) {
  return Effect.gen(function* () {
    const host = yield* Effect.serviceOption(DeclaredJobHost)
    if (Option.isNone(host)) return yield* Effect.fail(unavailable())
    const database = yield* SqliteGatewayDatabase
    const task = yield* readStoredTask(database, input.taskId).pipe(
      Effect.mapError(unavailable),
    )
    if (!task || task.identity.spaceId !== input.spaceId)
      return yield* Effect.fail(missing())
    yield* requireTaskControlAuthorPrincipal({
      task,
      caller: personRef(personId),
      tenancyOwner: null,
      operation: "cancel",
    }).pipe(Effect.mapError(missing))
    const [record] = yield* host.value.control({
      mode: "cancel",
      taskId: input.taskId,
      target: { personId, spaceId: input.spaceId, receiptId: input.receiptId },
    })
    if (!record) return yield* Effect.fail(missing())
    return {
      kind: "acknowledged",
      receiptId: input.receiptId,
      pending: jobRunning(record),
    } satisfies TaskJobCancelReply
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<TaskJobCancelReply>({ kind: "refused", error }),
    ),
  )
}

export function cancelTaskJob(personId: string, input: TaskJobCancelRequest) {
  return Effect.gen(function* () {
    const route = yield* taskSeatRoute(input).pipe(Effect.mapError(unavailable))
    const reply =
      route.kind === "remote"
        ? yield* askComputerService({
            personId,
            computerId: route.computer.computerId,
            computerName: route.computer.computerId,
            service: "task-job-cancel-v1",
            name: "task-job-cancel.request",
            value: input,
            within: Duration.seconds(15),
            changes: true,
            what: "Stopping a Task’s compute job",
            cannot: "contact the Task holder",
          }).pipe(
            Effect.mapError((cause) =>
              cause.older
                ? jobFailure(
                    "unsupported",
                    "Update the computer holding this Task to stop this job.",
                  )
                : unavailable(),
            ),
            Effect.flatMap((value) =>
              Schema.decodeUnknownEffect(TaskJobCancelReplySchema, {
                onExcessProperty: "error",
              })(value).pipe(Effect.mapError(unavailable)),
            ),
          )
        : yield* cancelAtTaskHolder(personId, input)
    if (reply.kind === "refused") return yield* Effect.fail(reply.error)
    if (reply.receiptId !== input.receiptId)
      return yield* Effect.fail(unavailable())
    return reply
  })
}
