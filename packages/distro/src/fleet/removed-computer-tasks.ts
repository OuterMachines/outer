import { leadDecisionForPerson } from "#outer/fleet/computer-lead"
import {
  currentComputerMember,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull } from "drizzle-orm"
import { Cause, Clock, Effect, Option, PubSub, Result } from "effect"
import { editsLostWithRemovedComputer } from "#outer/execution-core/recover"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { TaskMove, TaskMoveRefused } from "#outer/execution-host/task-move"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  FLEET_ROUND_SPACING_MILLIS,
  type FleetRound,
  openFleetChanges,
  roundsOnChange,
} from "#outer/fleet/fleet-changes"
import { PersonMembers } from "#outer/fleet/person-members"
import { SeatedObjectAuthorityError } from "#outer/fleet/seated-object-authority"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { journalSpaceScope } from "#outer/journal/entry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerRemovals } from "#outer/computers/computer-pairing-service"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import {
  SpaceRepository,
  SpaceRepositoryError,
} from "#outer/spaces/space-repository"
import {
  type AttemptSchedulerAdmissionRequirements,
  AttemptSchedulerService,
} from "#outer/task/invocation/scheduler-contracts"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

const REMOVED_COMPUTER_RETRY_LONGEST_MILLIS = 300_000

type Held = {
  readonly taskId: string
  readonly spaceId: string
  readonly holder: string
  readonly personId: string
  readonly answerer: string
  readonly parked: boolean
  readonly seat: string
}

type Asked =
  | { readonly kind: "moved" }
  | {
      readonly kind: "waits"
      readonly reason: string
      readonly message: string
      readonly possibleAt: number | null
    }

type Excluded = {
  readonly personId: string
}

type Waiting = {
  readonly seat: string
  readonly answererAway: boolean
  readonly leftTo: string
  readonly retryAt: number
  readonly onLocalChange: boolean
  readonly backoffMillis: number
  readonly told: string
}

const makeRemovedComputerTasks = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const members = yield* PersonMembers
  const moves = yield* TaskMove
  const tasks = yield* TaskQueryService
  const scheduler = yield* AttemptSchedulerService
  const availability = yield* ComputerAvailability
  const seats = yield* TaskSeatHandoff
  const spaceRepository = yield* SpaceRepository
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  const crypto = yield* Effect.context<Crypto.Crypto>()
  const cleared = new Set<string>()
  const waiting = new Map<string, Waiting>()
  const wokenFor = new Set<string>()
  let pairedAs: string | null = null

  const excludedComputers = (me: string) =>
    Effect.gen(function* () {
      const pairs = yield* pairings.listPairedComputers({})
      const activePairs = pairs.filter((pair) => pair.status === "active")
      const active = new Set(activePairs.map((pair) => pair.peer.computerId))
      for (const computerId of active) cleared.delete(computerId)
      const excluded = new Map<string, Excluded>()
      const people = yield* database.db
        .select({ personId: outerContextIdentities.contextIdentityId })
        .from(outerContextIdentities)
        .all()
      for (const { personId } of people) {
        const view = yield* Effect.result(members.view(personRef(personId)))
        if (
          Result.isFailure(view) ||
          currentComputerMember(view.success, me) === undefined
        )
          continue
        for (const standing of view.success.standings) {
          if (standing.member.kind !== "computer") continue
          const computerId = standing.member.computerId
          if (
            standing.until === null ||
            computerId === me ||
            active.has(computerId) ||
            cleared.has(computerId) ||
            excluded.has(computerId) ||
            currentComputerMember(view.success, computerId) !== undefined
          )
            continue
          excluded.set(computerId, { personId })
        }
      }
      return {
        excluded,
        pairing: activePairs
          .map((pair) => pair.pairId)
          .sort()
          .join(" "),
      }
    })

  const moveOff = (held: Held) =>
    Effect.gen(function* () {
      const task = yield* tasks.getTask(held.taskId)
      if (Option.isNone(task)) return { kind: "moved" } satisfies Asked
      const computer = yield* pairedComputerName(pairings, held.holder)
      const moved = yield* moves.move({
        taskId: held.taskId,
        reason: `${computer} was removed from your computers, so this computer takes the Task over. ${editsLostWithRemovedComputer(computer)}`,
        tellNextAttempt: true,
        holderAway: true,
        removedHolder: held.holder,
        commandKey: `removed-computer:${held.taskId}:${held.holder}`,
        author: { kind: "runtime", personId: held.personId },
      })
      yield* Effect.logInfo(
        "A Task held by a removed computer moved to this computer.",
        {
          taskId: held.taskId,
          holder: held.holder,
          cutOff: moved.cutOff?.attemptIds ?? [],
        },
      )
      if (moved.cutOff !== undefined)
        yield* scheduler
          .endTakenOver({ taskId: held.taskId, ...moved.cutOff })
          .pipe(Effect.provide(admission))
      return { kind: "moved" } satisfies Asked
    }).pipe(
      Effect.catchIf(
        (cause): cause is TaskMoveRefused => cause instanceof TaskMoveRefused,
        (refusal) =>
          Effect.succeed<Asked>({
            kind: "waits",
            reason: refusal.reason,
            message: refusal.message,
            possibleAt:
              typeof refusal.possibleAt === "string"
                ? Date.parse(refusal.possibleAt)
                : null,
          }),
      ),
    )

  const takeBack = (held: Held) =>
    Effect.gen(function* () {
      const ownerPrincipal = yield* spaceRepository.loadSpaceOwner(held.spaceId)
      yield* seats
        .takeOver({
          taskId: held.taskId,
          spaceId: held.spaceId,
          ownerPrincipal,
        })
        .pipe(Effect.provide(crypto))
      return yield* moveOff(held)
    }).pipe(
      Effect.catchIf(
        (cause): cause is SeatedObjectAuthorityError =>
          cause instanceof SeatedObjectAuthorityError,
        (refusal) =>
          Effect.succeed<Asked>({
            kind: "waits",
            reason: refusal.code,
            message: refusal.message,
            possibleAt:
              typeof refusal.possibleAt === "string"
                ? Date.parse(refusal.possibleAt)
                : null,
          }),
      ),
      Effect.catchIf(
        (cause): cause is SpaceRepositoryError =>
          cause instanceof SpaceRepositoryError,
        (refusal) =>
          Effect.succeed<Asked>({
            kind: "waits",
            reason: "unreadable",
            message: refusal.message,
            possibleAt: null,
          }),
      ),
    )

  const parkerTakesItBack = (held: Held, me: string, answererAway: boolean) =>
    held.parked && held.answerer !== me && !answererAway

  const ask = (held: Held, me: string, answererAway: boolean) =>
    parkerTakesItBack(held, me, answererAway)
      ? Effect.succeed<Asked>({
          kind: "waits",
          reason: "parked_for_removed",
          message: `Computer ${held.answerer} handed Task ${held.taskId} to the removed computer ${held.holder} and answers, so it takes the Task back itself.`,
          possibleAt: Number.POSITIVE_INFINITY,
        })
      : held.parked && held.answerer === me
        ? takeBack(held)
        : moveOff(held)

  const round = Effect.gen(function* () {
    const me = (yield* local.current()).computerId
    const { excluded, pairing } = yield* excludedComputers(me)
    if (pairing !== pairedAs) {
      pairedAs = pairing
      waiting.clear()
    }
    for (const computerId of wokenFor)
      if (!excluded.has(computerId) && !cleared.has(computerId))
        wokenFor.delete(computerId)
    const newlyRemoved = [...excluded.keys()].filter(
      (computerId) => !wokenFor.has(computerId),
    )
    for (const computerId of newlyRemoved) wokenFor.add(computerId)
    if (newlyRemoved.length > 0) yield* wakeWaitingAttempts(["host", "owner"])
    if (excluded.size === 0) {
      waiting.clear()
      return null
    }
    const open = yield* database.db
      .select({ taskId: taskRows.taskId, spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(isNull(taskRows.settlementJson))
      .all()
    const now = yield* Clock.currentTimeMillis
    const at = new Date(now).toISOString()
    const holding = new Set<string>()
    const found: Array<Held> = []
    let unread = false
    for (const row of open) {
      const decided = yield* Effect.result(
        resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: row.taskId,
          scope: journalSpaceScope(row.spaceId),
          at,
          inspectLifecycle: true,
        }),
      )
      if (Result.isFailure(decided)) {
        unread = true
        continue
      }
      const seat = decided.success.seat
      const successor =
        seat.status === "parked" ? seat.parkedFor?.computerId : undefined
      const holder = successor ?? seat.holderComputer.computerId
      const removed = excluded.get(holder)
      if (removed === undefined) continue
      holding.add(holder)
      found.push({
        taskId: row.taskId,
        spaceId: row.spaceId,
        holder,
        personId: removed.personId,
        answerer: seat.holderComputer.computerId,
        parked: successor !== undefined,
        seat: `${seat.lastTransitionId} ${seat.status}`,
      })
    }
    const still = new Set(found.map((held) => held.taskId))
    for (const taskId of waiting.keys())
      if (!still.has(taskId)) waiting.delete(taskId)
    const away = yield* availability.away([
      ...new Set(
        found
          .map((held) => held.answerer)
          .filter((computerId) => computerId !== me),
      ),
    ])
    const due: Array<number> = []
    for (const held of found) {
      const answererAway = held.answerer !== me && away.has(held.answerer)
      const decision = yield* leadDecisionForPerson(held.personId)
      const take =
        held.parked && (held.answerer === me || !answererAway)
          ? null
          : decision.kind === "lead"
            ? ({ kind: "take" } as const)
            : ({
                kind: "left",
                taker: decision.kind === "undecided" ? null : decision.lead,
              } as const)
      const leftTo = take?.kind === "left" ? `${take.taker}` : ""
      const prior = waiting.get(held.taskId)
      const same =
        prior !== undefined &&
        prior.seat === held.seat &&
        prior.answererAway === answererAway &&
        prior.leftTo === leftTo
      if (same && now < prior.retryAt) {
        if (!prior.onLocalChange && Number.isFinite(prior.retryAt))
          due.push(prior.retryAt)
        continue
      }
      const asked: Asked =
        take?.kind === "left"
          ? {
              kind: "waits",
              reason: "left_to_taker",
              message:
                take.taker === null
                  ? `This computer has not worked out yet which of the person's computers decides for them, so it leaves Task ${held.taskId} of the removed computer ${held.holder} until it has.`
                  : `Computer ${take.taker} leads the person's computers and takes Task ${held.taskId} over from the removed computer ${held.holder}, so this computer leaves it to that computer.`,
              possibleAt: null,
            }
          : yield* ask(held, me, answererAway)
      if (asked.kind === "moved") {
        waiting.delete(held.taskId)
        continue
      }
      const backoffMillis = same
        ? Math.min(
            prior.backoffMillis * 2,
            REMOVED_COMPUTER_RETRY_LONGEST_MILLIS,
          )
        : FLEET_ROUND_SPACING_MILLIS
      const onLocalChange = asked.possibleAt === null
      const retryAt =
        asked.possibleAt === null
          ? now + backoffMillis
          : asked.reason !== "left_to_taker" &&
              Number.isFinite(asked.possibleAt)
            ? Math.min(asked.possibleAt, now + backoffMillis)
            : asked.possibleAt
      if (!onLocalChange && Number.isFinite(retryAt)) due.push(retryAt)
      const told = `${asked.reason} ${asked.message}`
      if (prior?.told !== told)
        yield* Effect.logInfo(
          "A Task held by a removed computer stays there until it can be moved.",
          {
            taskId: held.taskId,
            holder: held.holder,
            reason: asked.reason,
            message: asked.message,
            askAgainAt: onLocalChange
              ? `at the first change recorded on this computer after ${new Date(retryAt).toISOString()}`
              : Number.isFinite(retryAt)
                ? new Date(retryAt).toISOString()
                : "when its seat, its holder's reachability or a pairing changes",
          },
        )
      waiting.set(held.taskId, {
        seat: held.seat,
        answererAway,
        leftTo,
        retryAt,
        onLocalChange,
        backoffMillis,
        told,
      })
    }
    if (!unread)
      for (const computerId of excluded.keys())
        if (!holding.has(computerId)) cleared.add(computerId)
    return due.length === 0 ? null : Math.min(...due)
  })

  const localChangeDue = Clock.currentTimeMillis.pipe(
    Effect.map((now) =>
      [...waiting.values()].some(
        (entry) => entry.onLocalChange && now >= entry.retryAt,
      ),
    ),
  )

  const stopWorkHere = (personId: string) =>
    Effect.gen(function* () {
      const me = (yield* local.current()).computerId
      const running = yield* database.db
        .select({
          taskId: executionAttempts.taskId,
          attemptId: executionAttempts.attemptId,
        })
        .from(executionAttempts)
        .innerJoin(taskRows, eq(taskRows.taskId, executionAttempts.taskId))
        .where(
          and(
            isNull(executionAttempts.outcome),
            eq(executionAttempts.computerId, me),
            eq(taskRows.personId, personId),
          ),
        )
        .all()
      for (const attempt of running)
        yield* scheduler
          .cancelAttempt({
            taskId: attempt.taskId,
            attemptId: attempt.attemptId,
            reason:
              "This computer was removed from your computers, so it stopped this Attempt: the computers that remain take the Task over, and nothing this computer does for it now reaches them.",
            commandKey: `removed-here:${attempt.attemptId}`,
          })
          .pipe(
            Effect.provide(crypto),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "This computer was removed from its person's computers and could not stop an Attempt it runs.",
                    { ...attempt, cause: Cause.pretty(cause) },
                  ),
            ),
          )
      if (running.length > 0)
        yield* Effect.logInfo(
          "This computer was removed from its person's computers and stopped the Attempts it ran for them.",
          { personId, attempts: running.map((attempt) => attempt.attemptId) },
        )
    })

  return { round, localChangeDue, stopWorkHere }
})

export function startRemovedComputerTasks() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const hub = yield* openFleetChanges(database)
    const { round, localChangeDue, stopWorkHere } =
      yield* makeRemovedComputerTasks
    const removals = yield* Effect.serviceOption(ComputerRemovals)
    if (Option.isSome(removals)) {
      const removedHere = yield* PubSub.subscribe(removals.value.removedHere)
      yield* Effect.forever(
        PubSub.take(removedHere).pipe(
          Effect.flatMap((removal) =>
            stopWorkHere(removal.personId).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "This computer was removed from its person's computers and could not stop the Attempts it runs for them.",
                      {
                        personId: removal.personId,
                        cause: Cause.pretty(cause),
                      },
                    ),
              ),
            ),
          ),
        ),
      ).pipe(Effect.forkScoped)
    }
    yield* roundsOnChange({
      hub,
      settleMillis: {
        paired: FLEET_ROUND_SPACING_MILLIS,
        local: FLEET_ROUND_SPACING_MILLIS,
        reachability: FLEET_ROUND_SPACING_MILLIS,
        lead: FLEET_ROUND_SPACING_MILLIS,
      },
      atOnce: ["paired"],
      localWakes: localChangeDue,
      name: "fleet.move-removed-computer-tasks",
      round: round.pipe(
        Effect.map((dueAt): FleetRound => ({ unsettled: false, dueAt })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not move the Tasks of a removed computer yet.",
                Cause.squash(cause),
              ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
        ),
      ),
    }).pipe(Effect.forkScoped)
  })
}
