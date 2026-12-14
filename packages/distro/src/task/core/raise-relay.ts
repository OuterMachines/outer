import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TASK_RAISE_COMMAND,
  TASK_RAISE_COMMAND_SCHEMA_VERSION,
  TASK_RAISE_DECIDE_COMMAND,
  TASK_RAISE_DECIDE_COMMAND_SCHEMA_VERSION,
  TaskRaiseCommandSchema,
  TaskRaiseDecideCommandSchema,
  TaskRaiseDecideResultSchema,
  type TaskRaiseDecideResult,
  TaskRaiseResultSchema,
  type TaskRaiseResult,
} from "@outer/gate/contracts/journal-command-kinds"
import type {
  RaiseRecord,
  RaiseRouteOutcome,
} from "@outer/gate/contracts/raise"
import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Schema, type Types } from "effect"
import { Journal } from "#outer/journal/journal"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  addressCommand,
  type AddressedCommand,
} from "#outer/task/core/addressed-commands"
import {
  decideRaise,
  RaiseCommitFailed,
  raiseToConversation,
} from "#outer/task/core/raise-routing"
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

function decideRaiseWhereHeld(input: {
  readonly record: RaiseRecord
  readonly index: number
  readonly catcherTaskId: string
  readonly outcome: Extract<RaiseRouteOutcome, "handled" | "passed_on">
  readonly reason?: string
  readonly to?: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const { spaceId, personId, taskId } = input.record.raiser
    const space = yield* readSpaceIdentity(
      yield* SqliteGatewayDatabase,
      spaceId,
    )
    if (space === undefined)
      return yield* new RaiseCommitFailed({
        message: `A raise of Task ${taskId} could not be recorded.`,
        cause: new RaiseRelayError({
          message: `Space ${spaceId} is not known on this computer.`,
        }),
      })
    const commandId = `task-raise-decide:${input.record.raiseId}:${input.index}:${input.outcome}`
    const command: Types.Mutable<
      Schema.Schema.Type<typeof TaskRaiseDecideCommandSchema>
    > = {
      schemaVersion: TASK_RAISE_DECIDE_COMMAND_SCHEMA_VERSION,
      commandId,
      raiseId: input.record.raiseId,
      raiserTaskId: taskId,
      catcherTaskId: input.catcherTaskId,
      spaceId,
      person: personRef(personId),
      outcome: input.outcome,
      at: input.at,
    }
    if (input.reason !== undefined) command.reason = input.reason
    if (input.to !== undefined) command.to = input.to
    const payload = yield* Schema.encodeEffect(TaskRaiseDecideCommandSchema)(
      command,
    ).pipe(Effect.flatMap(asJsonObject))
    return yield* addressCommand({
      journal: yield* Journal,
      place: { owner: spaceOwnerPrincipalOf(space), spaceId },
      taskId,
      personId,
      author: "runtime",
      sentBy: "runtime",
      commandId,
      kind: TASK_RAISE_DECIDE_COMMAND,
      payload,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RaiseCommitFailed
        ? cause
        : new RaiseCommitFailed({
            message: `A raise of Task ${input.record.raiser.taskId} could not be recorded.`,
            cause,
          }),
    ),
  )
}

export function decideRaiseOrRelay(input: {
  readonly raiseId: string | undefined
  readonly catcherTaskId: string
  readonly outcome: Extract<RaiseRouteOutcome, "handled" | "passed_on">
  readonly reason?: string
  readonly to?: string
  readonly at: string
}) {
  return decideRaise({ ...input, relayWhenHeldElsewhere: true }).pipe(
    Effect.catchTag("RaiseHeldElsewhere", ({ record, index, closesCard }) => {
      const relay: Types.Mutable<Parameters<typeof decideRaiseWhereHeld>[0]> = {
        record,
        index,
        catcherTaskId: input.catcherTaskId,
        outcome: input.outcome,
        at: input.at,
      }
      if (input.reason !== undefined) relay.reason = input.reason
      if (input.to !== undefined) relay.to = input.to
      return decideRaiseWhereHeld(relay).pipe(Effect.as({ record, closesCard }))
    }),
  )
}

export function applyAddressedRaiseDecision(command: AddressedCommand) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      TaskRaiseDecideCommandSchema,
    )(command.payload, { onExcessProperty: "error" })
    const decided = (result: TaskRaiseDecideResult) =>
      Schema.encodeEffect(TaskRaiseDecideResultSchema)(result).pipe(
        Effect.flatMap(asJsonObject),
      )
    const author = command.entry.author
    const task = yield* (yield* TaskQueryService).getTask(command.taskId)
    if (
      author.kind !== "runtime" ||
      author.for.kind !== "context_identity" ||
      author.for.contextIdentityId !== payload.person.contextIdentityId ||
      payload.raiserTaskId !== command.taskId ||
      payload.spaceId !== command.spaceId ||
      payload.commandId !== command.commandId ||
      Option.isNone(task) ||
      task.value.identity.personId !== payload.person.contextIdentityId
    )
      return yield* decided({
        kind: "refused",
        code: "raise_authority",
        message:
          "The raise decision addressed to the Task names a Task, Space or person other than the ones its computer signed it for.",
      })
    const decision: Types.Mutable<Parameters<typeof decideRaise>[0]> = {
      raiseId: payload.raiseId,
      catcherTaskId: payload.catcherTaskId,
      outcome: payload.outcome,
      at: payload.at,
    }
    if (payload.reason !== undefined) decision.reason = payload.reason
    if (payload.to !== undefined) decision.to = payload.to
    return yield* decideRaise(decision).pipe(
      Effect.andThen(decided({ kind: "decided" })),
      Effect.catchTag("RaiseRefused", (refused) =>
        decided({
          kind: "refused",
          code: refused.code,
          message: refused.message,
        }),
      ),
    )
  })
}
