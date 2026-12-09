import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { spaceOwnerOf, spaceStanding } from "#outer/spaces/space-standing"
import {
  originDelivery,
  storedTask,
} from "#outer/task/composition/task-delivery"
import {
  MemberDeliveredPayloadSchema,
  MemberDeliveredResultSchema,
  type MemberDeliveredResult,
} from "@outer/gate/contracts/journal-command-kinds"
import { memberDeliveredCommandId } from "#outer/task/ingress/member-delivered"
import { taskAdmissionAuthor } from "#outer/task/persistence/task-admission-author"

function encodeResult(result: MemberDeliveredResult) {
  return Schema.encodeEffect(MemberDeliveredResultSchema)(result).pipe(
    Effect.flatMap((encoded) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        JSON.stringify(encoded),
      ),
    ),
    Effect.map((result) => ({ result })),
  )
}

export function receiveMemberDelivered(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      MemberDeliveredPayloadSchema,
    )(input.command.payload, { onExcessProperty: "error" })
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.spaceId ||
      input.target.subject !== payload.spaceId ||
      input.target.spaceId !== payload.spaceId ||
      payload.commandId !== (yield* memberDeliveredCommandId(payload))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The delivery record changed its signed source entry or its Space.",
      })
    const refused = (message: string) =>
      encodeResult({ kind: "refused", message })
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* refused(
        "The delivery record names a person other than the one whose computer signed it.",
      )
    const database = yield* SqliteGatewayDatabase
    const owner = yield* spaceOwnerOf(database, payload.spaceId)
    if (
      owner?.kind !== "context_identity" ||
      !ownerPrincipalRefsEqual(input.target.owner, {
        kind: "context_identity",
        contextIdentityId: owner.id,
      })
    )
      return yield* refused(
        `Space ${payload.spaceId} is not a Space this computer's person holds.`,
      )
    if (
      (yield* spaceStanding(database, {
        spaceId: payload.spaceId,
        contextIdentityId: payload.person.contextIdentityId,
      })) === null
    )
      return yield* refused(
        `The sender no longer stands in Space ${payload.spaceId}.`,
      )
    const getTask = (taskId: string) => storedTask(database, taskId)
    const task = yield* getTask(payload.taskId)
    const held = yield* database.db
      .select({ spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(eq(taskRows.taskId, payload.taskId))
      .get()
    const sent = yield* (yield* ConversationReader).messageSent({
      taskId: payload.taskId,
      toolCallId: payload.toolCallId,
    })
    const destination = sent?.value.destination
    if (
      Option.isNone(task) ||
      held?.spaceId !== payload.spaceId ||
      destination?.kind !== "channel" ||
      destination.channel !== payload.channel ||
      destination.thread !== payload.thread
    )
      return yield* refused(
        `Task ${payload.taskId} sent no message with tool call ${payload.toolCallId} into that channel and thread from Space ${payload.spaceId}.`,
      )
    const answered = Option.filter(
      yield* originDelivery({ task: task.value, taskQueries: { getTask } }),
      (origin) =>
        origin.delivery.channel === destination.channel &&
        origin.delivery.thread === destination.thread,
    )
    const recorder = Option.isNone(answered)
      ? task.value.identity.personId
      : (yield* taskAdmissionAuthor(database, answered.value.carrier.taskId))
          ?.contextIdentityId
    if (recorder !== payload.person.contextIdentityId)
      return yield* refused(
        Option.isNone(answered)
          ? "The message was sent by a Task that runs as another person, so only that person's computer records where it was delivered."
          : "The message answers a delivery another person's turn carried, so only that person's computer records where it was delivered.",
      )
    const entry = yield* (yield* ConversationJournal).commitMessageDelivered({
      value: {
        taskId: payload.taskId,
        toolCallId: payload.toolCallId,
        channel: payload.channel,
        thread: payload.thread,
        platformMessageId: payload.platformMessageId,
      },
      author: { kind: "runtime", personId: payload.person.contextIdentityId },
    })
    return yield* encodeResult({ kind: "recorded", entryId: entry.entryId })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message:
              "The Space owner's computer could not record the delivery yet.",
            cause,
          }),
    ),
  )
}
