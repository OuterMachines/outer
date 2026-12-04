import { resolveJournalEntry } from "#outer/journal/content"
import { withoutSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  FleetFactEnvelopeSchema,
  fleetOwnerFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Schema } from "effect"
import type {
  JournalCommandTarget,
  OutboxCommand,
} from "@outer/gate/contracts/journal-command"
import { JournalCommandRelay } from "#outer/fleet/journal-command-relay"
import {
  collectiveComputerCommandDeliveredKind,
  collectiveComputerCommandRequestedKind,
  computerCommandDeliveredKind,
  computerCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { dispatchOutbox, enqueueCommand } from "#outer/journal/command-outbox"
import { journalRefusal } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { commandPayloadDigest } from "#outer/journal/task-command-delivery"

export class ComputerCommandError extends Data.TaggedError(
  "ComputerCommandError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function computerCommandError(message: string) {
  return (cause: unknown) => new ComputerCommandError({ message, cause })
}

function kindsFor(owner: FleetOwnerRef) {
  return owner.kind === "context_identity"
    ? {
        requested: computerCommandRequestedKind,
        delivered: computerCommandDeliveredKind,
      }
    : {
        requested: collectiveComputerCommandRequestedKind,
        delivered: collectiveComputerCommandDeliveredKind,
      }
}

export class ComputerCommandTargetUnpaired extends Data.TaggedError(
  "ComputerCommandTargetUnpaired",
)<{
  readonly computerId: string
}> {}

type ComputerCommandAddress = {
  readonly owner: FleetOwnerRef
  readonly personId: string
  readonly sourceSpaceId: string | null
  readonly target: JournalCommandTarget
}

export function queueComputerCommand(input: {
  readonly owner: FleetOwnerRef
  readonly personId: string
  readonly kind: string
  readonly commandId: string
  readonly target: string
  readonly payload: Schema.Schema.Type<typeof Schema.JsonObject>
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const database = yield* SqliteGatewayDatabase
    const { requested } = kindsFor(input.owner)
    const value = yield* requested.encode({
      commandId: input.commandId,
      kind: input.kind,
      target: input.target,
      payloadDigest: yield* commandPayloadDigest(input.payload),
    })
    yield* journal.commit({
      owner: input.owner,
      kind: requested.kind,
      subject: input.commandId,
      idempotencyKey: input.commandId,
      input: value,
      author: { kind: "runtime", personId: input.personId },
      decide: Effect.succeed([
        { kind: requested, value, changes: [], causes: [], content: [] },
      ]),
      outbox: (entries) =>
        Effect.gen(function* () {
          const entry = entries[0]
          if (entry === undefined)
            return yield* journalRefusal(
              "invalid_entry",
              "The computer's command has no requested entry.",
            )
          yield* enqueueCommand(database, {
            commandId: input.commandId,
            kind: input.kind,
            sourceEntryId: entry.entryId,
            sourceTaskId: null,
            target: input.target,
            payload: input.payload,
          }).pipe(
            Effect.mapError((cause) =>
              journalRefusal(
                "invalid_entry",
                "The computer's command could not be queued with its requested entry.",
                cause,
              ),
            ),
          )
          return yield* Effect.void
        }),
    })
    return input.commandId
  }).pipe(
    Effect.mapError(
      computerCommandError("The computer's command could not be recorded."),
    ),
  )
}

export function readComputerCommandDecision(input: {
  readonly owner: FleetOwnerRef
  readonly commandId: string
}) {
  return Effect.gen(function* () {
    const { delivered } = kindsFor(input.owner)
    const database = yield* SqliteGatewayDatabase
    const rows = yield* readJournalSubjectRecords({
      database,
      scope: fleetOwnerFactScope(input.owner),
      groups: [delivered.group],
      subject: input.commandId,
    })
    for (const row of rows) {
      const entry = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(FleetFactEnvelopeSchema),
      )(row.envelopeJson).pipe(
        Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
      )
      if (entry.kind !== delivered.kind) continue
      const recorded = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ result: Schema.JsonObject }),
      )(entry.value)
      return Option.some(recorded.result)
    }
    return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
  }).pipe(
    Effect.mapError(
      computerCommandError(
        "The computer's command decision could not be read.",
      ),
    ),
  )
}

export function computerCommandRequested(input: {
  readonly owner: FleetOwnerRef
  readonly commandId: string
}) {
  return Effect.gen(function* () {
    const { requested } = kindsFor(input.owner)
    const rows = yield* readJournalSubjectRecords({
      database: yield* SqliteGatewayDatabase,
      scope: fleetOwnerFactScope(input.owner),
      groups: [requested.group],
      subject: input.commandId,
    })
    return rows.length > 0
  }).pipe(
    Effect.mapError(
      computerCommandError("The computer's queued command could not be read."),
    ),
  )
}

export function deliverComputerCommands<E, R>(input: {
  readonly kind: string
  readonly commandId?: string
  readonly address: (
    command: OutboxCommand,
  ) => Effect.Effect<
    ComputerCommandAddress,
    E | ComputerCommandTargetUnpaired,
    R
  >
}) {
  return Effect.gen(function* () {
    const relay = yield* JournalCommandRelay
    const journal = yield* Journal
    const context = withoutSqliteTransaction(
      yield* Effect.context<R>(),
      yield* SqliteGatewayDatabase,
    )
    return yield* dispatchOutbox({
      kind: input.kind,
      ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
      deliver: (command, delivery) =>
        Effect.gen(function* () {
          const addressed = yield* input.address(command).pipe(
            Effect.catchIf(
              (cause): cause is ComputerCommandTargetUnpaired =>
                cause instanceof ComputerCommandTargetUnpaired,
              (gone) => Effect.succeed(gone),
            ),
          )
          if (addressed instanceof ComputerCommandTargetUnpaired)
            return {
              _tag: "unpaired" as const,
              computerId: addressed.computerId,
            }
          const address = addressed
          if (command.sourceTaskId !== null)
            return yield* new ComputerCommandError({
              message: "A computer's command has no source Task.",
            })
          const request = {
            sourceOwner: address.owner,
            ...(address.sourceSpaceId === null
              ? {}
              : { sourceSpaceId: address.sourceSpaceId }),
            target: address.target,
          }
          const delivered = !delivery.triedBefore
            ? yield* relay.deliver({ ...request, command })
            : yield* relay
                .deliver({
                  ...request,
                  command: { ...command, payload: {} },
                  phase: "inspect",
                })
                .pipe(
                  Effect.catchIf(
                    (error) => error.code !== "identity_conflict",
                    () => relay.deliver({ ...request, command }),
                  ),
                )
          return {
            _tag: "delivered" as const,
            address,
            outcomeEntryId: delivered.entryId,
            result: delivered.result,
          }
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            computerCommandError(
              "The computer's command awaits its target computer.",
            ),
          ),
        ),
      recordOutcome: (command, outcome) =>
        Effect.gen(function* () {
          if (outcome._tag === "unpaired")
            return yield* Effect.logInfo(
              "A computer's command was dropped because its target computer is no longer paired.",
              { commandId: command.commandId, computerId: outcome.computerId },
            )
          const { delivered } = kindsFor(outcome.address.owner)
          const value = yield* delivered.encode({
            commandId: command.commandId,
            sourceEntryId: command.sourceEntryId,
            target: command.target,
            outcomeEntryId: outcome.outcomeEntryId,
            result: outcome.result,
          })
          yield* journal.commit({
            owner: outcome.address.owner,
            kind: delivered.kind,
            subject: command.commandId,
            idempotencyKey: command.commandId,
            input: value,
            author: { kind: "runtime", personId: outcome.address.personId },
            decide: Effect.succeed([
              { kind: delivered, value, changes: [], causes: [], content: [] },
            ]),
          })
          return yield* Effect.void
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            computerCommandError(
              "The computer's command outcome could not be recorded.",
            ),
          ),
        ),
    })
  })
}
