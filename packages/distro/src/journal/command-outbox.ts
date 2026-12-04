import {
  PEER_CALL_UNKNOWN,
  PEER_FIELDS_UNKNOWN,
} from "@outer/gate/contracts/computer-pairing"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, asc, eq, gt, isNotNull, lte, min, ne, or, sql } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Option,
  Predicate,
  Queue,
  Schema,
} from "effect"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  peerProtocolRefusedInCause,
  peerRefused,
} from "#outer/fleet/peer-protocol"
import {
  type OutboxCommand,
  OutboxCommandSchema,
} from "@outer/gate/contracts/journal-command"

const COMMAND_OUTBOX_BACKOFF_CEILING_MS = 600_000

export const COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE = "9999-12-31T23:59:59.999Z"
const COMMAND_OUTBOX_WAITS_FOR_ITS_COMPUTER = "9999-12-31T23:59:59.998Z"
export const COMMAND_OUTBOX_WAITS_FOR_AN_UPDATE = "9999-12-31T23:59:59.996Z"
const COMMAND_OUTBOX_WAITS_FOR_SEAT_CHANGE = "9999-12-31T23:59:59.997Z"
const COMMAND_OUTBOX_DEFERRED =
  "Deferred: its target could not take it yet; a wake by id delivers it at once."

type CommandDeliveryPoint = "delivering" | "admitted" | "delivered"

export class CommandDeliveryFaultProbe extends Context.Service<
  CommandDeliveryFaultProbe,
  {
    readonly at: (
      point: CommandDeliveryPoint,
      command: OutboxCommand,
    ) => Effect.Effect<void, Error>
  }
>()("@outer/distro/CommandDeliveryFaultProbe") {}

export class CommandOutboxError extends Data.TaggedError("CommandOutboxError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

function failureText(cause: unknown) {
  const messages: Array<string> = []
  let current = cause
  while (messages.length < 8 && Predicate.hasProperty(current, "message")) {
    if (
      Predicate.isString(current.message) &&
      current.message.length > 0 &&
      !messages.includes(current.message)
    )
      messages.push(current.message)
    if (!Predicate.hasProperty(current, "cause")) break
    current = current.cause
  }
  return messages.length === 0
    ? String(cause)
    : messages.reduce((said, next) =>
        /[.!?]$/u.test(said) ? `${said} ${next}` : `${said}: ${next}`,
      )
}

const failure = (cause: unknown) =>
  new CommandOutboxError({
    message: "The command outbox operation failed.",
    cause,
  })

type DeliveryInFlight = {
  readonly done: Deferred.Deferred<void>
  readonly ended: Deferred.Deferred<string>
  readonly target: string
  addressedTo: string | undefined
}

const inFlightByStore = new WeakMap<
  SqliteGatewayDatabaseService,
  Map<string, DeliveryInFlight>
>()

function deliveriesInFlight(database: SqliteGatewayDatabaseService) {
  const known = inFlightByStore.get(database)
  if (known !== undefined) return known
  const made = new Map<string, DeliveryInFlight>()
  inFlightByStore.set(database, made)
  return made
}

export class OutboxDeliveryEnded extends Data.TaggedError(
  "OutboxDeliveryEnded",
)<{
  readonly message: string
}> {}

export const OutboxDeliveryAddress = Context.Reference<
  (computerId: string) => Effect.Effect<void>
>("@outer/distro/OutboxDeliveryAddress", {
  defaultValue: () => () => Effect.void,
})

export function endDeliveriesTo(
  database: SqliteGatewayDatabaseService,
  input: { readonly computerId: string; readonly why: string },
) {
  return Effect.gen(function* () {
    const ended: Array<string> = []
    for (const [commandId, delivery] of deliveriesInFlight(database))
      if (
        delivery.addressedTo === input.computerId &&
        (yield* Deferred.succeed(delivery.ended, input.why))
      )
        ended.push(commandId)
    if (ended.length > 0)
      yield* Effect.logInfo(
        "The commands on their way to a computer this computer took Tasks over from are tried again now, at the Tasks' new holder.",
        { computerId: input.computerId, commandIds: ended },
      )
    return ended.length
  })
}

export function deliveryTargetsInFlight(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.sync(
    () =>
      new Set(
        [...deliveriesInFlight(database).values()].flatMap((delivery) =>
          delivery.addressedTo === undefined ? [] : [delivery.target],
        ),
      ),
  )
}

export function endDeliveriesToFormerHolders(
  database: SqliteGatewayDatabaseService,
  seated: ReadonlyMap<string, ReadonlySet<string>>,
) {
  return Effect.gen(function* () {
    const ended: Array<string> = []
    for (const [commandId, delivery] of deliveriesInFlight(database)) {
      const authors = seated.get(delivery.target)
      if (
        authors !== undefined &&
        delivery.addressedTo !== undefined &&
        !authors.has(delivery.addressedTo) &&
        (yield* Deferred.succeed(
          delivery.ended,
          "Another computer recorded this command's Task's seat while the command was on its way, so it is tried again at the Task's holder now.",
        ))
      )
        ended.push(commandId)
    }
    if (ended.length > 0)
      yield* Effect.logInfo(
        "The commands on their way to a computer whose Task another computer took over or moved are tried again now, at the Tasks' holders.",
        { commandIds: ended },
      )
    return ended.length
  })
}

export const OutboxKindsThisPass = Context.Reference<ReadonlyMap<
  string,
  string
> | null>("@outer/distro/OutboxKindsThisPass", { defaultValue: () => null })

export function queuedOutboxKinds(database: SqliteGatewayDatabaseService) {
  return database.db
    .select({
      kind: outerCommandOutbox.kind,
      earliest: min(outerCommandOutbox.nextAttemptAt),
    })
    .from(outerCommandOutbox)
    .groupBy(outerCommandOutbox.kind)
    .all()
    .pipe(
      Effect.map(
        (kinds) =>
          new Map(kinds.map((queued) => [queued.kind, queued.earliest ?? ""])),
      ),
      Effect.mapError(failure),
    )
}

export function loadOutboxCommand(
  database: SqliteGatewayDatabaseService,
  commandId: string,
) {
  return Effect.gen(function* () {
    const row = yield* database.db
      .select()
      .from(outerCommandOutbox)
      .where(eq(outerCommandOutbox.commandId, commandId))
      .get()
    if (row === undefined) return null
    return yield* Schema.decodeUnknownEffect(OutboxCommandSchema)({
      ...row,
      payload: yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.JsonObject),
      )(row.payloadJson),
    })
  }).pipe(Effect.mapError(failure))
}

export function queuedOutboxCommands(
  database: SqliteGatewayDatabaseService,
  input: { readonly kind: string; readonly target?: string },
) {
  return Effect.gen(function* () {
    const queued = yield* OutboxKindsThisPass
    if (queued !== null && !queued.has(input.kind)) return []
    const rows = yield* database.db
      .select()
      .from(outerCommandOutbox)
      .where(
        and(
          eq(outerCommandOutbox.kind, input.kind),
          input.target === undefined
            ? undefined
            : eq(outerCommandOutbox.target, input.target),
        ),
      )
      .orderBy(
        asc(outerCommandOutbox.createdAt),
        asc(outerCommandOutbox.commandId),
      )
      .all()
    return yield* Effect.forEach(rows, (row) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        row.payloadJson,
      ).pipe(
        Effect.flatMap((payload) =>
          Schema.decodeUnknownEffect(OutboxCommandSchema)({ ...row, payload }),
        ),
      ),
    )
  }).pipe(Effect.mapError(failure))
}

export function untriedOutboxSources(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly kind: string
    readonly target: string
    readonly sources: ReadonlyArray<string>
  },
) {
  if (input.sources.length === 0)
    return Effect.succeed<ReadonlySet<string>>(new Set())
  const awaited = new Set(input.sources)
  return database.db
    .select({ sourceTaskId: outerCommandOutbox.sourceTaskId })
    .from(outerCommandOutbox)
    .where(
      and(
        eq(outerCommandOutbox.kind, input.kind),
        eq(outerCommandOutbox.target, input.target),
        eq(outerCommandOutbox.attempts, 0),
      ),
    )
    .all()
    .pipe(
      Effect.map(
        (rows): ReadonlySet<string> =>
          new Set(
            rows.flatMap((row) =>
              row.sourceTaskId !== null && awaited.has(row.sourceTaskId)
                ? [row.sourceTaskId]
                : [],
            ),
          ),
      ),
      Effect.mapError(failure),
    )
}

const enqueuedListeners = new WeakMap<object, Set<() => void>>()

function onCommandEnqueued(
  database: SqliteGatewayDatabaseService,
  listener: () => void,
) {
  const listeners = enqueuedListeners.get(database.db) ?? new Set<() => void>()
  listeners.add(listener)
  enqueuedListeners.set(database.db, listeners)
  return () => {
    listeners.delete(listener)
  }
}

const announceEnqueued = (database: SqliteGatewayDatabaseService) =>
  Effect.sync(() => {
    for (const listener of enqueuedListeners.get(database.db) ?? []) listener()
  })

export function enqueueCommand(
  database: SqliteGatewayDatabaseService,
  command: OutboxCommand,
  dueAt?: string,
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const checked =
        yield* Schema.decodeUnknownEffect(OutboxCommandSchema)(command)
      const prior = yield* database.db
        .select()
        .from(outerCommandOutbox)
        .where(eq(outerCommandOutbox.commandId, checked.commandId))
        .get()
      const payloadJson = canonicalJson(checked.payload)
      if (prior !== undefined) {
        if (
          prior.kind !== checked.kind ||
          prior.sourceEntryId !== checked.sourceEntryId ||
          prior.sourceTaskId !== checked.sourceTaskId ||
          prior.target !== checked.target ||
          prior.payloadJson !== payloadJson
        )
          return yield* new CommandOutboxError({
            message:
              "An outbox command identity cannot name a different command.",
          })
        return yield* Effect.void
      }
      const now = yield* Clock.currentTimeMillis
      const at = new Date(now).toISOString()
      const { payload: _payload, ...address } = checked
      yield* database.db
        .insert(outerCommandOutbox)
        .values({
          ...address,
          payloadJson,
          createdAt: at,
          nextAttemptAt: dueAt !== undefined && dueAt > at ? dueAt : at,
        })
        .run()
      if (dueAt === undefined || dueAt <= at)
        yield* afterSqliteTransactionCommit(
          announceEnqueued(database),
          database,
          "command-enqueued",
        )
      return yield* Effect.void
    }),
    database,
  ).pipe(Effect.mapError(failure))
}

export function withdrawOutboxCommand(
  database: SqliteGatewayDatabaseService,
  commandId: string,
) {
  return database.db
    .delete(outerCommandOutbox)
    .where(eq(outerCommandOutbox.commandId, commandId))
    .returning({ lastError: outerCommandOutbox.lastError })
    .all()
    .pipe(
      Effect.map((rows) => rows[0]?.lastError ?? null),
      Effect.mapError(failure),
    )
}

export function outboxCommandError(
  database: SqliteGatewayDatabaseService,
  commandId: string,
) {
  return database.db
    .select({ lastError: outerCommandOutbox.lastError })
    .from(outerCommandOutbox)
    .where(eq(outerCommandOutbox.commandId, commandId))
    .get()
    .pipe(
      Effect.map((row) => row?.lastError ?? null),
      Effect.mapError(failure),
    )
}

function makeOutboxCommandDue(
  database: SqliteGatewayDatabaseService,
  commandId: string,
) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          eq(outerCommandOutbox.commandId, commandId),
          gt(outerCommandOutbox.nextAttemptAt, at),
          or(
            eq(outerCommandOutbox.attempts, 0),
            isNotNull(outerCommandOutbox.lastError),
          ),
        ),
      )
      .run()
  }).pipe(Effect.mapError(failure))
}

export function makeOutboxKindDue(
  database: SqliteGatewayDatabaseService,
  kind: string,
) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          eq(outerCommandOutbox.kind, kind),
          gt(outerCommandOutbox.nextAttemptAt, at),
          or(
            eq(outerCommandOutbox.attempts, 0),
            isNotNull(outerCommandOutbox.lastError),
          ),
        ),
      )
      .run()
  }).pipe(Effect.mapError(failure))
}

export function makeOutboxTargetDue(
  database: SqliteGatewayDatabaseService,
  target: string,
) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          eq(outerCommandOutbox.target, target),
          gt(outerCommandOutbox.nextAttemptAt, at),
          or(
            eq(outerCommandOutbox.attempts, 0),
            isNotNull(outerCommandOutbox.lastError),
          ),
        ),
      )
      .run()
  }).pipe(Effect.mapError(failure))
}

const IDENTITY_CONFLICT = "identity_conflict"

function identityConflictInCause(cause: unknown, depth = 0): boolean {
  if (depth > 8 || !Predicate.isObject(cause)) return false
  return "code" in cause && cause.code === IDENTITY_CONFLICT
    ? true
    : identityConflictInCause(cause["cause"], depth + 1)
}

function relayCodeInCause(cause: unknown, code: string, depth = 0): boolean {
  if (depth > 12 || !Predicate.isObject(cause)) return false
  return "_tag" in cause &&
    cause._tag === "JournalCommandRelayError" &&
    "code" in cause &&
    cause.code === code
    ? true
    : relayCodeInCause(cause["cause"], code, depth + 1)
}

function waitingForSomething(cause: unknown) {
  if (relayCodeInCause(cause, "refused"))
    return Option.some({
      until: COMMAND_OUTBOX_WAITS_FOR_ITS_COMPUTER,
      logged:
        "A command's target refused it for good, and this kind of command has no ending for a refusal, so it is not tried on a timer again: it is tried when a paired computer comes back, when this computer hears its paired computers again or when a Task's seat moves.",
    })
  if (relayCodeInCause(cause, PEER_FIELDS_UNKNOWN))
    return Option.some({
      until: COMMAND_OUTBOX_WAITS_FOR_AN_UPDATE,
      logged:
        "A command's target runs an Outer that does not know a field of this command yet and refused it by name, so it is not tried on a timer again: it is tried when that computer comes back, as it does after an update, or when this computer hears its paired computers again.",
    })
  if (relayCodeInCause(cause, PEER_CALL_UNKNOWN))
    return Option.some({
      until: COMMAND_OUTBOX_WAITS_FOR_AN_UPDATE,
      logged:
        "A command's target runs an Outer that does not know this kind of command yet, so it is not tried on a timer again: it is tried when that computer comes back, as it does after an update, or when this computer hears its paired computers again.",
    })
  if (relayCodeInCause(cause, "seat_disagreement"))
    return Option.some({
      until: COMMAND_OUTBOX_WAITS_FOR_SEAT_CHANGE,
      logged:
        "A command's target believes this computer holds the command's Task, as this computer believes the target does, so it is not tried on a timer again: it is tried when the Task's seat records change, or when a paired computer comes back.",
    })
  return Option.none<{ readonly until: string; readonly logged: string }>()
}

export function makeFailedOutboxDue(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          isNotNull(outerCommandOutbox.lastError),
          gt(outerCommandOutbox.nextAttemptAt, at),
          ne(
            outerCommandOutbox.nextAttemptAt,
            COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE,
          ),
        ),
      )
      .run()
  }).pipe(Effect.mapError(failure))
}

export function commandsForMovedSeatsTriedAgain(
  database: SqliteGatewayDatabaseService,
) {
  return makeFailedOutboxDue(database).pipe(
    Effect.andThen(
      Effect.logInfo(
        "A Task's seat moved to another computer or arrived here; the commands that waited for a holder are tried again now.",
      ),
    ),
    Effect.catch((cause) =>
      Effect.logInfo(
        "The commands that waited for a Task's seat to move are tried again at their own time.",
        { cause },
      ),
    ),
  )
}

export function makeParkedOutboxTargetDue(
  database: SqliteGatewayDatabaseService,
  input: { readonly kind: string; readonly target: string },
) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          eq(
            outerCommandOutbox.nextAttemptAt,
            COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE,
          ),
          eq(outerCommandOutbox.kind, input.kind),
          eq(outerCommandOutbox.target, input.target),
          isNotNull(outerCommandOutbox.lastError),
        ),
      )
      .run()
  }).pipe(Effect.mapError(failure))
}

type OutboxDelivery = { readonly triedBefore: boolean }

export function dispatchOutbox<E, R, Outcome>(input: {
  readonly kind: string
  readonly commandId?: string | undefined
  readonly deliver: (
    command: OutboxCommand,
    delivery: OutboxDelivery,
  ) => Effect.Effect<Outcome, E, R>
  readonly recordOutcome: (
    command: OutboxCommand,
    outcome: Outcome,
  ) => Effect.Effect<void, E, R>
  readonly isDelivered?: (outcome: Outcome) => boolean
  readonly heldUntilMadeDue?: (outcome: Outcome) => boolean
  readonly holdStillStands?: (
    command: OutboxCommand,
  ) => Effect.Effect<boolean, E, R>
  readonly describeFailure?: (
    cause: unknown,
    commandId: string,
    taskId: string | null,
  ) => string
  readonly withSourceLock?:
    | ((
        command: OutboxCommand,
        commit: Effect.Effect<void, E | CommandOutboxError, NoInfer<R>>,
      ) => Effect.Effect<void, E | CommandOutboxError, NoInfer<R>>)
    | undefined
  readonly waitsUntilMadeDue?: (cause: unknown) => boolean
  readonly finalRefusal?: (input: {
    readonly cause: unknown
    readonly command: OutboxCommand
    readonly firstAttemptAt: string
  }) => Effect.Effect<Option.Option<Outcome>, E, R>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const probe = yield* Effect.serviceOption(CommandDeliveryFaultProbe)
    const fault = (point: "delivering" | "delivered", command: OutboxCommand) =>
      Option.isSome(probe) ? probe.value.at(point, command) : Effect.void
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const queued = yield* OutboxKindsThisPass
    if (
      input.commandId === undefined &&
      queued !== null &&
      (queued.get(input.kind) ?? COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE) > at
    )
      return 0
    const due = yield* database.db
      .select()
      .from(outerCommandOutbox)
      .where(
        and(
          eq(outerCommandOutbox.kind, input.kind),
          input.commandId === undefined
            ? lte(outerCommandOutbox.nextAttemptAt, at)
            : eq(outerCommandOutbox.commandId, input.commandId),
        ),
      )
      .orderBy(
        asc(outerCommandOutbox.nextAttemptAt),
        asc(outerCommandOutbox.commandId),
      )
      .limit(128)
      .all()
    const inFlight = deliveriesInFlight(database)
    const settle = (command: OutboxCommand, outcome: Outcome) => {
      const commit = withSqliteTransaction(
        Effect.gen(function* () {
          yield* input.recordOutcome(command, outcome)
          yield* database.db
            .delete(outerCommandOutbox)
            .where(eq(outerCommandOutbox.commandId, command.commandId))
            .run()
        }),
        database,
      ).pipe(Effect.mapError(failure))
      return input.withSourceLock === undefined
        ? commit
        : input.withSourceLock(command, commit)
    }
    const endWithRefusal = (
      cause: unknown,
      row: typeof outerCommandOutbox.$inferSelect,
      finalRefusal: NonNullable<typeof input.finalRefusal>,
    ) =>
      Effect.gen(function* () {
        const command = yield* Schema.decodeUnknownEffect(OutboxCommandSchema)({
          ...row,
          payload: yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.JsonObject),
          )(row.payloadJson),
        })
        const outcome = yield* finalRefusal({
          cause,
          command,
          firstAttemptAt: row.firstAttemptAt ?? at,
        })
        if (Option.isNone(outcome)) return false
        yield* settle(command, outcome.value)
        return true
      }).pipe(
        Effect.catch((failed) =>
          Effect.logWarning(
            "A command its target refused for good could not be ended with that refusal; it is tried again.",
            { commandId: row.commandId, cause: failed },
          ).pipe(Effect.as(false)),
        ),
      )
    let delivered = 0
    for (const listed of due) {
      let waited = false
      for (;;) {
        const running = inFlight.get(listed.commandId)
        if (running === undefined) break
        if (input.commandId === undefined) break
        waited = true
        yield* Deferred.await(running.done)
      }
      if (inFlight.has(listed.commandId)) continue
      const row = waited
        ? (yield* database.db
            .select()
            .from(outerCommandOutbox)
            .where(eq(outerCommandOutbox.commandId, listed.commandId))
            .limit(1)
            .all())[0]
        : listed
      if (row === undefined) continue
      const delivering: DeliveryInFlight = {
        done: Deferred.makeUnsafe<void>(),
        ended: Deferred.makeUnsafe<string>(),
        target: row.target,
        addressedTo: undefined,
      }
      inFlight.set(row.commandId, delivering)
      yield* Effect.gen(function* () {
        const command = yield* Schema.decodeUnknownEffect(OutboxCommandSchema)({
          ...row,
          payload: yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.JsonObject),
          )(row.payloadJson),
        })
        const claimedAt = yield* Clock.currentTimeMillis
        const nextAttemptAt = new Date(
          claimedAt +
            Math.min(
              COMMAND_OUTBOX_BACKOFF_CEILING_MS,
              250 * 2 ** Math.min(row.attempts, 12),
            ),
        ).toISOString()
        const claimed = yield* database.db
          .update(outerCommandOutbox)
          .set({
            attempts: sql`${outerCommandOutbox.attempts} + 1`,
            nextAttemptAt,
            firstAttemptAt: row.firstAttemptAt ?? at,
            lastError: null,
          })
          .where(
            and(
              eq(outerCommandOutbox.commandId, row.commandId),
              eq(outerCommandOutbox.attempts, row.attempts),
              or(
                eq(outerCommandOutbox.attempts, 0),
                isNotNull(outerCommandOutbox.lastError),
                lte(
                  outerCommandOutbox.nextAttemptAt,
                  new Date(claimedAt).toISOString(),
                ),
              ),
            ),
          )
          .returning({ commandId: outerCommandOutbox.commandId })
          .all()
        if (claimed.length === 0) return
        yield* fault("delivering", command)
        const outcome = yield* Effect.raceFirst(
          input.deliver(command, { triedBefore: row.attempts > 0 }).pipe(
            Effect.provideService(OutboxDeliveryAddress, (computerId) =>
              Effect.sync(() => {
                delivering.addressedTo = computerId
              }),
            ),
          ),
          Deferred.await(delivering.ended).pipe(
            Effect.flatMap((why) =>
              Effect.fail(new OutboxDeliveryEnded({ message: why })),
            ),
          ),
        )
        if (input.isDelivered?.(outcome) === false) {
          const held = input.heldUntilMadeDue?.(outcome) === true
          yield* database.db
            .update(outerCommandOutbox)
            .set({
              lastError: COMMAND_OUTBOX_DEFERRED,
              ...(held
                ? { nextAttemptAt: COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE }
                : {}),
            })
            .where(eq(outerCommandOutbox.commandId, command.commandId))
            .run()
          if (!held || input.holdStillStands === undefined) return
          const holdStands = yield* input.holdStillStands(command).pipe(
            Effect.tapCause(() =>
              database.db
                .update(outerCommandOutbox)
                .set({ nextAttemptAt })
                .where(eq(outerCommandOutbox.commandId, command.commandId))
                .run(),
            ),
            Effect.catchDefect((defect) =>
              database.db
                .update(outerCommandOutbox)
                .set({ lastError: failureText(defect) })
                .where(eq(outerCommandOutbox.commandId, command.commandId))
                .run()
                .pipe(
                  Effect.andThen(
                    Effect.logWarning(
                      "A held command's hold could not be read again",
                      { commandId: command.commandId, defect },
                    ),
                  ),
                  Effect.as(true),
                ),
            ),
          )
          if (!holdStands)
            yield* makeOutboxCommandDue(database, command.commandId)
          return
        }
        yield* fault("delivered", command)
        yield* settle(command, outcome)
        delivered += 1
      }).pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            const ended =
              input.finalRefusal === undefined
                ? false
                : yield* endWithRefusal(cause, row, input.finalRefusal)
            if (ended) {
              delivered += 1
              return yield* Effect.void
            }
            const refused = peerProtocolRefusedInCause(cause)
            const conflicts = identityConflictInCause(cause)
            const endedOnItsWay = cause instanceof OutboxDeliveryEnded
            const waits = waitingForSomething(cause)
            const lastError = Option.isSome(refused)
              ? refused.value.message
              : (input.describeFailure?.(
                  cause,
                  row.commandId,
                  row.sourceTaskId,
                ) ?? failureText(cause))
            yield* conflicts
              ? withdrawOutboxCommand(database, row.commandId)
              : database.db
                  .update(outerCommandOutbox)
                  .set({
                    lastError,
                    ...(endedOnItsWay
                      ? {
                          nextAttemptAt: new Date(
                            yield* Clock.currentTimeMillis,
                          ).toISOString(),
                        }
                      : (Option.isSome(refused) &&
                            peerRefused(
                              database,
                              refused.value.refusal.answering.computerId,
                            )) ||
                          input.waitsUntilMadeDue?.(cause) === true
                        ? { nextAttemptAt: COMMAND_OUTBOX_WAITS_UNTIL_MADE_DUE }
                        : Option.isSome(waits)
                          ? { nextAttemptAt: waits.value.until }
                          : {}),
                  })
                  .where(eq(outerCommandOutbox.commandId, row.commandId))
                  .run()
                  .pipe(Effect.mapError(failure))
            if (
              !conflicts &&
              Option.isSome(waits) &&
              row.lastError !== lastError
            )
              yield* Effect.logWarning(waits.value.logged, {
                commandId: row.commandId,
                kind: row.kind,
                target: row.target,
                reason: lastError,
              })
            const tries = row.attempts + 1
            return yield* input.commandId !== undefined
              ? Effect.fail(failure(cause))
              : conflicts
                ? Effect.logWarning(
                    "A command's target already holds a different command under the same identity and keeps its first outcome, so this one can never be taken and leaves the outbox.",
                    { commandId: row.commandId, kind: row.kind, cause },
                  )
                : (tries & (tries - 1)) === 0
                  ? Effect.logWarning(
                      `Command delivery remains pending after ${tries} tries; it is tried again later and later, up to every ${COMMAND_OUTBOX_BACKOFF_CEILING_MS / 60_000} minutes, and at once when its computer comes back.`,
                      { commandId: row.commandId, cause },
                    )
                  : Effect.void
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (inFlight.get(row.commandId) === delivering)
              inFlight.delete(row.commandId)
            Deferred.doneUnsafe(delivering.done, Effect.void)
          }),
        ),
      )
    }
    return delivered
  }).pipe(Effect.mapError(failure))
}

export const commandsEnqueued = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const signal = yield* Queue.sliding<void>(1)
    const stop = onCommandEnqueued(database, () => {
      Queue.offerUnsafe(signal, undefined)
    })
    yield* Effect.addFinalizer(() => Effect.sync(stop))
    return Queue.take(signal)
  })
