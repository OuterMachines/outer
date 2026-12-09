import { Context, Effect, Layer, Option, Schema } from "effect"
import { PrivateNetworkError } from "@outer/services/private-network"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { Journal } from "#outer/journal/journal"
import { journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

const ConnectionRecordSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
  pluginId: Schema.NonEmptyString,
  identity: Schema.NonEmptyString,
  state: Schema.Literals(["connected", "disconnected"]),
})

export const privateNetworkConnectionKind = defineJournalKind({
  kind: "private-network.connection",
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  consumer:
    "The Task's owner can inspect which private network identity its environment used and when that connection ended.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows which private network identity a Task's environment used and when that connection ended, while the computer that ran it is asleep.",
  },
  schema: ConnectionRecordSchema,
  validate: ({ entry }) =>
    entry.stream !== null &&
    entry.content.length === 0 &&
    entry.changes.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A private connection record names its Task environment and contains no credentials or network payloads.",
          ),
        ),
  summary: ({ value }) =>
    `Private connection ${value.state} for ${value.placeId}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export class PrivateNetworkAudit extends Context.Service<
  PrivateNetworkAudit,
  {
    readonly record: (
      taskId: string,
      value: typeof ConnectionRecordSchema.Type,
    ) => Effect.Effect<void, PrivateNetworkError>
  }
>()("@outer/distro/PrivateNetworkAudit") {}

export const privateNetworkAuditLayer = Layer.effect(
  PrivateNetworkAudit,
  Effect.gen(function* () {
    const journal = yield* Journal
    const conversations = yield* ConversationReader
    const tasks = yield* TaskQueryService
    const crypto = yield* Crypto.Crypto
    return PrivateNetworkAudit.of({
      record: (taskId, value) =>
        Effect.gen(function* () {
          const task = yield* tasks.getTask(taskId)
          if (
            Option.isNone(task) ||
            task.value.spaceRef.spaceId !== value.spaceId
          )
            return yield* Effect.fail(
              new PrivateNetworkError({
                code: "configuration",
                message:
                  "The private connection does not belong to the requesting Task's Space.",
              }),
            )
          return yield* commitTaskEntry({
            journal,
            place: yield* conversations.placeOfTask(taskId),
            taskId,
            kind: privateNetworkConnectionKind,
            value,
            content: [],
            idempotencyKey: [
              "private-network.connection",
              value.placeId,
              value.identity,
              value.state,
            ],
            author: { kind: "runtime", personId: task.value.identity.personId },
          }).pipe(Effect.provideService(Crypto.Crypto, crypto), Effect.asVoid)
        }).pipe(
          Effect.mapError(
            () =>
              new PrivateNetworkError({
                code: "configuration",
                message: "The private connection's use could not be recorded.",
              }),
          ),
        ),
    })
  }),
)
