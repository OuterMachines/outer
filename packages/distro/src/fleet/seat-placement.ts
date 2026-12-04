import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
} from "effect"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { SEAT_HANDOFF_COMMAND } from "@outer/gate/contracts/journal-command-kinds"
import { SeatHandoff } from "#outer/fleet/seat-handoff"
import { lawEntitles } from "#outer/fleet/seat-law"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  ComputerAvailability,
  SEAT_TAKEOVER_SILENCE_MILLIS,
} from "#outer/fleet/computer-availability"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  SEAT_RENEWAL,
  SEAT_RENEWAL_TOGETHER,
} from "#outer/fleet/held-task-seats"
import {
  fleetSeatLease,
  type FleetSeatEnvelope,
} from "@outer/gate/contracts/fleet-seat"
import { leaseRenewalDueAt } from "@outer/fencing/lease"
import {
  FolderHeadSeat,
  type FolderHeadSeatInput,
} from "#outer/folders/folder-head-seat"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SeatHandOver } from "#outer/fleet/seat-hand-over"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { headSeatOf, spaceHeadSeatsOf } from "#outer/fleet/seat-decider"
import {
  managerComputerTarget,
  resolveManagerComputers,
} from "#outer/fleet/manager-computers"
import * as Crypto from "@outer/utils/crypto"

const HANDOFF_REFUSAL_BACKOFF_FLOOR_MS = 30_000
const HANDOFF_REFUSAL_BACKOFF_CEILING_MS = 3_600_000

const QueuedHandoffJson = Schema.fromJsonString(
  Schema.Struct({ holder: Schema.Struct({ computerId: Schema.String }) }),
)

const FORK_RECORD_RETRY_MILLIS = 5_000

const spacesBeingMade = new WeakMap<object, Set<string>>()

const beingMadeHere = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) => spacesBeingMade.get(database.db)?.has(spaceId) === true

export const whileSpaceIsMade = <A, E, R>(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
  making: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const made = spacesBeingMade.get(database.db) ?? new Set<string>()
      spacesBeingMade.set(database.db, made)
      made.add(spaceId)
      return made
    }),
    () => making,
    (made) => Effect.sync(() => made.delete(spaceId)),
  )
const STARTED_CATCHES_UP_WITHIN_MILLIS = 90_000

export const spaceHeadHolders = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const holders = new Map<string, Array<string>>()
  for (const seat of yield* spaceHeadSeatsOf(database)) {
    const current = yield* Effect.result(headSeatOf(facts, seat))
    if (Result.isFailure(current) || current.success.status === "parked")
      continue
    const holder = current.success.holderComputer.computerId
    holders.set(holder, [...(holders.get(holder) ?? []), seat.spaceId])
  }
  return holders
})

const makeSeatPlacement = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const heads = yield* FolderHeadSeat
  const handoff = yield* SeatHandoff
  const local = yield* LocalComputerIdentity
  const spaceRepository = yield* SpaceRepository
  const crypto = yield* Crypto.Crypto
  const availability = yield* ComputerAvailability
  const pairings = yield* OuterComputerPairingRepository
  const liveness = yield* SeatLiveness
  const handOver = yield* Effect.serviceOption(SeatHandOver)
  const handingOver = Option.isSome(handOver)
    ? handOver.value.handingOver
    : Effect.succeed(false)
  const startedAt = yield* Clock.currentTimeMillis
  const toldCatchingUp = new Set<string>()
  const provideDecider = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.provideService(FleetFactRepository, facts),
      Effect.provideService(LocalComputerIdentity, local),
      Effect.provideService(ComputerAvailability, availability),
      Effect.provideService(OuterComputerPairingRepository, pairings),
      Effect.provideService(SpaceRepository, spaceRepository),
    )
  const headTargetOf = (spaceId: string) =>
    resolveManagerComputers(spaceId).pipe(
      Effect.flatMap((placement) => managerComputerTarget(placement)),
      provideDecider,
    )

  const caughtUpSinceStart = (
    spaceId: string,
    peers: ReadonlyArray<string>,
    now: number,
  ) =>
    Effect.gen(function* () {
      if (now >= startedAt + STARTED_CATCHES_UP_WITHIN_MILLIS) return true
      if ((yield* availability.reachable(peers)).size < peers.length)
        return false
      return yield* availability.caughtUp({ spaceId, peers, since: startedAt })
    })

  const spaceHeadSeats = spaceHeadSeatsOf(database)
  const seatOf = (seat: FolderHeadSeatInput) => headSeatOf(facts, seat)

  const ask = (seat: FolderHeadSeatInput) =>
    handoff
      .request({
        family: "folder",
        objectId: seat.folderId,
        spaceId: seat.spaceId,
        ownerPrincipal: seat.ownerPrincipal,
      })
      .pipe(Effect.provideService(Crypto.Crypto, crypto))

  const take = (
    seat: FolderHeadSeatInput,
    renewal?: { readonly renewWithinMs: number },
  ) =>
    heads.take(seat, renewal).pipe(Effect.provideService(Crypto.Crypto, crypto))

  const recordsForkNow = (seat: FolderHeadSeatInput) =>
    Effect.gen(function* () {
      const forked = yield* heads.unrecordedFork(seat).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.orElseSucceed(() => false),
      )
      if (!forked) return false
      const recorded = yield* Effect.result(take(seat))
      if (Result.isSuccess(recorded)) return false
      yield* Effect.logInfo(
        "A Space head seat this computer holds has a settled fork it has not recorded yet.",
        { spaceId: seat.spaceId, cause: recorded.failure.message },
      )
      return true
    })

  const takeOver = (seat: FolderHeadSeatInput) =>
    heads.takeOver(seat).pipe(Effect.provideService(Crypto.Crypto, crypto))

  const standingsFor = (seat: FolderHeadSeatInput, holder: string) =>
    Effect.gen(function* () {
      const law = yield* spaceRepository.loadCurrentLaw(seat.spaceId)
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const entitled = [
        ...new Set(
          law.replication.map((rule) => rule.subject.computer.computerId),
        ),
      ].filter((computerId) =>
        lawEntitles({
          family: "folder",
          law,
          computerId,
          owner: seat.ownerPrincipal,
          at,
        }),
      )
      return {
        ...(yield* availability.ranking(holder, entitled)),
        entitled,
      }
    })

  const queued = (seat: FolderHeadSeatInput, holder: string) =>
    database.db
      .select({ payloadJson: outerCommandOutbox.payloadJson })
      .from(outerCommandOutbox)
      .where(
        and(
          eq(outerCommandOutbox.kind, SEAT_HANDOFF_COMMAND),
          eq(outerCommandOutbox.target, seat.folderId),
        ),
      )
      .pipe(
        Effect.map((rows) =>
          rows.some((row) =>
            Option.match(
              Schema.decodeUnknownOption(QueuedHandoffJson)(row.payloadJson),
              {
                onNone: () => false,
                onSome: (payload) => payload.holder.computerId === holder,
              },
            ),
          ),
        ),
      )

  const refusals = yield* Ref.make(
    new Map<string, { readonly untilMs: number; readonly delayMs: number }>(),
  )

  const askBackingOff = (seat: FolderHeadSeatInput, holder: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const backoff = (yield* Ref.get(refusals)).get(seat.folderId)
      if (backoff !== undefined && backoff.untilMs > now) return
      const answered = yield* Effect.result(ask(seat))
      if (Result.isSuccess(answered)) {
        yield* Ref.update(refusals, (all) => {
          const next = new Map(all)
          next.delete(seat.folderId)
          return next
        })
        return
      }
      const delayMs = Math.min(
        HANDOFF_REFUSAL_BACKOFF_CEILING_MS,
        (backoff?.delayMs ?? HANDOFF_REFUSAL_BACKOFF_FLOOR_MS / 2) * 2,
      )
      yield* Ref.update(refusals, (all) =>
        new Map(all).set(seat.folderId, {
          untilMs: now + delayMs,
          delayMs,
        }),
      )
      yield* Effect.logInfo(
        "A Space head seat stays with its holder until it answers this higher-ranked computer.",
        { spaceId: seat.spaceId, holder, cause: answered.failure },
      )
    })

  const placeHeadSeats = Effect.gen(function* () {
    const me = (yield* local.current()).computerId
    const now = yield* Clock.currentTimeMillis
    const paired = new Set(
      (yield* pairings.listActivePairedComputers())
        .filter((pair) => pair.status === "active" && pair.revokedAt === null)
        .map((pair) => pair.peer.computerId),
    )
    const renewed = yield* liveness.renewalsRead
    let moved = 0
    let heldByUnpaired = false
    const due: Array<number> = []
    const renewing: Array<{
      readonly seat: FolderHeadSeatInput
      readonly current: FleetSeatEnvelope
      readonly dueAt: number
    }> = []
    for (const seat of yield* spaceHeadSeats) {
      const current = yield* Effect.result(seatOf(seat))
      if (Result.isFailure(current)) continue
      const holder = current.success.holderComputer.computerId
      if (current.success.status === "parked") {
        if (current.success.parkedFor?.computerId !== me) continue
        if (Result.isSuccess(yield* Effect.result(take(seat)))) moved += 1
        continue
      }
      const { top, held, contended, leads, entitled } = yield* standingsFor(
        seat,
        holder,
      )
      const personal = seat.ownerPrincipal.kind === "context_identity"
      const placed = personal ? yield* headTargetOf(seat.spaceId) : null
      if (placed?.dueAt != null) due.push(placed.dueAt)
      if (holder !== me && !paired.has(holder)) heldByUnpaired = true
      if (holder === me) {
        if (yield* recordsForkNow(seat))
          due.push(now + FORK_RECORD_RETRY_MILLIS)
        if (
          placed?.target.kind === "move" &&
          current.success.status === "active" &&
          paired.has(placed.target.computerId) &&
          entitled.includes(placed.target.computerId) &&
          !beingMadeHere(database, seat.spaceId) &&
          !(yield* handingOver)
        ) {
          const handed = yield* Effect.result(
            heads
              .handOff({ ...seat, target: placed.target.computerId })
              .pipe(Effect.provideService(Crypto.Crypto, crypto)),
          )
          if (Result.isSuccess(handed)) {
            moved += 1
            yield* Effect.logInfo(
              "This computer handed a Space's folder seat to the first of the Space's manager computers.",
              {
                spaceId: seat.spaceId,
                to: placed.target.computerId,
                why: placed.target.why,
              },
            )
            continue
          }
        }
        if (renewed && current.success.status === "active" && contended)
          renewing.push({
            seat,
            current: current.success,
            dueAt: leaseRenewalDueAt(
              fleetSeatLease(current.success),
              SEAT_RENEWAL,
            ),
          })
        continue
      }
      if (personal) {
        if (placed?.target.kind !== "here" || !entitled.includes(me)) continue
      } else if (top.computerId !== me || !leads) continue
      const removed = personal && !paired.has(holder)
      if (
        removed &&
        !(yield* caughtUpSinceStart(
          seat.spaceId,
          entitled.filter(
            (computerId) => computerId !== me && computerId !== holder,
          ),
          now,
        ))
      ) {
        due.push(startedAt + STARTED_CATCHES_UP_WITHIN_MILLIS)
        if (!toldCatchingUp.has(seat.folderId)) {
          toldCatchingUp.add(seat.folderId)
          yield* Effect.logInfo(
            "A removed computer's Space head seat waits until this computer, which just started, has heard what its paired computers hold: one of them may have taken the seat before the removed computer stopped.",
            { spaceId: seat.spaceId, holder },
          )
        }
        continue
      }
      if (!removed && (yield* handingOver)) continue
      if (removed || !held.reachable) {
        const silent = removed
          ? SEAT_TAKEOVER_SILENCE_MILLIS
          : yield* availability.silentFor(holder)
        if (silent < SEAT_TAKEOVER_SILENCE_MILLIS) {
          due.push(now + SEAT_TAKEOVER_SILENCE_MILLIS - silent)
          continue
        }
        const taken = yield* Effect.result(takeOver(seat))
        if (Result.isSuccess(taken)) {
          moved += 1
          continue
        }
        const possibleAt = Date.parse(taken.failure.possibleAt ?? "")
        if (Number.isFinite(possibleAt)) due.push(possibleAt)
        yield* Effect.logInfo(
          "An unreachable computer's Space head seat waits for its lease to run out.",
          { spaceId: seat.spaceId, holder, cause: taken.failure.message },
        )
        continue
      }
      if (yield* queued(seat, holder)) continue
      yield* askBackingOff(seat, holder)
      const backoff = (yield* Ref.get(refusals)).get(seat.folderId)
      if (backoff !== undefined) due.push(backoff.untilMs)
    }
    const joinsBefore =
      now + SEAT_RENEWAL_TOGETHER.renewWithinMs - SEAT_RENEWAL.renewWithinMs
    const renewNow = renewing.some((held) => held.dueAt <= now)
    for (const held of renewing) {
      if (!renewNow || held.dueAt >= joinsBefore) {
        due.push(held.dueAt)
        continue
      }
      const taken = yield* Effect.result(take(held.seat, SEAT_RENEWAL_TOGETHER))
      due.push(
        leaseRenewalDueAt(
          fleetSeatLease(
            Result.isSuccess(taken) ? taken.success.seat : held.current,
          ),
          SEAT_RENEWAL,
        ),
      )
    }
    return { moved, dueAt: Math.min(...due), heldByUnpaired }
  })

  const handNewSpace = (spaceId: string) =>
    Effect.gen(function* () {
      const me = (yield* local.current()).computerId
      const seat = (yield* spaceHeadSeats).find(
        (candidate) => candidate.spaceId === spaceId,
      )
      if (seat === undefined) return false
      const current = yield* Effect.result(seatOf(seat))
      if (
        Result.isFailure(current) ||
        current.success.holderComputer.computerId !== me ||
        current.success.status !== "active"
      )
        return false
      const target =
        seat.ownerPrincipal.kind === "context_identity"
          ? yield* headTargetOf(spaceId).pipe(
              Effect.map(({ target }) =>
                target.kind === "move" ? target.computerId : null,
              ),
            )
          : yield* standingsFor(seat, me).pipe(
              Effect.map(({ top, leads }) =>
                top.computerId === me || !leads ? null : top.computerId,
              ),
            )
      if (target === null) return false
      yield* heads
        .handOff({ ...seat, target })
        .pipe(Effect.provideService(Crypto.Crypto, crypto))
      return true
    })

  return { placeHeadSeats, handNewSpace }
})

export class SeatPlacement extends Context.Service<
  SeatPlacement,
  Effect.Success<typeof makeSeatPlacement>
>()("@outer/distro/SeatPlacement") {}

export const seatPlacementLayer = Layer.effect(SeatPlacement, makeSeatPlacement)
