import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TASK_RAISE_COMMAND,
  TASK_RAISE_COMMAND_SCHEMA_VERSION,
  TaskRaiseCommandSchema,
  TaskRaiseResultSchema,
  type TaskRaiseResult,
} from "@outer/gate/contracts/journal-command-kinds"
import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Schema } from "effect"
import { Journal } from "#outer/journal/journal"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  addressCommand,
  type AddressedCommand,
} from "#outer/task/core/addressed-commands"
import { raiseToConversation } from "#outer/task/core/raise-routing"
import { TaskQueryService } from "#outer/task/queries/service"

export class RaiseRelayError extends Data.TaggedError("RaiseRelayError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const asJsonObject = (value: unknown) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
    JSON.stringify(value),
  )

export function raiseWhereHeld(input: {
  readonly raiser: Pick<TaskView, "taskId" | "identity">
  readonly summary: string
  readonly key: string
}) {
  return Effect.gen(function* () {
    const { spaceId, personId } = input.raiser.identity
    const space = yield* readSpaceIdentity(
      yield* SqliteGatewayDatabase,
      spaceId,
    )
    if (space === undefined)
      return yield* new RaiseRelayError({
        message: `Space ${spaceId} is not known on this computer.`,
      })
    const commandId = `task-raise:${input.raiser.taskId}:${input.key}`
    const payload = yield* Schema.encodeEffect(TaskRaiseCommandSchema)({
      schemaVersion: TASK_RAISE_COMMAND_SCHEMA_VERSION,
      commandId,
      taskId: input.raiser.taskId,
      spaceId,
      person: personRef(personId),
      summary: input.summary,
      key: input.key,
    }).pipe(Effect.flatMap(asJsonObject))
    return yield* addressCommand({
      journal: yield* Journal,
      place: { owner: spaceOwnerPrincipalOf(space), spaceId },
      taskId: input.raiser.taskId,
      personId,
      author: "runtime",
      sentBy: "runtime",
      commandId,
      kind: TASK_RAISE_COMMAND,
      payload,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RaiseRelayError
        ? cause
        : new RaiseRelayError({
            message: `The problem could not be addressed to Task ${input.raiser.taskId}.`,
            cause,
          }),
    ),
  )
}

export function applyAddressedRaise(command: AddressedCommand) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(TaskRaiseCommandSchema)(
      command.payload,
      { onExcessProperty: "error" },
    )
    const decided = (result: TaskRaiseResult) =>
      Schema.encodeEffect(TaskRaiseResultSchema)(result).pipe(
        Effect.flatMap(asJsonObject),
      )
    const author = command.entry.author
    const task = yield* (yield* TaskQueryService).getTask(command.taskId)
    if (
      author.kind !== "runtime" ||
      author.for.kind !== "context_identity" ||
      author.for.contextIdentityId !== payload.person.contextIdentityId ||
      payload.taskId !== command.taskId ||
      payload.spaceId !== command.spaceId ||
      payload.commandId !== command.commandId ||
      Option.isNone(task) ||
      task.value.identity.personId !== payload.person.contextIdentityId
    )
      return yield* decided({
        kind: "refused",
        message:
          "The problem addressed to the Task names a Task, Space or person other than the ones its computer signed it for.",
      })
    yield* raiseToConversation({
      raiser: task.value,
      attemptId: null,
      summary: payload.summary,
      key: payload.key,
      at: command.entry.authoredAt,
    })
    return yield* decided({ kind: "raised" })
  })
}
