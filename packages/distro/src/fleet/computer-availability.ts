import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, gte, inArray, lt, sql } from "drizzle-orm"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
  PubSub,
  Queue,
  Semaphore,
  Stream,
} from "effect"
import { FLEET_AUTHORITY_CLOCK_SKEW_MS } from "@outer/gate/contracts/context-identity"
import { outerComputerAvailability } from "#outer/database/computer-availability-schema"
import { continuousTimeNanos } from "#outer/fleet/continuous-clock"
import {
  gatewayAwakeMillis,
  latestGatewayInstanceOf,
} from "#outer/fleet/gateway-instance"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { computerFirstAddedAt } from "#outer/computers/computer-journal"
import { PeerDial } from "#outer/fleet/peer-dial"
import { peerProtocolGap } from "#outer/fleet/peer-protocol"
import { makeFailedOutboxDue } from "#outer/journal/command-outbox"
import { publishRecordsChanges } from "#outer/journal/records-admitted"

const INSTANCES_REMEMBERED = 8
const HANDING_OVER_FOR_MILLIS = 90_000
const COMPUTER_HEARTBEAT_MILLIS = 30_000
const COMPUTER_UNREACHED_SHOWN_AFTER_MILLIS = 5_000
const COMPUTER_ATTENDED_FOR_MILLIS = 60_000
const GOING_AWAY_GRACE_MILLIS = 15_000
const COMPUTER_REACHABLE_WITHIN_MILLIS = 3 * COMPUTER_HEARTBEAT_MILLIS
const SEAT_HOLDER_HEARD_WITHIN_MILLIS = 2 * COMPUTER_HEARTBEAT_MILLIS
const SEAT_TAKEOVER_SILENCE_MILLIS = SEAT_HOLDER_HEARD_WITHIN_MILLIS
const COMPUTER_AVAILABILITY_WINDOW_MILLIS = 7 * 24 * 3_600_000
const COMPUTER_LEAD_MARGIN_MILLIS = 2 * COMPUTER_HEARTBEAT_MILLIS
const HOUR_MILLIS = 3_600_000
const LONGEST_CREDIT_MILLIS = 2 * COMPUTER_HEARTBEAT_MILLIS
const COMPUTER_AVAILABILITY_WRITE_EVERY_MILLIS = 10 * COMPUTER_HEARTBEAT_MILLIS
export const MEMBERSHIP_CHECK_AFTER_START_MILLIS = 15_000
const WOKE_AFTER_GAP_MILLIS = 20_000
const WOKE_HEARS_A_PEER_WITHIN_MILLIS = 15_000

type CatchUp = {
  readonly spaceId: string
  readonly peers: ReadonlyArray<string>
  readonly since: number
}

type HeldCheck = {
  readonly spaceId: string
  readonly peers: ReadonlyArray<string>
  readonly since: number
}

type ComputerStanding = {
  readonly computerId: string
  readonly reachable: boolean
  readonly reachableMillis: number
}

function outranks(left: ComputerStanding, right: ComputerStanding) {
  return left.reachable !== right.reachable
    ? left.reachable
    : left.reachableMillis !== right.reachableMillis
      ? left.reachableMillis > right.reachableMillis
      : left.computerId < right.computerId
}

type MembershipSinceStart = "confirmed" | "checking" | "unconfirmed"

function computerLeads(challenger: ComputerStanding, holder: ComputerStanding) {
  return (
    challenger.reachable &&
    (!holder.reachable ||
      challenger.reachableMillis - holder.reachableMillis >
        COMPUTER_LEAD_MARGIN_MILLIS)
  )
}

const makeComputerAvailability = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const local = yield* LocalComputerIdentity
  const startedAt = yield* Clock.currentTimeMillis
  const continuous = yield* continuousTimeNanos
  const continuousMillis = Effect.map(continuous, (nanos) =>
    Number(nanos / 1_000_000n),
  )
  let upSince = yield* continuousMillis
  const socketHeardWhen = new Map<string, number>()
  let wokeAt = startedAt
  let wokePastTakeOverAt: number | undefined
  let tickedAt: number | undefined
  const heardWhen = new Map<string, number>()
  const watchedSince = new Map<string, number>()
  const returnedAt = new Map<string, number>()
  const quietSince = new Map<string, number>()
  const unheld = new Map<string, HeldCheck>()
  const proofRefusedFrom = new Map<string, number>()
  const credited = new Map<string, number>()
  const heardFrom = new Map<
    string,
    { readonly at: number; readonly reported: number }
  >()
  const missedFrom = new Map<string, number>()
  const answeringSince = new Map<string, number>()
  const foldersAway = new Map<string, ReadonlySet<string>>()
  let foldersHere: ReadonlyArray<string> = []
  let presenceRoundAt: number | undefined
  const heldHours = new Map<string, Map<number, number>>()
  let prunedBefore = 0
  const unwritten = new Map<string, Map<number, number>>()
  let writtenAt: number | undefined
  const reachabilityChanged = publishRecordsChanges(database, [
    { scope: "computers" },
  ])
  const ownPermit = yield* Semaphore.make(1)
  const lapses = yield* FiberMap.make<string>()
  const wakeWaits = yield* FiberMap.make<string>()
  const rounds = yield* Queue.sliding<void>(1)
  const wentAway = yield* PubSub.unbounded<string>()
  const unansweredSince = new Map<string, number>()
  const answeredAt = new Map<string, number>()
  const goneAt = new Map<string, number>()
  const goneInstance = new Map<string, string>()
  const sleptAt = new Map<string, number>()
  const missedRounds = new Map<string, number>()
  const heardInstances = new Map<string, ReadonlyArray<string>>()
  const unreached = new Set<string>()
  const unreachedChecks = yield* FiberMap.make<string>()
  const reachShown = yield* PubSub.unbounded<string>()
  const attendedTasks = new Map<
    string,
    { readonly computerId: string; until: number }
  >()
  const attendedUntil = new Map<string, number>()
  const refused = new Map<string, CatchUp>()
  let refusals = 0
  let caughtUpAgain = Deferred.makeUnsafe<void>()

  const write = (computerId: string, hourStartMillis: number, millis: number) =>
    millis <= 0
      ? Effect.void
      : database.db
          .insert(outerComputerAvailability)
          .values({ computerId, hourStartMillis, reachableMillis: millis })
          .onConflictDoUpdate({
            target: [
              outerComputerAvailability.computerId,
              outerComputerAvailability.hourStartMillis,
            ],
            set: {
              reachableMillis: sql`min(${HOUR_MILLIS}, ${outerComputerAvailability.reachableMillis} + ${millis})`,
            },
          })
          .returning({
            reachableMillis: outerComputerAvailability.reachableMillis,
          })
          .pipe(
            Effect.map((rows) => {
              const row = rows[0]
              if (row !== undefined)
                heldHours
                  .get(computerId)
                  ?.set(hourStartMillis, row.reachableMillis)
            }),
          )

  const add = (computerId: string, hourStartMillis: number, millis: number) =>
    Effect.sync(() => {
      if (millis <= 0) return
      const hours = unwritten.get(computerId) ?? new Map<number, number>()
      hours.set(
        hourStartMillis,
        Math.min(HOUR_MILLIS, (hours.get(hourStartMillis) ?? 0) + millis),
      )
      unwritten.set(computerId, hours)
    })

  const unwrittenSince = (computerId: string, since: number) => {
    let millis = 0
    for (const [hourStartMillis, held] of unwritten.get(computerId) ?? [])
      if (hourStartMillis >= since) millis += held
    return millis
  }

  const writeUnwritten = (when: "due" | "now") =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      writtenAt ??= now
      if (
        when === "due" &&
        now - writtenAt < COMPUTER_AVAILABILITY_WRITE_EVERY_MILLIS
      )
        return
      const taken = [...unwritten].flatMap(([computerId, hours]) =>
        [...hours].map(([hourStartMillis, millis]) => ({
          computerId,
          hourStartMillis,
          millis,
        })),
      )
      unwritten.clear()
      let index = 0
      let hadError = false
      const restoreRemaining = (fromIndex: number) =>
        Effect.forEach(
          taken.slice(fromIndex),
          (item) => add(item.computerId, item.hourStartMillis, item.millis),
          { discard: true },
        )
      yield* Effect.gen(function* () {
        for (; index < taken.length; index += 1) {
          const item = taken[index]!
          const ok = yield* write(
            item.computerId,
            item.hourStartMillis,
            item.millis,
          ).pipe(
            Effect.as(true),
            Effect.catch(() =>
              add(item.computerId, item.hourStartMillis, item.millis).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    hadError = true
                  }),
                ),
                Effect.as(false),
              ),
            ),
          )
          if (!ok) hadError = true
        }
      }).pipe(Effect.onInterrupt(() => restoreRemaining(index)))
      if (!hadError) writtenAt = now
    })

  const peerDial = yield* PeerDial
  yield* peerDial.setReadinessListener((computerId) =>
    PubSub.publish(reachShown, computerId).pipe(Effect.asVoid),
  )
  yield* Effect.addFinalizer(() => peerDial.setReadinessListener(null))

  yield* Effect.addFinalizer(() =>
    creditOwn.pipe(
      Effect.andThen(writeUnwritten("now")),
      ownPermit.withPermits(1),
      Effect.timeout(Duration.seconds(2)),
      Effect.ignore,
    ),
  )

  const credit = (computerId: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const prior = credited.get(computerId)
      credited.set(computerId, now)
      if (prior === undefined || prior >= now) return
      const from = Math.max(prior, now - LONGEST_CREDIT_MILLIS)
      const hour = now - (now % HOUR_MILLIS)
      if (from < hour) yield* add(computerId, hour - HOUR_MILLIS, hour - from)
      yield* add(computerId, hour, now - Math.max(from, hour))
    })

  let ownCreditedAwake: number | undefined = yield* gatewayAwakeMillis
  const creditOwn = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const awake = yield* gatewayAwakeMillis
    const prior = ownCreditedAwake
    ownCreditedAwake = awake
    if (prior === undefined || prior >= awake) return
    const me = (yield* local.current()).computerId
    let from = now - (awake - prior)
    while (from < now) {
      const hour = from - (from % HOUR_MILLIS)
      const until = Math.min(now, hour + HOUR_MILLIS)
      yield* add(me, hour, until - from)
      from = until
    }
  })

  const heldSince = (computerIds: ReadonlyArray<string>, since: number) =>
    Effect.gen(function* () {
      const unheld = [...new Set(computerIds)].filter(
        (computerId) => !heldHours.has(computerId),
      )
      if (unheld.length === 0) return
      const rows = yield* database.db
        .select({
          computerId: outerComputerAvailability.computerId,
          hourStartMillis: outerComputerAvailability.hourStartMillis,
          reachableMillis: outerComputerAvailability.reachableMillis,
        })
        .from(outerComputerAvailability)
        .where(
          and(
            inArray(outerComputerAvailability.computerId, unheld),
            gte(outerComputerAvailability.hourStartMillis, since),
          ),
        )
      for (const computerId of unheld) heldHours.set(computerId, new Map())
      for (const row of rows)
        heldHours
          .get(row.computerId)
          ?.set(row.hourStartMillis, row.reachableMillis)
    })

  const countedSince = (computerId: string, since: number) => {
    let reachableMillis = unwrittenSince(computerId, since)
    const hours = heldHours.get(computerId)
    if (hours === undefined) return reachableMillis
    for (const [hourStartMillis, millis] of hours)
      if (hourStartMillis < since) hours.delete(hourStartMillis)
      else reachableMillis += millis
    return reachableMillis
  }

  const observed = (computerIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (computerIds.length === 0) return new Map<string, number>()
      const since =
        (yield* Clock.currentTimeMillis) - COMPUTER_AVAILABILITY_WINDOW_MILLIS
      yield* heldSince(computerIds, since)
      return new Map(
        computerIds.map(
          (computerId) =>
            [computerId, countedSince(computerId, since)] as const,
        ),
      )
    }).pipe(ownPermit.withPermits(1))

  const own = Effect.gen(function* () {
    yield* creditOwn
    yield* writeUnwritten("due")
    const me = (yield* local.current()).computerId
    const since =
      (yield* Clock.currentTimeMillis) - COMPUTER_AVAILABILITY_WINDOW_MILLIS
    yield* heldSince([me], since)
    return countedSince(me, since)
  }).pipe(ownPermit.withPermits(1))

  const beat = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const before =
      now - (now % HOUR_MILLIS) - COMPUTER_AVAILABILITY_WINDOW_MILLIS
    if (before > prunedBefore) {
      yield* database.db
        .delete(outerComputerAvailability)
        .where(
          lt(outerComputerAvailability.hourStartMillis, before - HOUR_MILLIS),
        )
      prunedBefore = before
    }
    return yield* own
  })

  const isCaughtUp = (input: CatchUp, now: number) =>
    input.peers.length === 0 ||
    (presenceRoundAt !== undefined &&
      presenceRoundAt >= input.since &&
      input.peers.every((computerId) => {
        const last = heardFrom.get(computerId)
        const since = answeringSince.get(computerId) ?? now
        return (
          last === undefined ||
          now - last.at > COMPUTER_REACHABLE_WITHIN_MILLIS ||
          since < input.since
        )
      }))

  const peerHeardSinceLongWake = (peers: ReadonlyArray<string>, now: number) =>
    wokePastTakeOverAt === undefined ||
    now - wokePastTakeOverAt > WOKE_HEARS_A_PEER_WITHIN_MILLIS ||
    peers.some(
      (computerId) =>
        (heardFrom.get(computerId)?.at ?? Number.NEGATIVE_INFINITY) >=
        (wokePastTakeOverAt ?? now),
    )

  const holdsHere = (input: HeldCheck, now: number) =>
    input.peers.length === 0 ||
    (presenceRoundAt !== undefined &&
      presenceRoundAt >= wokeAt &&
      peerHeardSinceLongWake(input.peers, now) &&
      input.peers.every((computerId) => {
        const back = returnedAt.get(computerId)
        const last = heardFrom.get(computerId)
        return (
          back === undefined ||
          back -
            Math.max(
              quietSince.get(computerId) ?? Number.NEGATIVE_INFINITY,
              input.since,
            ) <=
            SEAT_HOLDER_HEARD_WITHIN_MILLIS ||
          last === undefined ||
          now - last.at > COMPUTER_REACHABLE_WITHIN_MILLIS ||
          now - back > SEAT_HOLDER_HEARD_WITHIN_MILLIS
        )
      }))

  const tryAgainWhatWaitedToCatchUp = makeFailedOutboxDue(database).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "The commands that waited for this computer to hear its paired computers again are tried again at their own time.",
        { cause },
      ),
    ),
    Effect.andThen(reachabilityChanged),
    Effect.andThen(
      Effect.logInfo(
        "This computer has heard its paired computers again and acts for what it holds; the commands and Attempts that waited for that are tried again now.",
      ),
    ),
  )

  const recheck = Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => {
      if (refused.size === 0 && unheld.size === 0) return Effect.void
      for (const [spaceId, input] of refused)
        if (isCaughtUp(input, now)) refused.delete(spaceId)
      for (const [spaceId, input] of unheld)
        if (holdsHere(input, now)) unheld.delete(spaceId)
      if (refused.size > 0 || unheld.size > 0) return Effect.void
      const waiting = caughtUpAgain
      caughtUpAgain = Deferred.makeUnsafe<void>()
      return Deferred.succeed(waiting, undefined).pipe(
        Effect.andThen(tryAgainWhatWaitedToCatchUp),
      )
    }),
  )

  const unansweredStreakOpen = (computerId: string) =>
    (unansweredSince.get(computerId) ?? 0) > (answeredAt.get(computerId) ?? 0)

  const unansweredFor = (computerId: string, now: number) =>
    unansweredStreakOpen(computerId)
      ? now - (unansweredSince.get(computerId) ?? now)
      : 0

  const showUnreached = (computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        const unansweredMillis = unansweredFor(computerId, now)
        if (
          unreached.has(computerId) ||
          unansweredMillis < COMPUTER_UNREACHED_SHOWN_AFTER_MILLIS
        )
          return Effect.void
        unreached.add(computerId)
        return PubSub.publish(reachShown, computerId).pipe(
          Effect.andThen(
            Effect.logInfo(
              "A paired computer has not answered this computer; Tasks there say it can't be reached until it answers again.",
              { computerId, unansweredMillis },
            ),
          ),
        )
      }),
    )

  const unansweredFrom = (computerId: string, at: number) =>
    unansweredStreakOpen(computerId)
      ? Effect.void
      : Effect.sync(() => {
          unansweredSince.set(computerId, at)
        }).pipe(
          Effect.andThen(
            FiberMap.run(
              unreachedChecks,
              computerId,
              Effect.sleep(
                Duration.millis(COMPUTER_UNREACHED_SHOWN_AFTER_MILLIS),
              ).pipe(Effect.andThen(showUnreached(computerId))),
            ),
          ),
          Effect.asVoid,
        )

  const watching = (computerId: string) =>
    Effect.gen(function* () {
      if (!watchedSince.has(computerId))
        watchedSince.set(computerId, yield* continuousMillis)
    })

  const addressless = new Set<string>()

  const knowsNoAddressFor = (computerIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      addressless.clear()
      for (const computerId of computerIds) {
        addressless.add(computerId)
        yield* watching(computerId)
      }
    })

  const calling = (computerId: string) =>
    watching(computerId).pipe(
      Effect.andThen(Clock.currentTimeMillis),
      Effect.flatMap((at) => unansweredFrom(computerId, at)),
    )

  const reached = (computerId: string) =>
    FiberMap.remove(unreachedChecks, computerId).pipe(
      Effect.andThen(
        unreached.delete(computerId)
          ? PubSub.publish(reachShown, computerId).pipe(
              Effect.andThen(
                Effect.logInfo(
                  "A paired computer answers this computer again; its Tasks no longer say it can't be reached.",
                  { computerId },
                ),
              ),
            )
          : Effect.void,
      ),
    )

  const joinedJustNow = (computerId: string, at: number) =>
    computerFirstAddedAt(database, computerId).pipe(
      Effect.map((addedAt) => {
        const age =
          at - (Date.parse(addedAt ?? "") - FLEET_AUTHORITY_CLOCK_SKEW_MS)
        return (
          Number.isFinite(age) && age >= 0 && age < SEAT_TAKEOVER_SILENCE_MILLIS
        )
      }),
      Effect.orElseSucceed(() => false),
    )

  const hear = (
    computerId: string,
    presence: {
      readonly reachableMillis: number
      readonly foldersNotOnDisk: ReadonlyArray<string>
    },
    by: "answer" | "call" | "socket",
  ) =>
    Effect.gen(function* () {
      if (
        by !== "socket" &&
        !addressless.has(computerId) &&
        (yield* PeerDial).failing(computerId)
      )
        return
      const at = yield* Clock.currentTimeMillis
      if (
        at - (goneAt.get(computerId) ?? Number.NEGATIVE_INFINITY) <
        GOING_AWAY_GRACE_MILLIS
      ) {
        const went = goneInstance.get(computerId)
        if (
          went === undefined ||
          (yield* latestGatewayInstanceOf(computerId)) === went
        )
          return
        goneAt.delete(computerId)
        goneInstance.delete(computerId)
        sleptAt.delete(computerId)
      }
      const prior = heardFrom.get(computerId)
      const instance = yield* latestGatewayInstanceOf(computerId)
      const known = heardInstances.get(computerId)
      const restarted =
        instance !== undefined &&
        known !== undefined &&
        known.length > 0 &&
        !known.includes(instance)
      if (instance !== undefined && !(known ?? []).includes(instance))
        heardInstances.set(
          computerId,
          [...(known ?? []), instance].slice(-INSTANCES_REMEMBERED),
        )
      const cameBack =
        prior === undefined ||
        at - prior.at > COMPUTER_REACHABLE_WITHIN_MILLIS ||
        (missedFrom.get(computerId) ?? 0) > prior.at
      if (
        (prior === undefined && !(yield* joinedJustNow(computerId, at))) ||
        (prior !== undefined && at - prior.at > SEAT_HOLDER_HEARD_WITHIN_MILLIS)
      ) {
        returnedAt.set(computerId, at)
        quietSince.set(computerId, prior?.at ?? Number.NEGATIVE_INFINITY)
      }
      heardFrom.set(computerId, { at, reported: presence.reachableMillis })
      missedRounds.delete(computerId)
      const slept = sleptAt.get(computerId)
      if (
        by !== "call" &&
        slept !== undefined &&
        at > slept + GOING_AWAY_GRACE_MILLIS
      )
        sleptAt.delete(computerId)
      if (by !== "call") answeredAt.set(computerId, at)
      const heardContinuous = yield* continuousMillis
      heardWhen.set(computerId, heardContinuous)
      if (!watchedSince.has(computerId))
        watchedSince.set(computerId, heardContinuous)
      if (!unansweredStreakOpen(computerId)) yield* reached(computerId)
      if (cameBack || restarted) {
        if (cameBack) answeringSince.set(computerId, at)
        yield* makeFailedOutboxDue(database).pipe(
          Effect.catch((cause) =>
            Effect.logInfo(
              "The commands that could not reach a computer that came back are tried again at their own time.",
              { computerId, cause },
            ),
          ),
        )
        if (cameBack) yield* reachabilityChanged
      }
      yield* FiberMap.run(
        lapses,
        computerId,
        Effect.sleep(Duration.millis(SEAT_TAKEOVER_SILENCE_MILLIS + 1)).pipe(
          Effect.andThen(reachabilityChanged),
          Effect.andThen(PubSub.publish(reachShown, computerId)),
        ),
      )
      foldersAway.set(computerId, new Set(presence.foldersNotOnDisk))
      yield* credit(computerId)
      if (by === "socket") presenceRoundAt = at
      yield* recheck
    })

  const heard = (computerId: string, presence: Parameters<typeof hear>[1]) =>
    hear(computerId, presence, "answer")

  const calledBy = (computerId: string, presence: Parameters<typeof hear>[1]) =>
    hear(computerId, presence, "call")

  const heardOnSocket = (
    computerId: string,
    presence: Parameters<typeof hear>[1],
  ) => hear(computerId, presence, "socket")

  const notOnDiskHere = (folders: ReadonlyArray<string>) =>
    Effect.sync(() => {
      foldersHere = folders
    })

  const ownPresence = own.pipe(
    Effect.map((reachableMillis) => ({
      reachableMillis,
      foldersNotOnDisk: foldersHere,
    })),
  )

  const notOnDiskElsewhere = (folderId: string) =>
    Effect.sync(() =>
      [...foldersAway.values()].some((folders) => folders.has(folderId)),
    )

  const missed = (computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((at) => {
        const answered =
          (missedFrom.get(computerId) ?? 0) <=
          (heardFrom.get(computerId)?.at ?? 0)
        missedFrom.set(computerId, at)
        if (at - wokeAt >= WOKE_HEARS_A_PEER_WITHIN_MILLIS)
          missedRounds.set(computerId, (missedRounds.get(computerId) ?? 0) + 1)
        foldersAway.delete(computerId)
        return unansweredFrom(computerId, at).pipe(
          Effect.andThen(
            answered
              ? PubSub.publish(wentAway, computerId).pipe(
                  Effect.andThen(reachabilityChanged),
                )
              : Effect.void,
          ),
        )
      }),
    )

  const heardHandingOver = (computerId: string) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      const went = yield* latestGatewayInstanceOf(computerId)
      goneAt.set(computerId, at)
      if (went === undefined) goneInstance.delete(computerId)
      else goneInstance.set(computerId, went)
    })

  const goingAway = (computerId: string) =>
    heardHandingOver(computerId).pipe(Effect.andThen(missed(computerId)))

  const goingToSleep = (computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((at) => {
        sleptAt.set(computerId, at)
      }),
    )

  const heardBack = (computerId: string) =>
    Effect.gen(function* () {
      sleptAt.delete(computerId)
      if (!goneAt.has(computerId)) return
      goneAt.delete(computerId)
      goneInstance.delete(computerId)
      const at = yield* Clock.currentTimeMillis
      answeredAt.set(computerId, at)
      yield* reached(computerId)
      yield* hear(
        computerId,
        {
          reachableMillis: heardFrom.get(computerId)?.reported ?? 0,
          foldersNotOnDisk: [...(foldersAway.get(computerId) ?? [])],
        },
        "call",
      )
      yield* reachabilityChanged
    })

  const handingOverUntil = (computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const went = goneAt.get(computerId)
        if (went === undefined) return null
        const until = went + HANDING_OVER_FOR_MILLIS
        return until > now ? until : null
      }),
    )

  const unreachedAmong = (computerIds: ReadonlyArray<string>) =>
    Effect.sync(
      () =>
        new Set(computerIds.filter((computerId) => unreached.has(computerId))),
    )

  const attendComputer = (computerId: string, now: number) =>
    Effect.sync(() => {
      attendedUntil.set(computerId, now + COMPUTER_ATTENDED_FOR_MILLIS)
    })

  const forgetUnattended = (now: number) => {
    for (const [taskId, attended] of attendedTasks)
      if (attended.until <= now) attendedTasks.delete(taskId)
    for (const [computerId, until] of attendedUntil)
      if (until <= now) attendedUntil.delete(computerId)
  }

  const attend = (taskId: string, computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        forgetUnattended(now)
        attendedTasks.set(taskId, {
          computerId,
          until: now + COMPUTER_ATTENDED_FOR_MILLIS,
        })
        return attendComputer(computerId, now)
      }),
    )

  const attendAgain = (taskIds: Iterable<string>) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        const computerIds = new Set<string>()
        for (const taskId of taskIds) {
          const attended = attendedTasks.get(taskId)
          if (attended === undefined || attended.until <= now) continue
          attended.until = now + COMPUTER_ATTENDED_FOR_MILLIS
          computerIds.add(attended.computerId)
        }
        return Effect.forEach(
          computerIds,
          (computerId) => attendComputer(computerId, now),
          {
            discard: true,
          },
        )
      }),
    )

  const attendedAmong = (computerIds: ReadonlyArray<string>) =>
    Clock.currentTimeMillis.pipe(
      Effect.map(
        (now) =>
          new Set(
            computerIds.filter(
              (computerId) => (attendedUntil.get(computerId) ?? 0) > now,
            ),
          ),
      ),
    )

  const away = (computerIds: ReadonlyArray<string>) =>
    reachable(computerIds).pipe(
      Effect.map(
        (answering) =>
          new Set(
            computerIds.filter(
              (computerId) =>
                !answering.has(computerId) ||
                (missedFrom.get(computerId) ?? 0) >
                  (heardFrom.get(computerId)?.at ?? 0),
            ),
          ),
      ),
    )

  const knownAway = (computerIds?: ReadonlyArray<string>) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const handingOver = new Map<string, number>()
        const silent = new Set<string>()
        const asked =
          computerIds ??
          new Set([
            ...heardFrom.keys(),
            ...missedFrom.keys(),
            ...goneAt.keys(),
            ...sleptAt.keys(),
          ])
        for (const computerId of asked) {
          const slept = sleptAt.get(computerId)
          if (slept !== undefined && now < slept + HANDING_OVER_FOR_MILLIS) {
            handingOver.set(computerId, slept)
            continue
          }
          const went = goneAt.get(computerId)
          if (went !== undefined && now < went + HANDING_OVER_FOR_MILLIS)
            continue
          const heardAt = heardFrom.get(computerId)?.at
          const missedAt = missedFrom.get(computerId)
          const missedSinceHeard =
            missedAt !== undefined &&
            missedAt > (heardAt ?? Number.NEGATIVE_INFINITY) &&
            (missedRounds.get(computerId) ?? 0) >= 2
          const quiet =
            heardAt !== undefined &&
            now - Math.max(heardAt, wokeAt) > SEAT_TAKEOVER_SILENCE_MILLIS
          if (missedSinceHeard || quiet) silent.add(computerId)
        }
        return { handingOver, silent, heardAgainAfter: GOING_AWAY_GRACE_MILLIS }
      }),
    )

  const unanswering = (computerIds: ReadonlyArray<string>) =>
    Effect.map(
      PeerDial,
      (peerDial) =>
        new Set(
          computerIds.filter((computerId) => {
            const heardAt = heardFrom.get(computerId)?.at ?? 0
            return (
              (missedFrom.get(computerId) ?? 0) > heardAt ||
              (peerDial.failing(computerId) &&
                peerDial.failedSince(computerId, heardAt))
            )
          }),
        ),
    )

  const answeringAt = (computerId: string, me: string, now: number) => {
    if (computerId === me) return true
    const last = heardFrom.get(computerId)
    return last !== undefined && now <= last.at + SEAT_TAKEOVER_SILENCE_MILLIS
  }

  const goneUnanswered = (computerId: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const standing = peerDial.computerStanding(computerId)
      const lastHeard = Math.max(
        heardFrom.get(computerId)?.at ?? 0,
        standing?.answeredAt ?? 0,
      )
      return standing !== null &&
        standing.unreachableSince !== null &&
        standing.failedAt !== null &&
        standing.failedAt > lastHeard &&
        now > lastHeard + SEAT_TAKEOVER_SILENCE_MILLIS
        ? Option.some(lastHeard)
        : Option.none<number>()
    })

  const standings = (computerIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const me = (yield* local.current()).computerId
      const now = yield* Clock.currentTimeMillis
      const counted = yield* observed(computerIds)
      return (computerId: string): ComputerStanding => {
        const measured = counted.get(computerId) ?? 0
        return {
          computerId,
          reachable: answeringAt(computerId, me, now),
          reachableMillis:
            computerId === me
              ? measured
              : Math.max(measured, heardFrom.get(computerId)?.reported ?? 0),
        }
      }
    })

  const toldFolders = new Map<string, string>()
  const foldersKey = (folders: ReadonlyArray<string>) =>
    [...folders].sort().join("\n")

  const told = (computerId: string, folders: ReadonlyArray<string>) =>
    Effect.sync(() => {
      toldFolders.set(computerId, foldersKey(folders))
    })

  const toldWithin = (computerId: string, millis: number) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const last = heardFrom.get(computerId)
        return last !== undefined &&
          now - last.at < millis &&
          (missedFrom.get(computerId) ?? 0) <= last.at &&
          !unansweredStreakOpen(computerId) &&
          toldFolders.get(computerId) === foldersKey(foldersHere)
          ? last.at
          : null
      }),
    )

  const askedBy = new Map<string, number>()

  const presenceFor = (computerId: string) =>
    ownPresence.pipe(
      Effect.tap((presence) => told(computerId, presence.foldersNotOnDisk)),
      Effect.tap(() =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) => {
            askedBy.set(computerId, at)
          }),
        ),
      ),
    )

  const askedSince = (computerId: string, since: number) =>
    Effect.sync(() => {
      const at = askedBy.get(computerId)
      return at !== undefined && at >= since ? at : null
    })

  const peersAnswering = Clock.currentTimeMillis.pipe(
    Effect.map((now) =>
      [...heardFrom.values()].some(
        (last) => now - last.at <= COMPUTER_REACHABLE_WITHIN_MILLIS,
      ),
    ),
  )

  const reachable = (computerIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const me = (yield* local.current()).computerId
      const now = yield* Clock.currentTimeMillis
      return new Set(
        computerIds.filter((computerId) => answeringAt(computerId, me, now)),
      )
    })

  const ranking = (holder: string, contenders: ReadonlyArray<string>) =>
    standings([holder, ...contenders]).pipe(
      Effect.map((standingOf) => {
        const held = standingOf(holder)
        const others = [...new Set(contenders)]
          .filter((computerId) => computerId !== holder)
          .map(standingOf)
        const heldMayStay = contenders.includes(holder)
        const top = others.reduce(
          (best, next) => (outranks(next, best) ? next : best),
          heldMayStay ? held : (others[0] ?? held),
        )
        return {
          held,
          top,
          contended: others.length > 0,
          leads: heldMayStay
            ? computerLeads(top, held)
            : top.computerId !== holder && top.reachable,
        }
      }),
    )

  const presenced = Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      presenceRoundAt = at
    }),
    Effect.andThen(Queue.offer(rounds, undefined)),
    Effect.andThen(recheck),
  )

  const caughtUp = (input: CatchUp) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        if (isCaughtUp(input, now)) return true
        refusals += 1
        const prior = refused.get(input.spaceId)
        refused.set(input.spaceId, {
          spaceId: input.spaceId,
          peers: [...new Set([...(prior?.peers ?? []), ...input.peers])],
          since: Math.max(prior?.since ?? input.since, input.since),
        })
        return false
      }),
    )

  const refusedSoFar = Effect.sync(() => refusals)

  const holds = (input: HeldCheck) =>
    Clock.currentTimeMillis.pipe(
      Effect.tap((now) =>
        tickedAt !== undefined && now - tickedAt > WOKE_AFTER_GAP_MILLIS
          ? woke.pipe(Effect.andThen(ticked))
          : Effect.void,
      ),
      Effect.map((now) => {
        if (holdsHere(input, now)) return true
        const prior = unheld.get(input.spaceId)
        unheld.set(input.spaceId, {
          spaceId: input.spaceId,
          peers: [...new Set([...(prior?.peers ?? []), ...input.peers])],
          since: Math.min(prior?.since ?? input.since, input.since),
        })
        return false
      }),
    )

  const silentFor = (computerId: string) =>
    peerProtocolGap(database, computerId) === "none"
      ? Effect.map(
          continuousMillis,
          (now) =>
            now -
            Math.max(
              heardWhen.get(computerId) ?? watchedSince.get(computerId) ?? now,
              upSince,
            ),
        )
      : Effect.succeed(0)

  const lastHeardAt = (computerId: string) =>
    Effect.sync(() => heardFrom.get(computerId)?.at)

  const heardOnSocketFrame = (computerId: string) =>
    Effect.map(continuousMillis, (now) => {
      socketHeardWhen.set(computerId, now)
    })

  const heardOnSocketWithin = (computerId: string, millis: number) =>
    Effect.map(continuousMillis, (now) => {
      const heardWhen = socketHeardWhen.get(computerId)
      return heardWhen !== undefined && now - heardWhen <= millis
    })

  const silentOnSocketFor = (computerId: string) =>
    peerProtocolGap(database, computerId) === "none"
      ? Effect.map(
          continuousMillis,
          (now) =>
            now -
            Math.max(
              socketHeardWhen.get(computerId) ??
                watchedSince.get(computerId) ??
                now,
              upSince,
            ),
        )
      : Effect.succeed(0)

  const woke = Effect.gen(function* () {
    upSince = yield* continuousMillis
    wokeAt = yield* Clock.currentTimeMillis
    if (
      tickedAt === undefined ||
      wokeAt - tickedAt <=
        SEAT_TAKEOVER_SILENCE_MILLIS - COMPUTER_HEARTBEAT_MILLIS
    )
      return
    wokePastTakeOverAt = wokeAt
    yield* FiberMap.run(
      wakeWaits,
      "woke",
      Effect.sleep(Duration.millis(WOKE_HEARS_A_PEER_WITHIN_MILLIS + 1)).pipe(
        Effect.andThen(recheck),
        Effect.andThen(reachabilityChanged),
      ),
    )
  })

  const ticked = Effect.map(Clock.currentTimeMillis, (now) => {
    tickedAt = now
  })

  const proofRefused = (computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((at) => {
        proofRefusedFrom.set(computerId, at)
      }),
    )

  const awayShownAgain = (computerId: string) =>
    PubSub.publish(reachShown, computerId).pipe(Effect.asVoid)

  const answeredRefusing = (computerId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((at) => {
        answeredAt.set(computerId, at)
        return unansweredStreakOpen(computerId)
          ? Effect.void
          : reached(computerId)
      }),
    )

  const membershipSinceStart = (computerIds: ReadonlyArray<string>) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now): MembershipSinceStart => {
        if (
          computerIds.length === 0 ||
          computerIds.some(
            (computerId) => (heardFrom.get(computerId)?.at ?? 0) >= startedAt,
          )
        )
          return "confirmed"
        if (now - startedAt >= MEMBERSHIP_CHECK_AFTER_START_MILLIS)
          return "unconfirmed"
        const refusedProof = computerIds.some(
          (computerId) => (proofRefusedFrom.get(computerId) ?? 0) >= startedAt,
        )
        const allMissed = computerIds.every(
          (computerId) => (missedFrom.get(computerId) ?? 0) >= startedAt,
        )
        return !refusedProof && allMissed ? "unconfirmed" : "checking"
      }),
    )

  const untilCaughtUp = Effect.suspend(() =>
    refused.size === 0 && unheld.size === 0
      ? Effect.void
      : Deferred.await(caughtUpAgain),
  )

  return {
    startedAt: Effect.succeed(startedAt),
    proofRefused,
    answeredRefusing,
    awayShownAgain,
    membershipSinceStart,
    beat,
    own,
    ownPresence,
    notOnDiskHere,
    notOnDiskElsewhere,
    heard,
    calledBy,
    heardOnSocket,
    missed,
    goingAway,
    heardHandingOver,
    heardBack,
    goingToSleep,
    handingOverUntil,
    wentAway: Stream.fromPubSub(wentAway),
    reachShown: Stream.fromPubSub(reachShown),
    here: local.current().pipe(Effect.map((computer) => computer.computerId)),
    away,
    knownAway,
    unanswering,
    calling,
    knowsNoAddressFor,
    unreachedAmong,
    goneUnanswered,
    attend,
    attendAgain,
    attendedAmong,
    presenced,
    caughtUp,
    holds,
    silentFor,
    lastHeardAt,
    heardOnSocketFrame,
    silentOnSocketFor,
    heardOnSocketWithin,
    woke,
    ticked,
    rounds,
    refusedSoFar,
    untilCaughtUp,
    reachable,
    peersAnswering,
    told,
    toldWithin,
    presenceFor,
    askedSince,
    ranking,
  }
})

export class ComputerAvailability extends Context.Service<
  ComputerAvailability,
  Effect.Success<typeof makeComputerAvailability>
>()("@outer/distro/ComputerAvailability") {}

export const computerAvailabilityLayer = Layer.effect(
  ComputerAvailability,
  makeComputerAvailability,
)
