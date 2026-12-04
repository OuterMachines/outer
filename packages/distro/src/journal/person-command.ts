import { resolveJournalEntry } from "#outer/journal/content"
import {
  SqliteTransactionContext,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  FleetFactEnvelopeSchema,
  FleetFactScopeSchema,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { watchTableWrites } from "#outer/database/table-writes"
import { readTaskSpaceId } from "#outer/roots/root-space"
import {
  Clock,
  Data,
  Duration,
  Effect,
  Fiber,
  Option,
  Predicate,
  Schema,
} from "effect"
import { causedByCode } from "#outer/effect/caused-by-code"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  JournalCommandRelay,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import type { TaskSeatHold, TaskSeatResume } from "#outer/fleet/held-task-seats"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { lawEntitles } from "#outer/fleet/seat-law"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import {
  personCommandDeliveredKind,
  personCommandRequestedKind,
} from "#outer/journal/command-kinds"
import {
  dispatchOutbox,
  enqueueCommand,
  OutboxDeliveryAddress,
} from "#outer/journal/command-outbox"
import { journalRefusal } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { readJournalEntry } from "#outer/journal/seated-stream"
import { commandPayloadDigest } from "#outer/journal/task-command-delivery"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import {
  accessRevokedSentence,
  holderRefusalSentence,
  notAcceptingSentence,
} from "#outer/journal/refusal-wording"
import {
  JournalCommandOutcomeValueSchema,
  type OutboxCommand,
} from "@outer/gate/contracts/journal-command"

export class PersonCommandError extends Data.TaggedError("PersonCommandError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

function personCommandError(message: string) {
  return (cause: unknown) => new PersonCommandError({ message, cause })
}

type PersonCommandAddress =
  | {
      readonly person: ContextIdentityRef
      readonly taskId: string
      readonly spaceId: string
    }
  | {
      readonly person: ContextIdentityRef
      readonly collective: CollectiveContextRef
      readonly holder: ComputerIdentityRef
    }
  | {
      readonly person: ContextIdentityRef
      readonly spaceId: string
      readonly owner?: ContextIdentityRef
      readonly holder: ComputerIdentityRef
    }
  | {
      readonly person: ContextIdentityRef
      readonly holder: ComputerIdentityRef
    }

export class TaskSeatUnknownHere extends Data.TaggedError(
  "TaskSeatUnknownHere",
)<{
  readonly taskId: string
  readonly message: string
}> {}

const SEAT_ARRIVAL_WAIT_MILLIS = 5_000

export function seatRouteUnlessUnknown<A, E, R>(route: Effect.Effect<A, E, R>) {
  return route.pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      cause instanceof TaskSeatUnknownHere
        ? Effect.fail(cause)
        : Effect.succeed(Option.none<A>()),
    ),
  )
}

function currentSeatDecision(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const read = recordedSeatDecision(input)
    const recorded = yield* read
    if (Option.isSome(recorded)) return recorded
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return recorded
    const known = yield* readTaskSpaceId({ taskId: input.taskId }).pipe(
      Effect.provideService(SqliteGatewayDatabase, database.value),
      Effect.orElseSucceed(() => undefined),
    )
    if (known === undefined || !(yield* holdsSeatsHere(input.spaceId)))
      return recorded
    if (Option.isNone(yield* SqliteTransactionContext)) {
      const arrived = yield* untilSeatArrives(database.value, read)
      if (Option.isSome(arrived)) return arrived
    }
    yield* Effect.logWarning(
      "A command for a Task whose records are here but whose seat is not was not acted on here.",
      { taskId: input.taskId, spaceId: input.spaceId },
    )
    return yield* new TaskSeatUnknownHere({
      taskId: input.taskId,
      message: `This computer has Task ${input.taskId}'s records but not its seat, so it does not act on the Task here; it acts once the seat's records arrive and say which computer holds it.`,
    })
  })
}

function holdsSeatsHere(spaceId: string) {
  return Effect.gen(function* () {
    const spaceRepository = yield* Effect.serviceOption(SpaceRepository)
    if (Option.isNone(spaceRepository)) return false
    const law = yield* Effect.option(
      spaceRepository.value.loadCurrentLaw(spaceId),
    )
    const owner = yield* Effect.option(
      spaceRepository.value.loadSpaceOwner(spaceId),
    )
    if (Option.isNone(law) || Option.isNone(owner)) return false
    return lawEntitles({
      family: "task",
      law: law.value,
      computerId: (yield* (yield* LocalComputerIdentity).current()).computerId,
      owner: owner.value,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
  })
}

function untilSeatArrives<A, E, R>(
  database: SqliteGatewayDatabaseService,
  read: Effect.Effect<Option.Option<A>, E, R>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const writes = yield* watchTableWrites(database, ["outer_fleet_facts"])
      const deadline =
        (yield* Clock.currentTimeMillis) + SEAT_ARRIVAL_WAIT_MILLIS
      for (;;) {
        const seat = yield* read
        const left = deadline - (yield* Clock.currentTimeMillis)
        if (Option.isSome(seat) || left <= 0) return seat
        yield* writes.wait(left)
      }
    }),
  )
}

function recordedSeatDecision(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* Schema.decodeUnknownEffect(FleetFactScopeSchema)({
      kind: "space",
      space: { kind: "space", spaceId: input.spaceId },
    })
    return yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId: input.taskId,
        scope,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      },
    ).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) => cause.code === "seat_absent",
        () => Effect.succeedNone,
      ),
    )
  })
}

export function taskSeatRoute(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    const seat = yield* currentSeatDecision(input)
    if (
      Option.isNone(seat) ||
      seat.value.seat.holderComputer.computerId === local.computerId
    )
      return {
        kind: "local" as const,
        computer: local,
        held: Option.isSome(seat),
      }
    return {
      kind: "remote" as const,
      computer: { computerId: seat.value.seat.holderComputer.computerId },
    }
  })
}

export function taskSeatActsHere(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const decision = yield* currentSeatDecision(input)
    if (Option.isNone(decision)) return true
    const liveness = yield* Effect.serviceOption(SeatLiveness)
    return (
      Option.isNone(liveness) ||
      (yield* liveness.value.holdsHere(decision.value.seat))
    )
  })
}

export function holdRestingSeatHere(
  input: {
    readonly taskId: string
    readonly spaceId: string
  },
  resume: TaskSeatResume,
) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    const decision = yield* currentSeatDecision(input)
    if (Option.isNone(decision)) return Option.none<TaskSeatHold>()
    const seat = decision.value.seat
    const liveness = yield* Effect.serviceOption(SeatLiveness)
    if (
      seat.holderComputer.computerId !== local.computerId ||
      !(
        seat.status === "expired" ||
        (seat.status === "active" &&
          Option.isSome(liveness) &&
          !(yield* liveness.value.holdsHere(seat)))
      )
    )
      return Option.none<TaskSeatHold>()
    const hold = yield* resume({
      taskId: input.taskId,
      scope: yield* Schema.decodeUnknownEffect(FleetFactScopeSchema)({
        kind: "space",
        space: { kind: "space", spaceId: input.spaceId },
      }),
    })
    return Option.some(hold)
  })
}

export function taskDecisionRoute(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    const decision = yield* currentSeatDecision(input)
    if (Option.isNone(decision))
      return {
        kind: "local" as const,
        computer: local,
        held: false,
        moving: false,
      }
    const seat = decision.value.seat
    const holder =
      seat.status === "parked"
        ? (seat.parkedFor?.computerId ?? seat.holderComputer.computerId)
        : seat.holderComputer.computerId
    if (holder !== local.computerId)
      return { kind: "remote" as const, computer: { computerId: holder } }
    return {
      kind: "local" as const,
      computer: local,
      held: true,
      moving: seat.status === "parked" || seat.status === "draining",
    }
  })
}

export function taskGoesTo(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return taskDecisionRoute(input).pipe(
    Effect.map((route) =>
      route.kind === "remote"
        ? Option.some(route.computer.computerId)
        : Option.none<string>(),
    ),
  )
}

export function readPersonCommandDecision(input: {
  readonly person: ContextIdentityRef
  readonly commandId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* readJournalSubjectRecords({
      database,
      scope: fleetOwnerFactScope(input.person),
      groups: [personCommandDeliveredKind.group],
      subject: input.commandId,
    })
    for (const row of rows) {
      const entry = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(FleetFactEnvelopeSchema),
      )(row.envelopeJson).pipe(
        Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
      )
      if (entry.kind !== personCommandDeliveredKind.kind) continue
      const delivered = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          outcomeEntryId: Schema.NonEmptyString,
          result: Schema.optionalKey(Schema.JsonObject),
        }),
      )(entry.value)
      if (delivered.result !== undefined) return Option.some(delivered.result)
      const outcome = yield* readJournalEntry({
        database,
        entryId: delivered.outcomeEntryId,
      })
      if (outcome === null) continue
      return Option.some(
        (yield* Schema.decodeUnknownEffect(JournalCommandOutcomeValueSchema)(
          outcome.value,
        )).result,
      )
    }
    return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
  })
}

export function personCommandRequestKey(input: {
  readonly person: ContextIdentityRef
  readonly commandId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* readJournalSubjectRecords({
      database,
      scope: fleetOwnerFactScope(input.person),
      groups: [personCommandRequestedKind.group],
      subject: input.commandId,
    })
    for (const row of rows) {
      const entry = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(FleetFactEnvelopeSchema),
      )(row.envelopeJson).pipe(
        Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
      )
      if (entry.kind === personCommandRequestedKind.kind)
        return Option.some(entry.command.idempotencyKey)
    }
    return Option.none<string>()
  })
}

export function queuePersonCommand(input: {
  readonly person: ContextIdentityRef
  readonly kind: string
  readonly commandId: string
  readonly target: string
  readonly payload: Schema.Schema.Type<typeof Schema.JsonObject>
  readonly identity?: Schema.Schema.Type<typeof Schema.JsonObject>
  readonly requestKey?: string
  readonly dueAt?: string
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const database = yield* SqliteGatewayDatabase
    const value = yield* personCommandRequestedKind.encode({
      commandId: input.commandId,
      kind: input.kind,
      target: input.target,
      payloadDigest: yield* commandPayloadDigest(input.payload),
    })
    const recorded = yield* journal.commit({
      owner: input.person,
      kind: personCommandRequestedKind.kind,
      subject: input.commandId,
      idempotencyKey: input.requestKey ?? input.commandId,
      input: input.identity ?? value,
      author: { kind: "person", personId: input.person.contextIdentityId },
      decide: Effect.succeed([
        {
          kind: personCommandRequestedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
      outbox: (entries) =>
        Effect.gen(function* () {
          const entry = entries[0]
          if (entry === undefined)
            return yield* journalRefusal(
              "invalid_entry",
              "The person's command has no requested entry.",
            )
          yield* enqueueCommand(
            database,
            {
              commandId: input.commandId,
              kind: input.kind,
              sourceEntryId: entry.entryId,
              sourceTaskId: null,
              target: input.target,
              payload: input.payload,
            },
            input.dueAt,
          ).pipe(
            Effect.mapError((cause) =>
              journalRefusal(
                "invalid_entry",
                "The person's command could not be queued with its requested entry.",
                cause,
              ),
            ),
          )
          return yield* Effect.void
        }),
    })
    return { replayed: recorded.status === "replayed" }
  }).pipe(
    Effect.mapError(personCommandError("The command could not be recorded.")),
  )
}

export function deliverPersonCommands<
  E,
  R,
  DE = never,
  DR = never,
  AE = never,
  AR = never,
>(input: {
  readonly kind: string
  readonly commandId?: string | undefined
  readonly address: (
    command: OutboxCommand,
  ) => Effect.Effect<PersonCommandAddress, E, R>
  readonly authority?: (
    command: OutboxCommand,
  ) => Effect.Effect<Schema.Schema.Type<typeof Schema.JsonObject>, AE, AR>
  readonly afterDelivered?: (input: {
    readonly command: OutboxCommand
    readonly person: ContextIdentityRef
    readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
  }) => Effect.Effect<void, DE, DR>
  readonly withSourceLock?: <LE, LR>(
    command: OutboxCommand,
    commit: Effect.Effect<void, LE, LR>,
  ) => Effect.Effect<void, LE, LR>
  readonly refused?: (
    command: OutboxCommand,
    message: string,
    refusedBy: "access" | "command",
  ) => Effect.Effect<
    {
      readonly person: ContextIdentityRef
      readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
    },
    E,
    R
  >
}) {
  const refusedResult = input.refused
  return Effect.gen(function* () {
    const relay = yield* JournalCommandRelay
    const journal = yield* Journal
    const spaceRepository = yield* SpaceRepository
    const context = withoutSqliteTransaction(
      yield* Effect.context<
        | FleetFactRepository
        | LocalComputerIdentity
        | ContextIdentityPersistenceRepository
        | R
        | DR
        | AR
      >(),
      yield* SqliteGatewayDatabase,
    )
    return yield* dispatchOutbox({
      kind: input.kind,
      commandId: input.commandId,
      withSourceLock: input.withSourceLock,
      deliver: (command, delivery) =>
        Effect.gen(function* () {
          const address = yield* input.address(command)
          if (command.sourceTaskId !== null)
            return yield* new PersonCommandError({
              message: "A person's command has no source Task.",
            })
          const local = yield* (yield* LocalComputerIdentity).current()
          const route =
            "holder" in address
              ? {
                  kind:
                    address.holder.computerId === local.computerId
                      ? ("local" as const)
                      : ("remote" as const),
                  computer: address.holder,
                }
              : yield* taskSeatRoute(address)
          const target = !("spaceId" in address)
            ? {
                owner:
                  "collective" in address ? address.collective : address.person,
                computer: route.computer,
                spaceId: null,
                subject: command.target,
              }
            : {
                owner:
                  "owner" in address && address.owner !== undefined
                    ? address.owner
                    : yield* spaceRepository.loadSpaceOwner(address.spaceId),
                computer: route.computer,
                spaceId: address.spaceId,
                subject: command.target,
              }
          if (route.kind === "remote")
            yield* (yield* OutboxDeliveryAddress)(route.computer.computerId)
          const deliverWhole = Effect.gen(function* () {
            const authority =
              input.authority === undefined
                ? undefined
                : yield* input.authority(command)
            return yield* relay.deliver({
              command,
              sourceOwner: address.person,
              target,
              ...(authority === undefined ? {} : { authority }),
            })
          })
          const delivered =
            route.kind === "local"
              ? yield* relay.receiveLocal({
                  command,
                  sourceOwner: address.person,
                  target,
                })
              : !delivery.triedBefore
                ? yield* deliverWhole
                : yield* relay
                    .deliver({
                      command: { ...command, payload: {} },
                      phase: "inspect",
                      sourceOwner: address.person,
                      target,
                    })
                    .pipe(
                      Effect.catchIf(
                        (error) =>
                          error.code !== "identity_conflict" &&
                          error.code !== "refused" &&
                          error.code !== "unauthorized",
                        () => deliverWhole,
                      ),
                    )
          return {
            person: address.person,
            outcomeEntryId: delivered.entryId,
            outcomeHeld: delivered.outcomeHeld,
            result: yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
              delivered.result,
            ),
          }
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            personCommandError(
              "The command awaits the computer that holds it.",
            ),
          ),
        ),
      ...(refusedResult === undefined
        ? {}
        : {
            finalRefusal: ({ cause, command, firstAttemptAt }) =>
              Effect.gen(function* () {
                const ending = finalRelayRefusal(cause, firstAttemptAt, {
                  now: yield* Clock.currentTimeMillis,
                })
                if (Option.isNone(ending)) return Option.none()
                const ended = yield* refusedResult(
                  command,
                  yield* refusalWording(ending.value, command, spaceRepository),
                  refusedForTheCommand(ending.value) ? "command" : "access",
                )
                yield* Effect.logInfo(
                  "The computer that holds a person's command refused it for good, so its wait ends with that refusal.",
                  { commandId: command.commandId, reason: ending.value },
                )
                return Option.some({
                  person: ended.person,
                  outcomeEntryId: command.sourceEntryId,
                  outcomeHeld: false,
                  result: ended.result,
                })
              }).pipe(
                Effect.provide(context),
                Effect.mapError(
                  personCommandError(
                    "The command's refusal could not be read.",
                  ),
                ),
              ),
          }),
      recordOutcome: (command, outcome) =>
        Effect.gen(function* () {
          const value = yield* personCommandDeliveredKind.encode({
            commandId: command.commandId,
            sourceEntryId: command.sourceEntryId,
            target: command.target,
            outcomeEntryId: outcome.outcomeEntryId,
            ...(outcome.outcomeHeld ? {} : { result: outcome.result }),
          })
          yield* journal.commit({
            owner: outcome.person,
            kind: personCommandDeliveredKind.kind,
            subject: command.commandId,
            idempotencyKey: command.commandId,
            input: value,
            author: { kind: "runtime", for: outcome.person },
            decide: Effect.succeed([
              {
                kind: personCommandDeliveredKind,
                value,
                changes: [],
                causes: [],
                content: [],
              },
            ]),
          })
          if (input.afterDelivered !== undefined)
            yield* input.afterDelivered({
              command,
              person: outcome.person,
              result: outcome.result,
            })
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            personCommandError("The command's outcome could not be recorded."),
          ),
        ),
    })
  })
}

const UNACCEPTED_ENDS_AFTER_MS = 30_000

function relayRefusalIn(cause: unknown) {
  const seen = new Set<object>()
  let link: unknown = cause
  while (Predicate.isObject(link) && !seen.has(link)) {
    if (
      link instanceof JournalCommandRelayError &&
      (link.code === "refused" || link.code === "unauthorized")
    )
      return Option.some(link)
    seen.add(link)
    link = Predicate.hasProperty(link, "cause") ? link.cause : undefined
  }
  return Option.none<JournalCommandRelayError>()
}

function finalRelayRefusal(
  cause: unknown,
  firstAttemptAt: string,
  clock: { readonly now: number },
) {
  return relayRefusalIn(cause).pipe(
    Option.filter(
      (refusal) =>
        refusal.code === "refused" ||
        clock.now - Date.parse(firstAttemptAt) >= UNACCEPTED_ENDS_AFTER_MS,
    ),
  )
}

const SpaceOfCommandSchema = Schema.Struct({ spaceId: Schema.NonEmptyString })

function spaceOwnerName(
  command: OutboxCommand,
  spaceRepository: SpaceRepository["Service"],
) {
  return Effect.gen(function* () {
    const space = Schema.decodeUnknownOption(SpaceOfCommandSchema)(
      command.payload,
    )
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    if (Option.isNone(space) || Option.isNone(rules)) return undefined
    const owner = yield* spaceRepository.loadSpaceOwner(space.value.spaceId)
    if (owner.kind !== "context_identity") return undefined
    return yield* rules.value
      .current(accountSpaceIdOf({ contextIdentityId: owner.contextIdentityId }))
      .pipe(
        Effect.map((view) => view.file.person?.name ?? undefined),
        Effect.orElseSucceed(() => undefined),
      )
  }).pipe(Effect.orElseSucceed(() => undefined))
}

function refusedForTheCommand(refusal: JournalCommandRelayError) {
  return (
    refusal.code === "refused" && refusal.refusal !== "member_access_revoked"
  )
}

function refusalWording(
  refusal: JournalCommandRelayError,
  command: OutboxCommand,
  spaceRepository: SpaceRepository["Service"],
) {
  if (refusedForTheCommand(refusal))
    return Effect.succeed(holderRefusalSentence(refusal.message))
  return refusal.code === "refused"
    ? spaceOwnerName(command, spaceRepository).pipe(
        Effect.map(accessRevokedSentence),
      )
    : Effect.succeed(notAcceptingSentence(refusal.computerName))
}

const AUTHOR_CERTIFIED_WAIT_MILLIS = 30_000
const AUTHOR_CERTIFIED_TABLES = [
  "outer_context_identities",
  "outer_fleet_facts",
]

export const untilAuthorCertified = <A, E extends Error, R>(
  recording: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | SqliteGatewayDatabase> =>
  Effect.gen(function* () {
    if (Option.isSome(yield* SqliteTransactionContext)) return yield* recording
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const written = yield* watchTableWrites(
          yield* SqliteGatewayDatabase,
          AUTHOR_CERTIFIED_TABLES,
        )
        const deadline =
          (yield* Clock.currentTimeMillis) + AUTHOR_CERTIFIED_WAIT_MILLIS
        while (true) {
          const recorded = yield* Effect.result(recording)
          if (recorded._tag === "Success") return recorded.success
          const left = deadline - (yield* Clock.currentTimeMillis)
          if (
            left <= 0 ||
            !causedByCode(recorded.failure, "certificate_pending")
          )
            return yield* Effect.fail(recorded.failure)
          yield* written.wait(left)
        }
      }),
    )
  })

const HOLDER_ANSWER_WAIT = Duration.seconds(3)

function holderAway(holder: string | undefined) {
  return Effect.gen(function* () {
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    if (holder === undefined || Option.isNone(availability)) return false
    const away = yield* availability.value.away([holder])
    const unreached = yield* availability.value.unreachedAmong([holder])
    return away.has(holder) || unreached.has(holder)
  })
}

export function relayPersonCommand<
  E extends Error,
  R,
  DeliverError,
  DeliverRequirement,
>(input: {
  readonly queue: Effect.Effect<string, E, R>
  readonly deliver: (
    commandId: string,
  ) => Effect.Effect<number, DeliverError, DeliverRequirement>
  readonly person: ContextIdentityRef
  readonly holder?: string
  readonly answerWait?: Duration.Duration
}) {
  return Effect.gen(function* () {
    const commandId = yield* untilAuthorCertified(input.queue)
    if (!(yield* holderAway(input.holder))) {
      const delivering = yield* input.deliver(commandId).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The command is recorded and awaits the computer that holds its Task.",
            { commandId, cause },
          ),
        ),
        Effect.forkDetach,
      )
      yield* Fiber.join(delivering).pipe(
        Effect.timeoutOption(input.answerWait ?? HOLDER_ANSWER_WAIT),
      )
    }
    const decided = yield* readPersonCommandDecision({
      person: input.person,
      commandId,
    }).pipe(
      Effect.mapError(
        personCommandError("The command's delivery could not be read."),
      ),
    )
    return { commandId, decided }
  })
}
