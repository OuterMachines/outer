import {
  type FleetFactScope,
  FleetFactScopeSchema,
  fleetFactScopeOwner,
} from "@outer/gate/contracts/fleet-fact"
import { type FleetOwnerMovedHead } from "@outer/gate/contracts/fleet-fact-sync"
import { FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-computer-author-law-binding"
import {
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-seat"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Option,
  PubSub,
  Ref,
  Schema,
} from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import type { FleetFactAdmissionInput } from "#outer/fleet/fact-repository"

export type FleetChange =
  | "local"
  | "local-unnamed"
  | "renewed"
  | "renewals-due"
  | "designated"
  | "pulled"
  | "pulled-by-name"
  | "pulled-owners"
  | "pulled-records"
  | "renewal-pulled"
  | "peer"
  | "paired"
  | "certified"
  | "head"
  | "pull"
  | "presence"
  | "reachability"
  | "addresses"
  | "renewals-heard"
  | "records-heard"
  | "owners-heard"
  | "owner-members"
  | "attempt"
  | "head-seats-local"
  | "head-seats-pulled"
  | "relayed"
  | "records-wanted"
  | "lead"
  | "member-access"

export type FleetRound = {
  readonly unsettled: boolean
  readonly dueAt: number | null
}

export const FLEET_ROUND_SPACING_MILLIS = 5_000
const FLEET_BURST_SETTLE_MILLIS = 1_000
const FLEET_RETRY_FIRST_MILLIS = 5_000
const FLEET_RETRY_LAST_MILLIS = 20_000

const fleetChangeHubs = new WeakMap<object, PubSub.PubSub<FleetChange>>()

export function openFleetChanges(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = fleetChangeHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<FleetChange>()
    const raced = fleetChangeHubs.get(database.db)
    if (raced !== undefined) return raced
    fleetChangeHubs.set(database.db, hub)
    return hub
  })
}

const LOCAL_CHANGES: ReadonlyArray<FleetChange> = [
  "local",
  "attempt",
  "head-seats-local",
]

const TOLD_IN_FULL: ReadonlyArray<FleetChange> = [
  "certified",
  "designated",
  "paired",
]

type FleetPulledChange = Extract<
  FleetChange,
  "pulled" | "pulled-by-name" | "pulled-owners"
>

export const FleetPulledAs = Context.Reference<FleetPulledChange>(
  "@outer/distro/FleetPulledAs",
  { defaultValue: () => "pulled" },
)

export const FleetPulledFrom = Context.Reference<ReadonlyArray<string>>(
  "@outer/distro/FleetPulledFrom",
  { defaultValue: () => [] },
)

export function pulledByName<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(Effect.provideService(FleetPulledAs, "pulled-by-name"))
}

export function pulledOwnStreams<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(Effect.provideService(FleetPulledAs, "pulled-owners"))
}

const toldInFull = new WeakMap<object, boolean>()

export function announceFleetChange(
  database: SqliteGatewayDatabaseService,
  change: FleetChange,
) {
  return Effect.suspend(() => {
    const hub = fleetChangeHubs.get(database.db)
    if (hub === undefined) return Effect.void
    return afterSqliteTransactionCommit(
      Effect.sync(() => {
        if (TOLD_IN_FULL.includes(change)) toldInFull.set(database.db, true)
      }).pipe(Effect.andThen(PubSub.publish(hub, change)), Effect.asVoid),
      database,
      `fleet-change:${change}`,
    )
  })
}

type RenewedSeats = Map<string, Set<string>>

const renewedUntold = new WeakMap<object, RenewedSeats>()
function addRenewed(
  registry: WeakMap<object, RenewedSeats>,
  database: SqliteGatewayDatabaseService,
  seats: ReadonlyArray<{
    readonly spaceId: string
    readonly recordRefs: ReadonlyArray<string>
  }>,
) {
  const held = registry.get(database.db) ?? new Map<string, Set<string>>()
  for (const { spaceId, recordRefs } of seats) {
    const refs = held.get(spaceId) ?? new Set<string>()
    for (const recordRef of recordRefs) refs.add(recordRef)
    held.set(spaceId, refs)
  }
  registry.set(database.db, held)
}

export function noteSeatRenewedHere(
  database: SqliteGatewayDatabaseService,
  scope: FleetFactScope,
  recordRef: string,
) {
  return afterSqliteTransactionCommit(
    Effect.sync(() => {
      if (scope.kind === "space")
        addRenewed(renewedUntold, database, [
          { spaceId: scope.space.spaceId, recordRefs: [recordRef] },
        ])
      else toldInFull.set(database.db, true)
    }),
    database,
    `fleet-renewed:${canonicalJson(scope)}:${recordRef}`,
  )
}

type FleetMovedHead = {
  readonly recordFamily: string
  readonly streamId: string
  readonly sequence: number
  readonly authorComputerId: string
}

type MovedRecords = Map<
  string,
  {
    readonly recordRefs: Set<string>
    readonly families: Set<string>
    readonly heads: Map<string, FleetMovedHead>
    readonly unheaded: Set<string>
  }
>

const movedUntold = new WeakMap<object, MovedRecords>()
const ownersUntold = new WeakSet<object>()
const ownerHeadsUntold = new WeakMap<object, Map<string, FleetOwnerMovedHead>>()
const ownersUnheaded = new WeakSet<object>()
const AdmittedRecordSchema = Schema.Struct({
  payload: Schema.Struct({
    scope: FleetFactScopeSchema,
    recordFamily: Schema.String,
    recordRef: Schema.String,
  }),
})

const isAdmittedRecord = Schema.is(AdmittedRecordSchema)

const AuthoredStreamSchema = Schema.Struct({
  payload: Schema.Struct({
    author: Schema.Struct({
      computer: Schema.Struct({ computerId: Schema.String }),
    }),
    stream: Schema.Struct({ streamId: Schema.String, sequence: Schema.Int }),
  }),
})

const isAuthoredStream = Schema.is(AuthoredStreamSchema)

const headKey = (head: {
  readonly authorComputerId: string
  readonly streamId: string
}) => `${head.authorComputerId}/${head.streamId}`

function keepHigher(heads: Map<string, FleetMovedHead>, head: FleetMovedHead) {
  const prior = heads.get(headKey(head))
  if (prior === undefined || prior.sequence < head.sequence)
    heads.set(headKey(head), head)
}

const RecordVersionSchema = Schema.Struct({
  payload: Schema.Struct({ recordSchemaVersion: Schema.String }),
})

const hasRecordVersion = Schema.is(RecordVersionSchema)

const TOLD_AT_ONCE_FAMILY = "conversation"
const TOLD_AT_ONCE_KINDS: ReadonlyArray<string> = [
  "task.attempted.v",
  "task.attempt-progressed.v",
  "task.requested.v",
  "task.admitted.v",
  "task.settled.v",
]

function recordsToldAtOnce(envelope: FleetFactAdmissionInput["envelope"]) {
  return (
    isAdmittedRecord(envelope) &&
    hasRecordVersion(envelope) &&
    envelope.payload.scope.kind === "space" &&
    envelope.payload.recordFamily === TOLD_AT_ONCE_FAMILY &&
    TOLD_AT_ONCE_KINDS.some((kind) =>
      envelope.payload.recordSchemaVersion.startsWith(kind),
    )
  )
}

const TASK_PATH_SPACE_FAMILIES: ReadonlyArray<string> = [
  "task",
  "seat",
  "conversation",
  "authoring",
  "usage",
  "retention",
]

const TASK_PATH_OWNER_FAMILIES: ReadonlyArray<string> = [
  "conversation",
  "usage",
]

function bearsOnConvergence(envelope: FleetFactAdmissionInput["envelope"]) {
  if (!isAdmittedRecord(envelope) || !hasRecordVersion(envelope)) return true
  const { scope, recordFamily } = envelope.payload
  if (
    envelope.payload.recordSchemaVersion ===
    FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION
  )
    return false
  return !(
    scope.kind === "space" ? TASK_PATH_SPACE_FAMILIES : TASK_PATH_OWNER_FAMILIES
  ).includes(recordFamily)
}

function bearsOnHeadPlacement(envelope: FleetFactAdmissionInput["envelope"]) {
  return (
    bearsOnConvergence(envelope) ||
    (isAdmittedRecord(envelope) &&
      envelope.payload.recordFamily === "seat" &&
      !envelope.payload.recordRef.startsWith(TASK_RECORD_PREFIX))
  )
}

const convergenceOwed = new WeakSet<object>()

export function convergenceOwedNow(database: SqliteGatewayDatabaseService) {
  return Effect.sync(() => convergenceOwed.has(database.db))
}

export function takeConvergenceOwed(database: SqliteGatewayDatabaseService) {
  return Effect.sync(() => {
    convergenceOwed.delete(database.db)
  })
}

function pulledChange(
  change: FleetPulledChange,
  envelope: FleetFactAdmissionInput["envelope"],
): FleetChange {
  return change === "pulled-by-name" || bearsOnConvergence(envelope)
    ? change
    : "pulled-records"
}

type RelayedUntold = Map<
  string,
  {
    readonly spaceId: string
    readonly authorComputerId: string | null
    readonly tellers: ReadonlyArray<string>
    readonly recordRefs: Set<string>
    readonly families: Set<string>
  }
>

const relayedUntold = new WeakMap<object, RelayedUntold>()

function noteRelayed(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactAdmissionInput["envelope"],
  tellers: ReadonlyArray<string>,
) {
  if (
    tellers.length === 0 ||
    !isAdmittedRecord(envelope) ||
    envelope.payload.scope.kind !== "space"
  )
    return Effect.void
  const spaceId = envelope.payload.scope.space.spaceId
  const { recordFamily, recordRef } = envelope.payload
  const authorComputerId = isAuthoredStream(envelope)
    ? envelope.payload.author.computer.computerId
    : null
  const sortedTellers = [...new Set(tellers)].sort()
  const key = canonicalJson([spaceId, authorComputerId, sortedTellers])
  return afterSqliteTransactionCommit(
    Effect.sync(() => {
      const relayed = relayedUntold.get(database.db) ?? new Map()
      const held = relayed.get(key) ?? {
        spaceId,
        authorComputerId,
        tellers: sortedTellers,
        recordRefs: new Set<string>(),
        families: new Set<string>(),
      }
      held.recordRefs.add(recordRef)
      held.families.add(recordFamily)
      relayed.set(key, held)
      relayedUntold.set(database.db, relayed)
    }).pipe(Effect.andThen(announceFleetChange(database, "relayed"))),
    database,
    `fleet-relayed:${key}:${recordFamily}:${recordRef}`,
  )
}

const pulledLately = new WeakMap<object, Map<string, number>>()

function arrivalKeyOf(scope: FleetFactScope) {
  return scope.kind === "space"
    ? `space:${scope.space.spaceId}`
    : scope.kind === "context"
      ? `person:${scope.context.contextIdentityId}`
      : `collective:${scope.collective.collectiveContextId}`
}

function notePulledHere(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactAdmissionInput["envelope"],
) {
  if (!isAdmittedRecord(envelope)) return Effect.void
  const key = arrivalKeyOf(envelope.payload.scope)
  return afterSqliteTransactionCommit(
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const held = pulledLately.get(database.db) ?? new Map<string, number>()
        held.set(key, now)
        pulledLately.set(database.db, held)
      }),
    ),
    database,
    `fleet-pulled-lately:${key}`,
  )
}

export function lastPulledAt(
  database: SqliteGatewayDatabaseService,
  key: string,
) {
  return Effect.sync(() =>
    Option.fromUndefinedOr(pulledLately.get(database.db)?.get(key)),
  )
}

const RECORDS_WANTED_KEPT_MILLIS = 60_000
const recordsWanted = new WeakMap<object, Map<string, Map<string, number>>>()
const spacesAwaited = new WeakMap<object, Map<string, number>>()

export function awaitingSpace(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const held = spacesAwaited.get(database.db) ?? new Map<string, number>()
      held.set(spaceId, (held.get(spaceId) ?? 0) + 1)
      spacesAwaited.set(database.db, held)
    }),
    () =>
      Effect.sync(() => {
        const held = spacesAwaited.get(database.db)
        const count = held?.get(spaceId) ?? 0
        if (count <= 1) held?.delete(spaceId)
        else held?.set(spaceId, count - 1)
      }),
  )
}

const RootBirthSchema = Schema.Struct({
  payload: Schema.Struct({
    scope: Schema.Struct({
      kind: Schema.Literal("space"),
      space: Schema.Struct({ spaceId: Schema.String }),
    }),
    recordFamily: Schema.Literal("task"),
    payload: Schema.Struct({
      value: Schema.Struct({
        taskId: Schema.String,
        space: Schema.Struct({
          provisionWitness: Schema.Struct({
            declaration: Schema.Struct({ rootId: Schema.String }),
          }),
        }),
      }),
    }),
  }),
})

const isRootBirth = Schema.is(RootBirthSchema)

function wantAwaitedRoot(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactAdmissionInput["envelope"],
) {
  if (!isRootBirth(envelope)) return Effect.void
  const { scope, payload } = envelope.payload
  if (
    payload.value.taskId !==
      payload.value.space.provisionWitness.declaration.rootId ||
    spacesAwaited.get(database.db)?.has(scope.space.spaceId) !== true
  )
    return Effect.void
  return afterSqliteTransactionCommit(
    wantRecordsNow(database, scope.space.spaceId, [payload.value.taskId]),
    database,
    `fleet-root-wanted:${payload.value.taskId}`,
  )
}

export function wantRecordsNow(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
  recordRefs: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (recordRefs.length === 0) return
    const now = yield* Clock.currentTimeMillis
    const wanted =
      recordsWanted.get(database.db) ?? new Map<string, Map<string, number>>()
    const refs = wanted.get(spaceId) ?? new Map<string, number>()
    for (const recordRef of recordRefs) refs.set(recordRef, now)
    wanted.set(spaceId, refs)
    recordsWanted.set(database.db, wanted)
    yield* announceFleetChange(database, "records-wanted")
  })
}

export function recordsWantedNow(database: SqliteGatewayDatabaseService) {
  return Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const wanted = recordsWanted.get(database.db)
      const current: Array<{
        readonly spaceId: string
        readonly recordRef: string
        readonly wantedAt: number
      }> = []
      if (wanted === undefined) return current
      for (const [spaceId, refs] of wanted) {
        for (const [recordRef, wantedAt] of refs)
          if (now - wantedAt >= RECORDS_WANTED_KEPT_MILLIS)
            refs.delete(recordRef)
          else current.push({ spaceId, recordRef, wantedAt })
        if (refs.size === 0) wanted.delete(spaceId)
      }
      return current
    }),
  )
}

export function announcePulledAdmission(
  database: SqliteGatewayDatabaseService,
  change: FleetPulledChange,
  envelope: FleetFactAdmissionInput["envelope"],
) {
  return announceFleetChange(database, pulledChange(change, envelope)).pipe(
    Effect.andThen(notePulledHere(database, envelope)),
    Effect.andThen(
      change === "pulled-by-name"
        ? Effect.void
        : wantAwaitedRoot(database, envelope),
    ),
    Effect.andThen(
      bearsOnHeadPlacement(envelope)
        ? announceFleetChange(database, "head-seats-pulled")
        : Effect.void,
    ),
    Effect.andThen(
      FleetPulledFrom.pipe(
        Effect.flatMap((tellers) => noteRelayed(database, envelope, tellers)),
      ),
    ),
  )
}

export function noteAdmittedHere(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactAdmissionInput["envelope"],
) {
  return Effect.suspend(() => {
    if (bearsOnConvergence(envelope)) convergenceOwed.add(database.db)
    if (bearsOnHeadPlacement(envelope))
      return noteMovedHere(database, envelope).pipe(
        Effect.andThen(announceFleetChange(database, "head-seats-local")),
      )
    return noteMovedHere(database, envelope)
  })
}

function noteMovedHere(
  database: SqliteGatewayDatabaseService,
  envelope: FleetFactAdmissionInput["envelope"],
) {
  return Effect.suspend(() => {
    if (!isAdmittedRecord(envelope))
      return afterSqliteTransactionCommit(
        Effect.sync(() => {
          toldInFull.set(database.db, true)
        }),
        database,
        "fleet-moved:unnamed",
      )
    const { scope, recordFamily, recordRef } = envelope.payload
    const moved = afterSqliteTransactionCommit(
      Effect.sync(() => {
        if (scope.kind !== "space") {
          ownersUntold.add(database.db)
          const owner = fleetFactScopeOwner(scope)
          if (owner === null || !isAuthoredStream(envelope)) {
            ownersUnheaded.add(database.db)
            return
          }
          const heads = ownerHeadsUntold.get(database.db) ?? new Map()
          const head = {
            owner,
            authorComputerId: envelope.payload.author.computer.computerId,
            streamId: envelope.payload.stream.streamId,
            sequence: envelope.payload.stream.sequence,
          }
          const key = canonicalJson([
            owner,
            head.authorComputerId,
            head.streamId,
          ])
          const prior = heads.get(key)
          if (prior === undefined || prior.sequence < head.sequence)
            heads.set(key, head)
          ownerHeadsUntold.set(database.db, heads)
          return
        }
        const moved = movedUntold.get(database.db) ?? new Map()
        const space = moved.get(scope.space.spaceId) ?? {
          recordRefs: new Set<string>(),
          families: new Set<string>(),
          heads: new Map<string, FleetMovedHead>(),
          unheaded: new Set<string>(),
        }
        space.recordRefs.add(recordRef)
        space.families.add(recordFamily)
        if (isAuthoredStream(envelope))
          keepHigher(space.heads, {
            recordFamily,
            streamId: envelope.payload.stream.streamId,
            sequence: envelope.payload.stream.sequence,
            authorComputerId: envelope.payload.author.computer.computerId,
          })
        else space.unheaded.add(recordFamily)
        moved.set(scope.space.spaceId, space)
        movedUntold.set(database.db, moved)
      }),
      database,
      `fleet-moved:${canonicalJson(scope)}:${recordFamily}:${recordRef}:${isAuthoredStream(envelope) ? envelope.payload.stream.streamId : ""}`,
    )
    return recordsToldAtOnce(envelope)
      ? moved.pipe(Effect.andThen(announceFleetChange(database, "attempt")))
      : moved
  })
}

export const TASK_RECORD_PREFIX = "task:"

const recordsPulledFirst = new WeakMap<object, Map<string, Set<string>>>()

export function pullRecordsFirst(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
  recordRefs: ReadonlyArray<string>,
) {
  return Effect.suspend(() => {
    const held =
      recordsPulledFirst.get(database.db) ?? new Map<string, Set<string>>()
    const refs = held.get(spaceId) ?? new Set<string>()
    for (const recordRef of recordRefs) refs.add(recordRef)
    held.set(spaceId, refs)
    recordsPulledFirst.set(database.db, held)
    return announceFleetChange(database, "pull")
  })
}

const FleetSeatRenewalSchema = Schema.Union([
  Schema.Struct({
    payload: Schema.Struct({
      scope: FleetFactScopeSchema,
      recordRef: Schema.String,
      recordFamily: Schema.Literal("seat"),
      recordSchemaVersion: Schema.Literal(FLEET_SEAT_TRANSITION_SCHEMA_VERSION),
      payload: Schema.Struct({
        kind: Schema.Literal("inline"),
        value: Schema.Struct({
          kind: Schema.Literals(["renew", "roll_over"]),
        }),
      }),
    }),
  }),
  Schema.Struct({
    payload: Schema.Struct({
      scope: FleetFactScopeSchema,
      recordRef: Schema.String,
      recordFamily: Schema.Literal("seat"),
      recordSchemaVersion: Schema.Literal(FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION),
    }),
  }),
])

export const isSeatRenewalEnvelope = Schema.is(FleetSeatRenewalSchema)

export const renewalChanges = {
  local: "renewed",
  pulled: "renewal-pulled",
} as const satisfies Record<"local" | "pulled", FleetChange>

const spacesPulledFirst = new WeakMap<object, Set<string>>()
const pullsAgain = new WeakMap<object, Map<string, number>>()
export const HEAD_NOTICE_PULL_WAIT_MILLIS = 5_000

export function pullSpacesFirst(
  database: SqliteGatewayDatabaseService,
  spaceIds: ReadonlyArray<string>,
) {
  return Effect.suspend(() => {
    const named = spacesPulledFirst.get(database.db) ?? new Set<string>()
    const counts = pullsAgain.get(database.db)
    for (const spaceId of spaceIds) {
      named.add(spaceId)
      counts?.delete(spaceId)
    }
    spacesPulledFirst.set(database.db, named)
    return announceFleetChange(database, "pull")
  })
}

type HeadNotice = {
  readonly count: number
  readonly pulled: Deferred.Deferred<boolean>
  readonly arrived: Deferred.Deferred<void>
}

const spacesNoticed = new WeakMap<object, Map<string, HeadNotice>>()
export function noticeInFlight(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return Effect.sync(() =>
    Option.fromNullishOr(spacesNoticed.get(database.db)?.get(spaceId)?.pulled),
  )
}

export function headArrived(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return Effect.sync(() => {
    const notice = spacesNoticed.get(database.db)?.get(spaceId)
    if (notice !== undefined) Deferred.doneUnsafe(notice.arrived, Exit.void)
  })
}

export function roundsOnChange(input: {
  readonly hub: PubSub.PubSub<FleetChange>
  readonly settleMillis: Partial<Record<FleetChange, number>>
  readonly atOnce: ReadonlyArray<FleetChange>
  readonly localWakes: Effect.Effect<boolean>
  readonly name: string
  readonly round: Effect.Effect<FleetRound>
  readonly spacingOf?: Partial<Record<FleetChange, number>> | undefined
  readonly spacingMillis?: number | undefined
  readonly wakes?: Effect.Effect<void> | undefined
}) {
  const woken: Effect.Effect<FleetChange | null> =
    input.wakes === undefined ? Effect.never : input.wakes.pipe(Effect.as(null))
  return Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(input.hub)
      const backoff = yield* Ref.make(FLEET_RETRY_FIRST_MILLIS)
      return yield* Effect.gen(function* () {
        yield* PubSub.takeUpTo(changes, yield* PubSub.remaining(changes))
        const next = yield* input.round.pipe(Effect.withSpan(input.name))
        const endedAt = yield* Clock.currentTimeMillis
        const spacedAt =
          endedAt + (input.spacingMillis ?? FLEET_ROUND_SPACING_MILLIS)
        const delay = yield* Ref.getAndUpdate(backoff, (prior) =>
          next.unsettled
            ? Math.min(prior * 2, FLEET_RETRY_LAST_MILLIS)
            : FLEET_RETRY_FIRST_MILLIS,
        )
        const dueAt = Math.min(
          next.unsettled ? spacedAt + delay : Number.POSITIVE_INFINITY,
          Math.max(spacedAt, next.dueAt ?? Number.POSITIVE_INFINITY),
        )
        let spacedStart = dueAt
        let ownStart = Number.POSITIVE_INFINITY
        let burstLimit = Number.POSITIVE_INFINITY
        for (;;) {
          const startAt = Math.min(spacedStart, ownStart)
          const taken = Effect.raceFirst(PubSub.take(changes), woken)
          const waited = Number.isFinite(startAt)
            ? yield* taken.pipe(
                Effect.timeoutOption(
                  Math.max(0, startAt - (yield* Clock.currentTimeMillis)),
                ),
              )
            : Option.some(yield* taken)
          if (
            Option.isNone(waited) ||
            waited.value === null ||
            input.atOnce.includes(waited.value)
          )
            return
          if (
            LOCAL_CHANGES.includes(waited.value) &&
            !(yield* input.localWakes)
          )
            continue
          const settle = input.settleMillis[waited.value]
          if (settle === undefined) continue
          const now = yield* Clock.currentTimeMillis
          const ownSpacing = input.spacingOf?.[waited.value]
          if (ownSpacing !== undefined) {
            ownStart = Math.min(
              ownStart,
              Math.max(endedAt + ownSpacing, now + settle),
            )
            continue
          }
          if (!Number.isFinite(burstLimit))
            burstLimit = Math.max(spacedAt, now + settle)
          spacedStart = Math.min(
            dueAt,
            burstLimit,
            Math.max(
              spacedAt,
              now + Math.min(settle, FLEET_BURST_SETTLE_MILLIS),
            ),
          )
        }
      }).pipe(Effect.forever)
    }),
  )
}
