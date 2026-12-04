import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import { Effect, Schema } from "effect"
import {
  commandRequestedKind,
  commandDeliveredKind,
} from "#outer/journal/command-kinds"
import { enqueueCommand } from "#outer/journal/command-outbox"
import { journalRefusal } from "#outer/journal/entry"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { JournalApi } from "#outer/journal/journal"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import type { OutboxCommand } from "@outer/gate/contracts/journal-command"

type Source = {
  readonly journal: JournalApi
  readonly place: { readonly owner: FleetOwnerRef; readonly spaceId: string }
  readonly taskId: string
  readonly personId: string
}

export function commandPayloadDigest(
  payload: Schema.Schema.Type<typeof Schema.JsonObject>,
) {
  return durableIdentityDigest("outer.command.payload.v1", [
    canonicalJson(payload),
  ]).pipe(Effect.map((digest) => `sha256:${digest}`))
}

export function enqueueTaskCommand(
  input: Source & {
    readonly database: SqliteGatewayDatabaseService
    readonly commandId: string
    readonly kind: string
    readonly target: string
    readonly payload: unknown
  },
) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(JSON.stringify(input.payload))
    const payloadDigest = yield* commandPayloadDigest(payload)
    return yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: input.taskId,
      author: { kind: "runtime", personId: input.personId },
      kind: commandRequestedKind,
      value: {
        commandId: input.commandId,
        kind: input.kind,
        target: input.target,
        payloadDigest,
      },
      content: [],
      idempotencyKey: [input.commandId],
      outbox: (entries) =>
        Effect.gen(function* () {
          const entry = entries[0]
          if (entry === undefined)
            return yield* journalRefusal(
              "invalid_entry",
              "The queued command has no source entry.",
            )
          yield* enqueueCommand(input.database, {
            commandId: input.commandId,
            kind: input.kind,
            target: input.target,
            sourceTaskId: input.taskId,
            sourceEntryId: entry.entryId,
            payload,
          }).pipe(
            Effect.mapError((cause) =>
              journalRefusal(
                "invalid_entry",
                "The command could not be queued with its source entry.",
                cause,
              ),
            ),
          )
          return yield* Effect.void
        }),
    })
  })
}

export function acknowledgeTaskCommand(
  input: Source & {
    readonly command: OutboxCommand
    readonly outcomeEntryId: string
  },
) {
  return commitTaskEntry({
    journal: input.journal,
    place: input.place,
    taskId: input.taskId,
    author: { kind: "runtime", personId: input.personId },
    kind: commandDeliveredKind,
    value: {
      commandId: input.command.commandId,
      sourceEntryId: input.command.sourceEntryId,
      target: input.command.target,
      outcomeEntryId: input.outcomeEntryId,
    },
    content: [],
    idempotencyKey: [input.command.commandId],
  }).pipe(Effect.asVoid)
}
