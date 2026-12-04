import { pairedComputerName } from "#outer/computers/pairing-repository"
import {
  carryNotUnderstood,
  carryNotUnderstoodReason,
} from "#outer/fleet/harness-session-carry"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Clock, Effect, Option, Result } from "effect"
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
import { peerHeard } from "#outer/fleet/peer-protocol"
import {
  recordHandBacks,
  registerHandBackNow,
  wantedHandBacks,
} from "#outer/fleet/hand-back"
import {
  MOVES_PER_BATCH,
  moveRank,
  NEXT_BATCH_AFTER_MILLIS,
} from "#outer/fleet/move-order"
import {
  type ManagerComputerTarget,
  managerComputerTarget,
  noteUnreached,
  resolveManagerComputers,
} from "#outer/fleet/manager-computers"
import {
  askToTake,
  liveAttemptTasks,
  type OpenTask,
  openTasks,
  taskSeatOf,
} from "#outer/fleet/seat-drain"
import {
  HANDING_OVER_FOR_MILLIS,
  SeatHandOver,
} from "#outer/fleet/seat-hand-over"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { commandsForMovedSeatsTriedAgain } from "#outer/journal/command-outbox"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { TaskCommandService } from "#outer/task/commands/service"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import * as Crypto from "@outer/utils/crypto"

const PENDING_RETRY_MILLIS = 5_000
const KEPT_TOLD_REMEMBERED = 1024
const keptTold = new Set<string>()

const keptToldOnce = (key: string) => {
  if (keptTold.has(key)) return false
  if (keptTold.size >= KEPT_TOLD_REMEMBERED) keptTold.clear()
  keptTold.add(key)
  return true
}
const PARK_ASKED_AGAIN_FIRST_MILLIS = 5_000
const PARK_ASKED_AGAIN_LAST_MILLIS = 300_000
const PARK_ASKED_STEADILY_FOR_MILLIS = 60_000

type HandedTask = Parameters<typeof askToTake>[0]["handed"][number]

type UntakenPark = {
  readonly handed: HandedTask
  readonly since: number
  readonly askAt: number
  readonly waitMillis: number
  readonly carried: boolean
  readonly unanswered?: true
}

const placedFirst = (left: OpenTask, right: OpenTask) =>
  Number(right.declared) - Number(left.declared) ||
  Number(taskAlwaysOn(right)) - Number(taskAlwaysOn(left)) ||
  (left.dueAt ?? "~").localeCompare(right.dueAt ?? "~") ||
  left.taskId.localeCompare(right.taskId)

const makeRePlacement = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const availability = yield* ComputerAvailability
  const spaceRepository = yield* SpaceRepository
  const taskSeats = yield* TaskSeatHandoff
  const commands = yield* TaskCommandService
  const handOver = yield* SeatHandOver
  const context = yield* Effect.context<
    | FleetFactRepository
    | SqliteGatewayDatabase
    | Crypto.Crypto
    | OuterComputerPairingRepository
    | LocalComputerIdentity
    | AttemptSchedulerService
  >()
  const pending = new Set<string>()
  const untaken = new Map<string, UntakenPark>()
  let parksRead = false
  let reachableBefore: string | undefined
  let managedDueAt: number | null = null

  const noHandBacks = Clock.currentTimeMillis.pipe(
    Effect.flatMap((at) =>
      recordHandBacks(database, {
        goingBack: new Map(),
        handed: new Set(),
        at,
      }),
    ),
  )

  const parkedBy = (
    task: { readonly taskId: string; readonly spaceId: string },
    me: string,
  ) =>
    Effect.result(taskSeatOf(task)).pipe(
      Effect.map((decided) => {
        if (Result.isFailure(decided)) return undefined
        const { seat, binding } = decided.success
        const successor = seat.parkedFor?.computerId
        return seat.status !== "parked" ||
          seat.holderComputer.computerId !== me ||
          successor === undefined ||
          successor === me
          ? undefined
          : ({
              successor,
              seat: {
                family: "task",
                spaceId: task.spaceId,
                objectId: task.taskId,
                park: {
                  streamId: binding.authorStreamHead.streamId,
                  sequence: binding.authorStreamHead.sequence,
                },
              },
            } satisfies HandedTask)
      }),
    )

  const takeBack = (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly successor: string
  }) =>
    Effect.gen(function* () {
      const owner = yield* spaceRepository.loadSpaceOwner(input.spaceId)
      yield* taskSeats.take({
        taskId: input.taskId,
        spaceId: input.spaceId,
        ownerPrincipal: owner,
      })
      yield* Effect.logInfo(
        "This computer took back a Task it had parked for a computer that stopped answering before taking it.",
        { taskId: input.taskId, successor: input.successor },
      )
      return true
    }).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "A Task this computer parked for a computer that stopped answering stays parked until that computer answers or its park can be taken back.",
          { taskId: input.taskId, successor: input.successor, cause },
        ).pipe(Effect.as(false)),
      ),
    )

  const askedLater = (
    answers: ReadonlyArray<{
      readonly successor: string
      readonly answered: boolean
      readonly leaving: boolean
    }>,
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const leaving = new Set(
          answers
            .filter((answer) => answer.leaving)
            .map((answer) => answer.successor),
        )
        const asked = new Map(
          answers.map((answer) => [answer.successor, answer.answered]),
        )
        for (const [taskId, park] of untaken) {
          if (leaving.has(park.handed.successor)) {
            untaken.set(taskId, {
              handed: park.handed,
              since: park.since,
              askAt: now + HANDING_OVER_FOR_MILLIS,
              waitMillis: PARK_ASKED_AGAIN_FIRST_MILLIS,
              carried: park.carried,
            })
            continue
          }
          const answered = asked.get(park.handed.successor)
          if (answered === undefined) continue
          if (answered) {
            if (park.unanswered === true) {
              const { unanswered: _unanswered, ...heard } = park
              untaken.set(taskId, heard)
            }
            continue
          }
          const waitMillis = Math.min(
            Math.max(park.waitMillis, PARK_ASKED_AGAIN_FIRST_MILLIS) * 2,
            PARK_ASKED_AGAIN_LAST_MILLIS,
          )
          untaken.set(taskId, {
            ...park,
            askAt: now + waitMillis,
            waitMillis,
            unanswered: true,
          })
        }
      }),
    )

  const parkIdle = (input: {
    readonly task: OpenTask
    readonly owner: OwnerPrincipalRef
    readonly successor: string
  }) =>
    Effect.result(
      commands.withTaskLease(
        input.task.taskId,
        Effect.gen(function* () {
          if ((yield* liveAttemptTasks).has(input.task.taskId))
            return Option.none<HandedTask>()
          const notUnderstood = yield* carryNotUnderstood({
            taskId: input.task.taskId,
            computerId: (yield* local.current()).computerId,
            successorId: input.successor,
          })
          const told = `${input.task.taskId}\u0000${input.successor}\u0000${Option.match(notUnderstood, { onNone: () => "", onSome: (entry) => entry.id })}`
          if (Option.isSome(notUnderstood) && !keptToldOnce(told))
            return Option.none<HandedTask>()
          if (Option.isSome(notUnderstood)) {
            yield* Effect.logInfo(
              carryNotUnderstoodReason({
                computer: yield* pairedComputerName(pairings, input.successor),
                rule: notUnderstood.value,
              }),
              {
                taskId: input.task.taskId,
                computer: input.successor,
                rule: notUnderstood.value.id,
              },
            )
            return Option.none<HandedTask>()
          }
          const decision = yield* taskSeats.park({
            taskId: input.task.taskId,
            spaceId: input.task.spaceId,
            ownerPrincipal: input.owner,
            successor: input.successor,
          })
          return Option.some<HandedTask>({
            successor: input.successor,
            seat: {
              family: "task",
              spaceId: input.task.spaceId,
              objectId: input.task.taskId,
              park: {
                streamId: decision.binding.authorStreamHead.streamId,
                sequence: decision.binding.authorStreamHead.sequence,
              },
            },
          })
        }),
      ),
    )

  const handBackNow = (taskId: string) =>
    Effect.gen(function* () {
      if (yield* handOver.handingOver) return
      const task = (yield* openTasks).find((each) => each.taskId === taskId)
      if (task === undefined) return
      const me = (yield* local.current()).computerId
      const decided = yield* Effect.result(taskSeatOf(task))
      if (
        Result.isFailure(decided) ||
        decided.success.seat.holderComputer.computerId !== me ||
        decided.success.seat.status !== "active"
      )
        return
      const placed = yield* resolveManagerComputers(task.spaceId).pipe(
        Effect.flatMap((placement) => managerComputerTarget(placement)),
        Effect.provideService(ComputerAvailability, availability),
        Effect.provideService(SpaceRepository, spaceRepository),
      )
      if (placed.target.kind !== "move") return
      const successor = placed.target.computerId
      if (!(yield* availability.reachable([successor])).has(successor)) return
      const owner = yield* Effect.option(
        spaceRepository.loadSpaceOwner(task.spaceId),
      )
      if (Option.isNone(owner)) return
      const parked = yield* parkIdle({ task, owner: owner.value, successor })
      if (Result.isFailure(parked) || Option.isNone(parked.success)) return
      const now = yield* Clock.currentTimeMillis
      untaken.set(taskId, {
        handed: parked.success.value,
        since: now,
        askAt: now + PARK_ASKED_AGAIN_FIRST_MILLIS,
        waitMillis: PARK_ASKED_AGAIN_FIRST_MILLIS,
        carried: true,
      })
      const pairs = (yield* pairings.listActivePairedComputers()).filter(
        (pair) => pair.status === "active" && pair.revokedAt === null,
      )
      const answers = yield* askToTake({
        pairs,
        handed: [parked.success.value],
        staying: true,
      })
      yield* askedLater(answers)
      const taken = answers.reduce((sum, answer) => sum + answer.taken, 0)
      yield* Effect.logInfo(
        `This computer handed a Task something was waiting on to the computer now first in its order, ahead of its round; it took ${taken}.`,
        { taskId, successor },
      )
      if (taken > 0) yield* commandsForMovedSeatsTriedAgain(database)
    })

  yield* registerHandBackNow(database, (taskId) =>
    handBackNow(taskId).pipe(
      Effect.provide(context),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logInfo(
              "A Task something was waiting on could not be handed back ahead of its round; its round hands it over.",
              { taskId, cause: Cause.pretty(cause) },
            ),
      ),
    ),
  )

  const round = Effect.gen(function* () {
    if (yield* handOver.handingOver) {
      yield* noHandBacks
      return
    }
    const me = (yield* local.current()).computerId
    const pairs = (yield* pairings.listActivePairedComputers()).filter(
      (pair) => pair.status === "active" && pair.revokedAt === null,
    )
    const peers = [...new Set(pairs.map((pair) => pair.peer.computerId))]
    const answering = yield* availability.reachable(peers)
    const away = yield* availability.away(peers)
    noteUnreached({
      database,
      peers,
      answering: new Set(peers.filter((peer) => !away.has(peer))),
      now: yield* Clock.currentTimeMillis,
    })
    const reachable = [...answering]
      .filter((computerId) => peerHeard(database, computerId))
      .toSorted()
    const reachableNow = reachable.join(" ")
    const cameBack =
      reachableBefore !== undefined && reachableBefore !== reachableNow
    reachableBefore = reachableNow
    const open = yield* openTasks
    const managed = new Map<string, ManagerComputerTarget>()
    const managedSpaces = new Map<
      string,
      Effect.Success<ReturnType<typeof managerComputerTarget>>
    >()
    managedDueAt = null
    for (const task of open) {
      const decided = yield* Effect.result(taskSeatOf(task))
      if (
        Result.isFailure(decided) ||
        decided.success.seat.holderComputer.computerId !== me ||
        decided.success.seat.status !== "active"
      )
        continue
      const known = managedSpaces.get(task.spaceId)
      const placed =
        known ??
        (yield* resolveManagerComputers(task.spaceId).pipe(
          Effect.flatMap((placement) => managerComputerTarget(placement)),
          Effect.provideService(ComputerAvailability, availability),
          Effect.provideService(SpaceRepository, spaceRepository),
        ))
      managedSpaces.set(task.spaceId, placed)
      if (placed.dueAt !== null)
        managedDueAt =
          managedDueAt === null
            ? placed.dueAt
            : Math.min(managedDueAt, placed.dueAt)
      managed.set(task.taskId, placed.target)
    }
    const wanted = yield* wantedHandBacks(database)
    const candidates = open
      .filter((task) => managed.get(task.taskId)?.kind === "move")
      .map((task) => ({
        task,
        rank: moveRank({ ...task, waitedOn: wanted.has(task.taskId) }),
      }))
      .toSorted(
        (left, right) =>
          left.rank - right.rank || placedFirst(left.task, right.task),
      )
      .map((ranked) => ranked.task)
    if (peers.length === 0) {
      yield* noHandBacks
      return
    }
    const running =
      candidates.length === 0 ? new Set<string>() : yield* liveAttemptTasks
    const now = yield* Clock.currentTimeMillis
    const goingBack = new Map<string, string>()
    const movable: Array<{
      readonly task: OpenTask
      readonly owner: OwnerPrincipalRef
      readonly successor: string
    }> = []
    for (const task of candidates) {
      const decided = yield* Effect.result(taskSeatOf(task))
      if (
        Result.isFailure(decided) ||
        decided.success.seat.holderComputer.computerId !== me ||
        decided.success.seat.status !== "active"
      ) {
        pending.delete(task.taskId)
        continue
      }
      const owner = yield* Effect.option(
        spaceRepository.loadSpaceOwner(task.spaceId),
      )
      if (Option.isNone(owner)) continue
      const target = managed.get(task.taskId)
      const successor = target?.kind === "move" ? target.computerId : undefined
      if (
        successor === undefined ||
        successor === me ||
        !reachable.includes(successor)
      ) {
        pending.delete(task.taskId)
        continue
      }
      if (running.has(task.taskId)) {
        pending.add(task.taskId)
        continue
      }
      movable.push({ task, owner: owner.value, successor })
    }
    for (const { task, successor } of movable)
      goingBack.set(task.taskId, successor)
    for (const [taskId, park] of untaken)
      goingBack.set(taskId, park.handed.successor)
    yield* recordHandBacks(database, {
      goingBack,
      handed: new Set(),
      at: now,
    })
    if (cameBack)
      for (const [taskId, park] of untaken)
        if (reachable.includes(park.handed.successor))
          untaken.set(taskId, {
            handed: park.handed,
            since: park.since,
            askAt: Math.min(park.askAt, now),
            waitMillis: PARK_ASKED_AGAIN_FIRST_MILLIS,
            carried: park.carried,
          })
    if (!parksRead || cameBack) {
      parksRead = true
      for (const task of open) {
        if (untaken.has(task.taskId)) continue
        const parked = yield* parkedBy(task, me)
        if (parked !== undefined)
          untaken.set(task.taskId, {
            handed: parked,
            since: now,
            askAt: now,
            waitMillis: PARK_ASKED_AGAIN_FIRST_MILLIS,
            carried: false,
          })
      }
    }
    const askedAgain: Array<HandedTask> = []
    const carriedNow: Array<HandedTask> = []
    const stillOpen = new Set(open.map((task) => task.taskId))
    let landed = 0
    for (const [taskId, park] of untaken) {
      const parked = stillOpen.has(taskId)
        ? yield* parkedBy({ taskId, spaceId: park.handed.seat.spaceId }, me)
        : undefined
      if (parked === undefined || parked.successor !== park.handed.successor) {
        untaken.delete(taskId)
        landed += 1
        continue
      }
      const leaving =
        (yield* availability.handingOverUntil(parked.successor)) !== null
      if (leaving || !reachable.includes(parked.successor)) {
        if (
          !leaving &&
          (yield* availability.silentFor(parked.successor)) >=
            SEAT_TAKEOVER_SILENCE_MILLIS
        ) {
          const back = yield* takeBack({
            taskId,
            spaceId: park.handed.seat.spaceId,
            successor: parked.successor,
          })
          if (back) {
            untaken.delete(taskId)
            continue
          }
        }
        untaken.set(taskId, {
          handed: parked,
          since: now,
          askAt: now + PARK_ASKED_AGAIN_FIRST_MILLIS,
          waitMillis: PARK_ASKED_AGAIN_FIRST_MILLIS,
          carried: park.carried,
        })
        continue
      }
      if (park.askAt > now) continue
      untaken.set(taskId, {
        ...park,
        handed: parked,
        askAt: now + park.waitMillis,
        waitMillis:
          park.unanswered === true
            ? park.waitMillis
            : now - park.since < PARK_ASKED_STEADILY_FOR_MILLIS
              ? PARK_ASKED_AGAIN_FIRST_MILLIS
              : Math.min(park.waitMillis * 2, PARK_ASKED_AGAIN_LAST_MILLIS),
        carried: true,
      })
      if (park.carried) askedAgain.push(parked)
      else carriedNow.push(parked)
    }
    let remaining = movable
    while (remaining.length > 0) {
      if (yield* handOver.handingOver) break
      const wantedNow = yield* wantedHandBacks(database)
      const ordered = remaining.toSorted(
        (left, right) =>
          Number(wantedNow.has(right.task.taskId)) -
          Number(wantedNow.has(left.task.taskId)),
      )
      const batch: Array<HandedTask> = []
      const behind: typeof movable = []
      for (const entry of ordered) {
        if (batch.length >= MOVES_PER_BATCH) {
          behind.push(entry)
          continue
        }
        const parked = yield* parkIdle(entry)
        if (Result.isFailure(parked)) continue
        if (Option.isNone(parked.success)) {
          pending.add(entry.task.taskId)
          continue
        }
        pending.delete(entry.task.taskId)
        batch.push(parked.success.value)
      }
      remaining = behind
      const at = yield* Clock.currentTimeMillis
      for (const each of batch)
        untaken.set(each.seat.objectId, {
          handed: each,
          since: at,
          askAt: at + PARK_ASKED_AGAIN_FIRST_MILLIS,
          waitMillis: PARK_ASKED_AGAIN_FIRST_MILLIS,
          carried: true,
        })
      const batchIds = new Set(batch.map((each) => each.seat.objectId))
      yield* recordHandBacks(database, {
        goingBack: new Map([
          ...remaining.map(
            (entry) => [entry.task.taskId, entry.successor] as const,
          ),
          ...[...untaken].map(
            ([taskId, park]) => [taskId, park.handed.successor] as const,
          ),
        ]),
        handed: batchIds,
        at,
      })
      if (batch.length > 0) {
        const answers = yield* askToTake({
          pairs,
          handed: batch,
          staying: true,
        })
        yield* askedLater(answers)
        const taken = answers.reduce((sum, answer) => sum + answer.taken, 0)
        landed += taken
        yield* Effect.logInfo(
          `This computer handed ${batch.length} Tasks to the computer now first in their order; it took ${taken}.`,
          {
            pending: pending.size,
            behind: remaining.length,
            waitedOn: [...batchIds].filter((taskId) => wantedNow.has(taskId))
              .length,
            tasks: [...batchIds],
          },
        )
      }
      if (remaining.length > 0) yield* Effect.sleep(NEXT_BATCH_AFTER_MILLIS)
    }
    for (const [again, carry] of [
      [askedAgain, false],
      [carriedNow, true],
    ] as const) {
      if (again.length === 0) continue
      const answers = yield* askToTake({
        pairs,
        handed: again,
        staying: true,
        carry,
      })
      yield* askedLater(answers)
      const taken = answers.reduce((sum, answer) => sum + answer.taken, 0)
      landed += taken
      yield* Effect.logInfo(
        `This computer asked again for ${again.length} Tasks it handed over and that were not taken yet; ${taken} were taken now.`,
        {
          carried: carry,
          reasons: answers.flatMap((answer) => answer.reasons).slice(0, 8),
        },
      )
    }
    if (landed > 0) yield* commandsForMovedSeatsTriedAgain(database)
  }).pipe(Effect.provide(context))

  return {
    round,
    pending: Effect.sync(() => pending.size > 0),
    askAgainAt: Effect.sync(() => {
      const due = [
        ...[...untaken.values()].map((park) => park.askAt),
        ...(managedDueAt === null ? [] : [managedDueAt]),
      ]
      return due.length === 0 ? null : Math.min(...due)
    }),
  }
})

export function startRePlacement() {
  return Effect.gen(function* () {
    const hub = yield* openFleetChanges(yield* SqliteGatewayDatabase)
    const { round, pending, askAgainAt } = yield* makeRePlacement
    yield* roundsOnChange({
      hub,
      settleMillis: {
        local: 1_000,
        attempt: 500,
        pulled: 1_000,
        "pulled-by-name": 1_000,
        reachability: 1_000,
        lead: 1_000,
      },
      atOnce: ["paired"],
      localWakes: Effect.succeed(true),
      name: "fleet.re-place-tasks",
      round: round.pipe(
        Effect.andThen(Effect.all([pending, askAgainAt])),
        Effect.flatMap(([waiting, again]) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((now): FleetRound => {
              const retryAt = waiting ? now + PENDING_RETRY_MILLIS : null
              return {
                unsettled: false,
                dueAt:
                  retryAt === null
                    ? again
                    : again === null
                      ? retryAt
                      : Math.min(retryAt, again),
              }
            }),
          ),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not place its Tasks again after a change yet.",
                Cause.squash(cause),
              ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
        ),
      ),
    }).pipe(Effect.forkScoped)
  })
}
