import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { fleetSeatActedOnBy } from "@outer/gate/contracts/fleet-seat"
import { Cause, Clock, Effect, Option, Ref, Result } from "effect"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { endDeliveriesTo } from "#outer/journal/command-outbox"
import { TaskMove, TaskMoveRefused } from "#outer/execution-host/task-move"
import type { ComputerLeadGrant } from "@outer/gate/contracts/computer-lead"
import { leadGrantFor, pushLeadGrants } from "#outer/fleet/computer-lead"
import {
  managerComputerTaker,
  resolveManagerComputers,
} from "#outer/fleet/manager-computers"
import {
  grantedLeadSeat,
  heldLeadGrant,
  heldLeadGrants,
  LEAD_GRANT_LIVE_MILLIS,
} from "#outer/fleet/computer-lead-state"
import {
  ComputerAvailability,
  SEAT_TAKEOVER_SILENCE_MILLIS,
} from "#outer/fleet/computer-availability"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  type FleetRound,
  openFleetChanges,
  roundsOnChange,
} from "#outer/fleet/fleet-changes"
import {
  MOVES_PER_BATCH,
  moveRank,
  NEXT_BATCH_AFTER_MILLIS,
} from "#outer/fleet/move-order"
import { taskSeatsArrived } from "#outer/fleet/parked-seat"
import { type SeatDecision, seatDecisionFor } from "#outer/fleet/seat-decider"
import { type OpenTask, openTasks, taskSeatOf } from "#outer/fleet/seat-drain"
import { SeatHandOver } from "#outer/fleet/seat-hand-over"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  type AttemptSchedulerAdmissionRequirements,
  AttemptSchedulerService,
} from "#outer/task/invocation/scheduler-contracts"
import * as Crypto from "@outer/utils/crypto"

const REFUSED_RETRY_LONGEST_MILLIS = 300_000
const CATCHING_UP_RETRY_MILLIS = 1_000

type Held = OpenTask & {
  readonly holder: string
  readonly waitedOn: boolean
  readonly objectId: string
  readonly decision: SeatDecision
  readonly granted: boolean
}

function inBatchOrder(held: ReadonlyArray<Held>) {
  return held.toSorted(
    (left, right) =>
      moveRank(left) - moveRank(right) ||
      (left.dueAt ?? "").localeCompare(right.dueAt ?? "") ||
      left.taskId.localeCompare(right.taskId),
  )
}

export function awayTaskTaker(input: {
  readonly spaceId: string
  readonly holder: string
  readonly me: string
  readonly reachable: ReadonlySet<string>
}) {
  return resolveManagerComputers(input.spaceId).pipe(
    Effect.map((placement) =>
      managerComputerTaker({
        placement,
        away: input.holder,
        awake: [input.me, ...input.reachable],
      }),
    ),
  )
}

const makeAwayComputerTasks = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const availability = yield* ComputerAvailability
  const spaceRepository = yield* SpaceRepository
  const moves = yield* TaskMove
  const scheduler = yield* AttemptSchedulerService
  const handOver = yield* SeatHandOver
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  const crypto = yield* Effect.context<Crypto.Crypto>()
  const stores = yield* Effect.context<
    FleetFactRepository | SqliteGatewayDatabase
  >()
  const refused = new Map<
    string,
    {
      readonly retryAt: number
      readonly delayMillis: number
      readonly reason: string
    }
  >()
  const toldCatchingUp = new Set<string>()
  const toldNotSilent = new Set<string>()
  const headAway = yield* Ref.make(false)

  const round = Effect.gen(function* () {
    if (yield* handOver.handingOver) return null
    yield* Ref.set(headAway, false)
    const me = (yield* local.current()).computerId
    const peers = [
      ...new Set(
        (yield* pairings.listActivePairedComputers())
          .filter((pair) => pair.status === "active" && pair.revokedAt === null)
          .map((pair) => pair.peer.computerId),
      ),
    ]
    const reachable = yield* availability.reachable(peers)
    const grants = (yield* heldLeadGrants).filter(
      (grant) => grant.seat.family === "task" && grant.taker === me,
    )
    const gone = new Set([
      ...peers.filter((computerId) => !reachable.has(computerId)),
      ...grants.map((grant) => grant.seat.holder),
    ])
    if (gone.size === 0) {
      refused.clear()
      toldCatchingUp.clear()
      toldNotSilent.clear()
      return null
    }
    const waited = new Set(
      (yield* database.db
        .select({ target: outerCommandOutbox.target })
        .from(outerCommandOutbox)
        .all()).map((row) => row.target),
    )
    const decisions = new Map<string, SeatDecision>()
    const held: Array<Held> = []
    for (const task of yield* openTasks) {
      const decided = yield* Effect.result(taskSeatOf(task))
      if (Result.isFailure(decided)) continue
      const seat = decided.success.seat
      const holder = fleetSeatActedOnBy(seat)
      if (
        (seat.status === "parked" && seat.holderComputer.computerId === me) ||
        !gone.has(holder)
      )
        continue
      const decision =
        decisions.get(task.spaceId) ??
        (yield* spaceRepository.loadSpaceOwner(task.spaceId).pipe(
          Effect.flatMap((owner) =>
            seatDecisionFor({
              owner,
              spaceId: task.spaceId,
              family: "task",
            }).pipe(
              Effect.provideService(LocalComputerIdentity, local),
              Effect.provideService(ComputerAvailability, availability),
              Effect.provideService(OuterComputerPairingRepository, pairings),
            ),
          ),
          Effect.orElseSucceed((): SeatDecision => ({ kind: "undecided" })),
        ))
      decisions.set(task.spaceId, decision)
      if (decision.kind === "undecided") continue
      const granted =
        decision.kind === "follows" &&
        decision.personId !== null &&
        Option.isSome(
          yield* heldLeadGrant({
            family: "task",
            objectId: seat.object.objectId,
            holder,
          }),
        )
      if (decision.kind === "follows" && !granted) {
        if (decision.personId === null && gone.has(decision.lead))
          yield* Ref.set(headAway, true)
        continue
      }
      held.push({
        ...task,
        holder,
        waitedOn: waited.has(task.taskId),
        objectId: seat.object.objectId,
        decision,
        granted,
      })
    }
    const notSilentYet = new Map<string, number>()
    for (const computerId of new Set(held.map((task) => task.holder))) {
      const silent = yield* availability.silentFor(computerId)
      if (silent < SEAT_TAKEOVER_SILENCE_MILLIS)
        notSilentYet.set(computerId, SEAT_TAKEOVER_SILENCE_MILLIS - silent)
      else toldNotSilent.delete(computerId)
    }
    const waitFor = (task: Held) =>
      task.granted ? undefined : notSilentYet.get(task.holder)
    const now = yield* Clock.currentTimeMillis
    const due: Array<number> = []
    for (const holder of new Set(held.map((task) => task.holder))) {
      const waits = held.flatMap((task) => {
        const waitMillis = task.holder === holder ? waitFor(task) : undefined
        return waitMillis === undefined ? [] : [waitMillis]
      })
      if (waits.length === 0) continue
      const waitMillis = Math.min(...waits)
      due.push(now + waitMillis)
      if (toldNotSilent.has(holder)) continue
      toldNotSilent.add(holder)
      yield* Effect.logInfo(
        "A paired computer this computer has not heard from lately holds Tasks; they wait until it has been silent long enough to be away, or until it is heard.",
        { holder, waitMillis },
      )
    }
    let moved = 0
    let more = false
    const takenFrom = new Set<string>()
    const catchingUp = new Set<string>()
    const toGrant = new Map<
      string,
      { readonly personId: string; readonly grants: Array<ComputerLeadGrant> }
    >()
    for (const task of inBatchOrder(held)) {
      if (waitFor(task) !== undefined) continue
      const prior = refused.get(task.taskId)
      if (prior !== undefined && prior.retryAt > now) {
        due.push(prior.retryAt)
        continue
      }
      if (catchingUp.has(task.spaceId)) continue
      const decision = task.decision
      const taker =
        task.granted ||
        (decision.kind === "decides" && decision.personId === null)
          ? Option.some(me)
          : yield* awayTaskTaker({
              spaceId: task.spaceId,
              holder: task.holder,
              me,
              reachable,
            }).pipe(
              Effect.provideService(SpaceRepository, spaceRepository),
              Effect.provideService(LocalComputerIdentity, local),
              Effect.provideService(OuterComputerPairingRepository, pairings),
              Effect.provideService(ComputerAvailability, availability),
              Effect.option,
            )
      const chosen = Option.getOrUndefined(taker)
      if (
        decision.kind === "decides" &&
        decision.personId !== null &&
        chosen !== undefined &&
        chosen !== me
      ) {
        const seat = {
          family: "task" as const,
          objectId: task.objectId,
          spaceId: task.spaceId,
          holder: task.holder,
        }
        if (Option.isSome(yield* grantedLeadSeat(seat))) continue
        const grant = yield* leadGrantFor({
          personId: decision.personId,
          seat,
          purpose: "away",
          taker: chosen,
        })
        if (Option.isNone(grant)) continue
        const pending = toGrant.get(chosen) ?? {
          personId: decision.personId,
          grants: [],
        }
        pending.grants.push(grant.value)
        toGrant.set(chosen, pending)
        continue
      }
      if (chosen !== me) continue
      if (moved >= MOVES_PER_BATCH) {
        more = true
        break
      }
      const computer = yield* pairedComputerName(pairings, task.holder)
      const outcome = yield* moves
        .move({
          taskId: task.taskId,
          reason: `${computer} is away, so this computer, the next of its Space's manager computers that is up, takes it over.`,
          holderAway: true,
          commandKey: `away-computer:${task.taskId}:${task.holder}`,
          author: { kind: "runtime", personId: task.personId },
        })
        .pipe(Effect.provide(crypto), Effect.result)
      if (Result.isFailure(outcome)) {
        const failure = outcome.failure
        if (
          failure instanceof TaskMoveRefused &&
          failure.reason === "catching_up"
        ) {
          catchingUp.add(task.spaceId)
          refused.delete(task.taskId)
          due.push(now + CATCHING_UP_RETRY_MILLIS)
          if (!toldCatchingUp.has(task.spaceId)) {
            toldCatchingUp.add(task.spaceId)
            yield* Effect.logInfo(
              "An away computer's Tasks wait until this computer has heard from its other paired computers; it tries again each round.",
              {
                spaceId: task.spaceId,
                holder: task.holder,
                cause: failure.message,
              },
            )
          }
          continue
        }
        const delayMillis = Math.min(
          (prior?.delayMillis ?? NEXT_BATCH_AFTER_MILLIS * 4) * 2,
          REFUSED_RETRY_LONGEST_MILLIS,
        )
        const possibleAt =
          failure instanceof TaskMoveRefused &&
          typeof failure.possibleAt === "string"
            ? Date.parse(failure.possibleAt)
            : Number.NaN
        const retryAt = Number.isFinite(possibleAt)
          ? possibleAt
          : now + delayMillis
        const reason =
          failure instanceof TaskMoveRefused ? failure.reason : "failed"
        if (prior?.reason !== reason)
          yield* Effect.logInfo(
            "An away computer's Task could not be taken over yet; it is tried again later.",
            {
              taskId: task.taskId,
              holder: task.holder,
              reason,
              retryAt: new Date(retryAt).toISOString(),
              cause: failure instanceof Error ? failure.message : failure,
            },
          )
        refused.set(task.taskId, { retryAt, delayMillis, reason })
        due.push(retryAt)
        continue
      }
      refused.delete(task.taskId)
      moved += 1
      takenFrom.add(task.holder)
      if (outcome.success.cutOff !== undefined)
        yield* scheduler
          .endTakenOver({ taskId: task.taskId, ...outcome.success.cutOff })
          .pipe(Effect.provide(admission))
    }
    for (const holder of takenFrom)
      yield* endDeliveriesTo(database, {
        computerId: holder,
        why: "This computer took the Task over from the away computer the command was on its way to, so it goes to the Task's new holder.",
      })
    for (const [taker, pending] of toGrant) {
      const pushed = yield* Effect.result(
        pushLeadGrants({
          personId: pending.personId,
          taker,
          grants: pending.grants,
        }).pipe(
          Effect.provideService(OuterComputerPairingRepository, pairings),
          Effect.provideService(LocalComputerIdentity, local),
        ),
      )
      yield* Effect.logInfo(
        "The lead granted an away computer's Tasks to the computer that takes them over.",
        {
          taker,
          tasks: pending.grants.length,
          delivered: Result.isSuccess(pushed),
        },
      )
      due.push(now + LEAD_GRANT_LIVE_MILLIS)
    }
    if (moved > 0) yield* taskSeatsArrived
    if (moved > 0)
      yield* Effect.logInfo(
        `This computer took over ${moved} Tasks from computers that are away.`,
        { gone: [...gone], more },
      )
    if (more) due.push(now + NEXT_BATCH_AFTER_MILLIS)
    return due.length === 0 ? null : Math.min(...due)
  })

  return {
    round: round.pipe(Effect.provide(stores)),
    localWakes: Ref.get(headAway),
  }
})

export function startAwayComputerTasks() {
  return Effect.gen(function* () {
    const hub = yield* openFleetChanges(yield* SqliteGatewayDatabase)
    const { round, localWakes } = yield* makeAwayComputerTasks
    yield* roundsOnChange({
      hub,
      settleMillis: {
        reachability: 1_000,
        paired: 1_000,
        lead: 250,
        local: 1_000,
        "head-seats-local": 1_000,
      },
      atOnce: ["paired"],
      localWakes,
      name: "fleet.move-away-computer-tasks",
      round: round.pipe(
        Effect.map((dueAt): FleetRound => ({ unsettled: false, dueAt })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not take over the Tasks of a computer that is away yet.",
                Cause.squash(cause),
              ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
        ),
      ),
    }).pipe(Effect.forkScoped)
  })
}
