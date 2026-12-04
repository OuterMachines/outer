import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNull } from "drizzle-orm"
import { Cause, Clock, Effect, Option, Result } from "effect"
import {
  readCollectiveHomes,
  type CollectiveHomes,
} from "#outer/collectives/collective-homes"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { TaskMove, TaskMoveRefused } from "#outer/execution-host/task-move"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  FLEET_ROUND_SPACING_MILLIS,
  type FleetRound,
  openFleetChanges,
  roundsOnChange,
} from "#outer/fleet/fleet-changes"
import { SeatedObjectAuthorityError } from "#outer/fleet/seated-object-authority"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { journalSpaceScope } from "#outer/journal/entry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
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

const RETRY_MILLIS = 60_000

type Moved =
  | { readonly kind: "moved" }
  | {
      readonly kind: "waits"
      readonly message: string
      readonly possibleAt: number | null
    }

const makeCollectiveSeatMoves = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const moves = yield* TaskMove
  const tasks = yield* TaskQueryService
  const scheduler = yield* AttemptSchedulerService
  const seats = yield* TaskSeatHandoff
  const spaceRepository = yield* SpaceRepository
  const availability = yield* ComputerAvailability
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  const crypto = yield* Effect.context<Crypto.Crypto>()
  const waiting = new Map<
    string,
    {
      readonly seat: string
      readonly retryAt: number
      readonly timed: boolean
      readonly told: string
    }
  >()

  const personHere = (collectiveContextId: string) =>
    Effect.gen(function* () {
      const members = yield* currentCollectiveMembers(
        database,
        collectiveContextId,
      )
      if (members.length === 0) return undefined
      const [here] = yield* database.db
        .select({ person: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .where(
          and(
            inArray(
              outerLocalAuthContextBindings.contextIdentityId,
              members.map((member) => member.contextIdentityId),
            ),
            eq(outerLocalAuthContextBindings.status, "active"),
          ),
        )
        .limit(1)
      return here?.person
    })

  type Held = {
    readonly taskId: string
    readonly spaceId: string
    readonly holder: string
    readonly personId: string
    readonly me: string
  }

  const moveHere = (input: Held) =>
    Effect.gen(function* () {
      const task = yield* tasks.getTask(input.taskId)
      if (Option.isNone(task)) return { kind: "moved" } satisfies Moved
      const computer = yield* pairedComputerName(pairings, input.holder)
      const moved = yield* moves.move({
        taskId: input.taskId,
        reason: `${computer} is not a computer this Space's collective owns, so this computer takes the Task over.`,
        tellNextAttempt: false,
        commandKey: `collective-home:${input.taskId}:${input.holder}`,
        author: { kind: "runtime", personId: input.personId },
      })
      if (moved.cutOff !== undefined)
        yield* scheduler
          .endTakenOver({ taskId: input.taskId, ...moved.cutOff })
          .pipe(Effect.provide(admission))
      return { kind: "moved" } satisfies Moved
    }).pipe(
      Effect.catchIf(
        (cause): cause is TaskMoveRefused => cause instanceof TaskMoveRefused,
        (refusal) =>
          Effect.succeed<Moved>({
            kind: "waits",
            message: refusal.message,
            possibleAt:
              typeof refusal.possibleAt === "string"
                ? Date.parse(refusal.possibleAt)
                : null,
          }),
      ),
    )

  const takeBack = (input: Held) =>
    Effect.gen(function* () {
      yield* seats
        .takeOver({
          taskId: input.taskId,
          spaceId: input.spaceId,
          ownerPrincipal: yield* spaceRepository.loadSpaceOwner(input.spaceId),
        })
        .pipe(Effect.provide(crypto))
      return yield* moveHere(input)
    }).pipe(
      Effect.catchIf(
        (cause): cause is SeatedObjectAuthorityError =>
          cause instanceof SeatedObjectAuthorityError,
        (refusal) =>
          Effect.succeed<Moved>({
            kind: "waits",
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
          Effect.succeed<Moved>({
            kind: "waits",
            message: refusal.message,
            possibleAt: null,
          }),
      ),
    )

  const round = Effect.gen(function* () {
    const open = yield* database.db
      .select({
        taskId: taskRows.taskId,
        spaceId: taskRows.spaceId,
        collectiveContextId: outerUserSpaces.ownerPrincipalId,
      })
      .from(taskRows)
      .innerJoin(outerUserSpaces, eq(outerUserSpaces.id, taskRows.spaceId))
      .where(
        and(
          isNull(taskRows.settlementJson),
          eq(outerUserSpaces.ownerPrincipalKind, "collective"),
        ),
      )
      .all()
    if (open.length === 0) {
      waiting.clear()
      return null
    }
    const me = (yield* local.current()).computerId
    const now = yield* Clock.currentTimeMillis
    const at = new Date(now).toISOString()
    const homes = new Map<string, CollectiveHomes | null>()
    const people = new Map<string, string | undefined>()
    const due: Array<number> = []
    const still = new Set<string>()
    for (const row of open) {
      if (!homes.has(row.collectiveContextId)) {
        homes.set(
          row.collectiveContextId,
          yield* readCollectiveHomes({
            database,
            collectiveContextId: row.collectiveContextId,
            at,
          }),
        )
        people.set(
          row.collectiveContextId,
          yield* personHere(row.collectiveContextId),
        )
      }
      const held = homes.get(row.collectiveContextId)
      const personId = people.get(row.collectiveContextId)
      if (
        held === null ||
        held === undefined ||
        personId === undefined ||
        !held.homes.includes(me)
      )
        continue
      const decided = yield* Effect.result(
        resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: row.taskId,
          scope: journalSpaceScope(row.spaceId),
          at,
          inspectLifecycle: true,
        }),
      )
      if (Result.isFailure(decided)) continue
      const seat = decided.success.seat
      const parker =
        seat.status === "parked" ? seat.holderComputer.computerId : undefined
      const holder =
        parker === undefined
          ? seat.holderComputer.computerId
          : (seat.parkedFor?.computerId ?? parker)
      if (held.homes.includes(holder)) continue
      if (
        parker !== undefined &&
        parker !== me &&
        !(yield* availability.away([parker])).has(parker)
      )
        continue
      still.add(row.taskId)
      const seatState = `${seat.lastTransitionId} ${seat.status}`
      const prior = waiting.get(row.taskId)
      if (
        prior !== undefined &&
        prior.timed &&
        prior.seat === seatState &&
        now < prior.retryAt
      ) {
        due.push(prior.retryAt)
        continue
      }
      const input = {
        taskId: row.taskId,
        spaceId: row.spaceId,
        holder,
        personId,
        me,
      }
      const moved = yield* parker === me ? takeBack(input) : moveHere(input)
      if (moved.kind === "moved") {
        waiting.delete(row.taskId)
        continue
      }
      const retryAt = moved.possibleAt ?? now + RETRY_MILLIS
      due.push(retryAt)
      if (prior?.told !== moved.message)
        yield* Effect.logInfo(
          "A Task on a computer its collective does not own stays there until it can be moved.",
          {
            taskId: row.taskId,
            holder,
            message: moved.message,
            askAgainAt: new Date(retryAt).toISOString(),
          },
        )
      waiting.set(row.taskId, {
        seat: seatState,
        retryAt,
        timed: moved.possibleAt !== null,
        told: moved.message,
      })
    }
    for (const taskId of waiting.keys())
      if (!still.has(taskId)) waiting.delete(taskId)
    return due.length === 0 ? null : Math.min(...due)
  })

  return { round }
})

export function startCollectiveSeatMoves() {
  return Effect.gen(function* () {
    const hub = yield* openFleetChanges(yield* SqliteGatewayDatabase)
    const { round } = yield* makeCollectiveSeatMoves
    yield* roundsOnChange({
      hub,
      settleMillis: {
        paired: FLEET_ROUND_SPACING_MILLIS,
        local: FLEET_ROUND_SPACING_MILLIS,
        reachability: FLEET_ROUND_SPACING_MILLIS,
      },
      atOnce: ["paired"],
      localWakes: Effect.succeed(false),
      name: "fleet.move-collective-tasks-home",
      round: round.pipe(
        Effect.map((dueAt): FleetRound => ({ unsettled: false, dueAt })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not move a collective's Tasks to the computers it owns yet.",
                Cause.squash(cause),
              ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
        ),
      ),
    }).pipe(Effect.forkScoped)
  })
}
