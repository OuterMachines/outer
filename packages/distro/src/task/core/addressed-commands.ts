import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Schema } from "effect"
import type { JournalEntry } from "#outer/journal/entry"
import type { JournalApi } from "#outer/journal/journal"
import { Journal } from "#outer/journal/journal"
import { readJournalEntries } from "#outer/journal/record-reads"
import { journalSpaceScope } from "#outer/journal/entry"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { readTaskSpaceId } from "#outer/roots/root-space"
import {
  type AddressedSender,
  type AddressedStopSaw,
  isPersonsOwnTurn,
  refusedResultOf,
  relayedPersonOf,
  STOPPED_BEFORE_TAKEN,
  TaskCommandAddressedSchema,
  TaskCommandAppliedSchema,
  taskCommandAddressedKind,
  stopsTheTask,
  taskCommandAppliedKind,
  validAddressed,
  validApplied,
  withAddressedTaskLock,
} from "#outer/task/core/addressed-command-kinds"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"

export type AddressedCommand = {
  readonly entry: JournalEntry
  readonly taskId: string
  readonly spaceId: string
  readonly spaceOwner: FleetOwnerRef
  readonly commandId: string
  readonly kind: string
  readonly sentBy: AddressedSender
  readonly saw: AddressedStopSaw | undefined
  readonly payload: Schema.Schema.Type<typeof Schema.JsonObject>
}

export const addressCommand = (input: {
  readonly journal: JournalApi
  readonly place: { readonly owner: FleetOwnerRef; readonly spaceId: string }
  readonly taskId: string
  readonly personId: string
  readonly author: "person" | "runtime"
  readonly sentBy: AddressedSender
  readonly saw?: AddressedStopSaw
  readonly commandId: string
  readonly kind: string
  readonly payload: Schema.Schema.Type<typeof Schema.JsonObject>
}) =>
  Effect.gen(function* () {
    yield* validAddressed({ kind: input.kind, payload: input.payload })
    return yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: input.taskId,
      author: { kind: input.author, personId: input.personId },
      kind: taskCommandAddressedKind,
      value: {
        commandId: input.commandId,
        kind: input.kind,
        sentBy: input.sentBy,
        ...(input.saw === undefined ? {} : { saw: input.saw }),
        payload: input.payload,
      },
      content: [],
      idempotencyKey: [input.commandId],
    })
  })

export class AddressedCommandError extends Data.TaggedError(
  "AddressedCommandError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const addressPersonCommand = (input: {
  readonly person: { readonly contextIdentityId: string }
  readonly sentBy: AddressedSender
  readonly saw?: AddressedStopSaw
  readonly kind: string
  readonly commandId: string
  readonly payload: Schema.Schema.Type<typeof Schema.JsonObject>
  readonly taskId: string
  readonly spaceId: string
  readonly appliedHere?:
    | Schema.Schema.Type<typeof Schema.JsonObject>
    | undefined
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readSpaceIdentity(database, input.spaceId)
    if (space === undefined)
      return yield* new AddressedCommandError({
        message: `Space ${input.spaceId} is not known on this computer.`,
      })
    const journal = yield* Journal
    const place = {
      owner: spaceOwnerPrincipalOf(space),
      spaceId: input.spaceId,
    }
    const address = addressCommand({
      journal,
      place,
      taskId: input.taskId,
      personId: input.person.contextIdentityId,
      author: "person",
      sentBy: input.sentBy,
      ...(input.saw === undefined ? {} : { saw: input.saw }),
      commandId: input.commandId,
      kind: input.kind,
      payload: input.payload,
    })
    const appliedHere = input.appliedHere
    if (appliedHere === undefined) yield* address
    else
      yield* withAddressedTaskLock(
        database,
        input.taskId,
        Effect.gen(function* () {
          const [addressed] = (yield* address).entries
          if (addressed === undefined) return
          yield* validApplied({ kind: input.kind, result: appliedHere })
          yield* commitTaskEntry({
            journal,
            place,
            taskId: input.taskId,
            author: {
              kind: "runtime",
              personId: input.person.contextIdentityId,
            },
            kind: taskCommandAppliedKind,
            value: {
              commandId: input.commandId,
              addressedEntryId: addressed.entryId,
              kind: input.kind,
              result: appliedHere,
            },
            content: [],
            idempotencyKey: [input.commandId, "applied"],
          })
        }),
      )
    const decided = yield* appliedCommandResult({
      spaceId: input.spaceId,
      taskId: input.taskId,
      commandId: input.commandId,
    })
    return {
      commandId: input.commandId,
      decided: Option.fromUndefinedOr(decided),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof AddressedCommandError
        ? cause
        : new AddressedCommandError({
            message: `The command could not be addressed to Task ${input.taskId}.`,
            cause,
          }),
    ),
  )

export const decodeAddressed = Schema.decodeUnknownOption(
  TaskCommandAddressedSchema,
)
const decodeApplied = Schema.decodeUnknownOption(TaskCommandAppliedSchema)

export const commandEntries = (input: {
  readonly spaceId: string
  readonly taskId: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const entries = yield* readJournalEntries({
      database,
      scope: journalSpaceScope(input.spaceId),
      groups: ["conversation"],
      subject: input.taskId,
      recordSchemaVersions: [
        ...taskCommandAddressedKind.recordSchemaVersions,
        ...taskCommandAppliedKind.recordSchemaVersions,
      ],
    })
    const addressed = entries.filter(
      (entry) => entry.kind === taskCommandAddressedKind.kind,
    )
    const applied = new Map<
      string,
      Schema.Schema.Type<typeof TaskCommandAppliedSchema> & {
        readonly entryId: string
      }
    >()
    for (const entry of entries)
      if (entry.kind === taskCommandAppliedKind.kind)
        Option.match(decodeApplied(entry.value), {
          onNone: () => undefined,
          onSome: (value) =>
            applied.set(value.commandId, { ...value, entryId: entry.entryId }),
        })
    return { addressed, applied }
  })

export const appliedCommandResult = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly commandId: string
}) =>
  commandEntries(input).pipe(
    Effect.map(({ applied }) => applied.get(input.commandId)?.result),
  )

export const waitsOnCommandFrom = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly computerId: string
}) =>
  commandEntries(input).pipe(
    Effect.map(({ addressed, applied }) =>
      addressed.some(
        (entry) =>
          entry.writtenBy.computer.computerId === input.computerId &&
          Option.exists(
            decodeAddressed(entry.value),
            (value) => !applied.has(value.commandId),
          ),
      ),
    ),
  )

export const waitsOnCommand = (taskId: string) =>
  Effect.gen(function* () {
    const place = yield* readTaskSpaceId({ taskId })
    if (place === undefined) return false
    const { addressed, applied } = yield* commandEntries({
      spaceId: place.spaceId,
      taskId,
    })
    return addressed.some((entry) =>
      Option.exists(
        decodeAddressed(entry.value),
        (value) => !applied.has(value.commandId),
      ),
    )
  }).pipe(Effect.orElseSucceed(() => false))

export const appliedCommandEntry = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly commandId: string
}) =>
  commandEntries(input).pipe(
    Effect.map(({ applied }) => applied.get(input.commandId)),
  )

export const stopAskedFrom = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly computerId: string
}) =>
  commandEntries(input).pipe(
    Effect.map(({ addressed, applied }) =>
      addressed.some(
        (entry) =>
          entry.writtenBy.computer.computerId === input.computerId &&
          Option.exists(
            decodeAddressed(entry.value),
            (value) => !applied.has(value.commandId) && stopsTheTask(value),
          ),
      ),
    ),
    Effect.orElseSucceed(() => false),
  )

export const personsWaitingTurns = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly personId: string
}) =>
  commandEntries(input).pipe(
    Effect.map(({ addressed, applied }) =>
      addressed.flatMap((entry) =>
        Option.match(decodeAddressed(entry.value), {
          onNone: () => [],
          onSome: (value) =>
            !applied.has(value.commandId) &&
            isPersonsOwnTurn(value) &&
            relayedPersonOf(value) === input.personId
              ? [value.commandId]
              : [],
        }),
      ),
    ),
  )

export const refuseTurnsBeforeStop = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly personId: string
  readonly seen: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    if (input.seen.length === 0) return 0
    const database = yield* SqliteGatewayDatabase
    const space = yield* readSpaceIdentity(database, input.spaceId)
    if (space === undefined) return 0
    const journal = yield* Journal
    const seen = new Set(input.seen)
    return yield* withAddressedTaskLock(
      database,
      input.taskId,
      Effect.gen(function* () {
        const { addressed, applied } = yield* commandEntries(input)
        let refused = 0
        for (const entry of addressed) {
          const value = decodeAddressed(entry.value)
          if (
            Option.isNone(value) ||
            !seen.has(value.value.commandId) ||
            applied.has(value.value.commandId) ||
            !isPersonsOwnTurn(value.value) ||
            relayedPersonOf(value.value) !== input.personId
          )
            continue
          yield* commitTaskEntry({
            journal,
            place: {
              owner: spaceOwnerPrincipalOf(space),
              spaceId: input.spaceId,
            },
            taskId: input.taskId,
            author: { kind: "runtime", personId: input.personId },
            kind: taskCommandAppliedKind,
            value: {
              commandId: value.value.commandId,
              addressedEntryId: entry.entryId,
              kind: value.value.kind,
              result: refusedResultOf(value.value.kind, STOPPED_BEFORE_TAKEN),
            },
            content: [],
            idempotencyKey: [value.value.commandId, "applied"],
          })
          refused += 1
        }
        return refused
      }),
    )
  })
