import { startsAgain } from "#outer/task/core/starts-again"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { TaskView } from "@outer/gate/contracts/task"
import { fleetSeatTakeoverAt } from "@outer/gate/contracts/fleet-seat"
import { Clock, Context, Data, Effect, Layer, Option } from "effect"
import { readAttempt } from "#outer/execution-core/rows"
import {
  admittedInSpace,
  retryOnAdmission,
} from "#outer/journal/records-admitted"
import { runningAttempts } from "#outer/execution-host/computer-ask"
import { workspaceChildrenAmong } from "#outer/execution-host/parent-workspace"
import {
  launchRefusal,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { SeatHandoff } from "#outer/fleet/seat-handoff"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { placesListedOn } from "#outer/fleet/restored-computer-spaces"
import {
  resolveCurrentTaskFleetSeatDecision,
  seatRecoveredFromRemoved,
  seatTakenOver,
} from "#outer/fleet/task-seat-authority"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import { makeOutboxTargetDue } from "#outer/journal/command-outbox"
import { journalSpaceScope } from "#outer/journal/entry"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  currentSpaceRulesPin,
  SpaceRulesStore,
} from "#outer/spaces/space-rules"
import type { TaskTakenOver } from "#outer/task/persistence/task-stream"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  TaskCommandPolicyError,
  TaskCommandService,
  TaskMoveCommandRefused,
} from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

const HAND_OVER_ARRIVES_WITHIN = "30 seconds"
type TaskMoveRefusalReason =
  | "not_found"
  | "settled"
  | "attempt_running"
  | "held_elsewhere"
  | "holder_not_answering"
  | "catching_up"
  | "unreadable"
  | "runs_in_parent_workspace"
  | "child_in_workspace"
  | "not_recorded"

export class TaskMoveRefused extends Data.TaggedError("TaskMoveRefused")<{
  readonly reason: TaskMoveRefusalReason
  readonly taskId: string
  readonly message: string
  readonly missing: ReadonlyArray<string>
  readonly possibleAt?: string | undefined
}> {}

type TaskMoveInput = {
  readonly taskId: string
  readonly reason: string
  readonly tellNextAttempt?: boolean
  readonly holderAway?: boolean
  readonly removedHolder?: string
  readonly commandKey: string
  readonly author: JournalAuthorInput
  readonly onCommitted?: (
    outcome: TaskMoveOutcome,
  ) => Effect.Effect<void, Error>
}

type TaskMoveOutcome = {
  readonly task: TaskView
  readonly cutOff?: {
    readonly from: string
    readonly placeId: string
    readonly attemptIds: ReadonlyArray<string>
  }
}

type TaskMoveApi = {
  readonly move: (
    input: TaskMoveInput,
  ) => Effect.Effect<TaskMoveOutcome, TaskMoveRefused>
}

export class TaskMove extends Context.Service<TaskMove, TaskMoveApi>()(
  "@outer/distro/TaskMove",
) {}

function refused(
  reason: TaskMoveRefusalReason,
  taskId: string,
  message: string,
  missing: ReadonlyArray<string> = [],
  possibleAt?: string,
) {
  return new TaskMoveRefused({ reason, taskId, message, missing, possibleAt })
}

function describeCause(cause: unknown) {
  return cause instanceof TaskCommandPolicyError
    ? cause.reason
    : cause instanceof Error
      ? cause.message
      : String(cause)
}

export const taskMoveLayer = Layer.effect(
  TaskMove,
  Effect.gen(function* () {
    const tasks = yield* TaskQueryService
    const places = yield* TaskPlaceAuthority
    const kernel = yield* TaskCommandService
    const database = yield* SqliteGatewayDatabase
    const seats = yield* TaskSeatHandoff
    const handoff = yield* SeatHandoff
    const availability = yield* ComputerAvailability
    const spaceRepository = yield* SpaceRepository
    const rulesStore = yield* SpaceRulesStore
    const context = yield* Effect.context<
      LocalComputerIdentity | FleetFactRepository | Crypto.Crypto
    >()

    const takeSeat = (task: TaskView, holder: string, holderAway: boolean) =>
      Effect.gen(function* () {
        const seat = {
          taskId: task.taskId,
          spaceId: task.spaceRef.spaceId,
          ownerPrincipal: yield* spaceRepository.loadSpaceOwner(
            task.spaceRef.spaceId,
          ),
        }
        const current = yield* currentSeat(task)
        const handedOff =
          current.seat.status === "parked" &&
          current.seat.parkedFor?.computerId === (yield* places.localComputerId)
            ? true
            : !holderAway &&
              Option.exists(
                yield* handoff
                  .request({
                    family: "task",
                    objectId: seat.taskId,
                    spaceId: seat.spaceId,
                    ownerPrincipal: seat.ownerPrincipal,
                  })
                  .pipe(
                    Effect.map((asked) => asked.decided),
                    Effect.catchIf(
                      (cause) => cause.code === "holder_unreachable",
                      () => Effect.succeedNone,
                    ),
                    Effect.catch((cause) =>
                      Effect.fail(
                        refused("held_elsewhere", task.taskId, cause.message),
                      ),
                    ),
                  ),
                (decided) => decided.kind === "handed_off",
              )
        if (handedOff)
          return yield* retryOnAdmission({
            database,
            attempt: seats.take(seat).pipe(Effect.provide(context)),
            while: (cause) => cause.code === "recovery_not_safe",
            wakes: admittedInSpace(seat.spaceId),
            within: HAND_OVER_ARRIVES_WITHIN,
          }).pipe(
            Effect.catch((cause) =>
              Effect.fail(
                refused(
                  "held_elsewhere",
                  task.taskId,
                  `Computer ${holder} handed Task ${task.taskId} over, but its hand-over has not reached this computer yet: ${cause.message}`,
                ),
              ),
            ),
          )
        if (
          !holderAway &&
          (yield* Clock.currentTimeMillis) >
            Date.parse(fleetSeatTakeoverAt(current.seat)) &&
          !(yield* availability.away([holder])).has(holder)
        )
          return yield* refused(
            "held_elsewhere",
            task.taskId,
            `Computer ${holder}, which holds Task ${task.taskId}, answers but did not hand it over; it moves once that computer hands it over or stops answering.`,
          )
        return yield* seats.takeOver(seat).pipe(
          Effect.provide(context),
          Effect.catch((cause) =>
            Effect.fail(
              cause.code === "recovery_not_safe" &&
                cause.possibleAt !== undefined
                ? refused(
                    "holder_not_answering",
                    task.taskId,
                    `Computer ${holder}, which holds Task ${task.taskId}, did not answer, and the last lease this computer has from it may still be running. Ask again after ${cause.possibleAt}.`,
                    [],
                    cause.possibleAt,
                  )
                : cause.code === "catching_up"
                  ? refused("catching_up", task.taskId, cause.message)
                  : refused("held_elsewhere", task.taskId, cause.message),
            ),
          ),
        )
      })

    const currentSeat = (task: TaskView) =>
      Effect.gen(function* () {
        return yield* resolveCurrentTaskFleetSeatDecision(
          yield* FleetFactRepository,
          {
            taskId: task.taskId,
            scope: journalSpaceScope(task.spaceRef.spaceId),
            at: new Date(yield* Clock.currentTimeMillis).toISOString(),
            inspectLifecycle: true,
          },
        )
      }).pipe(Effect.provide(context))

    const takeOverOf = (
      task: TaskView,
      local: string,
      running: ReadonlyArray<TaskView["attempts"][number]>,
      placeId: string,
    ) =>
      Effect.gen(function* () {
        const decision = yield* currentSeat(task)
        const fromRemoved = seatRecoveredFromRemoved(decision)
        const recovered = fromRemoved ?? seatTakenOver(decision)
        if (
          recovered === undefined ||
          recovered.transition.targetComputer.computerId !== local
        )
          return undefined
        const from =
          fromRemoved?.transition.successorRemoved?.computer.computerId ??
          recovered.prior.holderComputer.computerId
        const cutOff = yield* Effect.filter(running, (attempt) =>
          readAttempt(attempt.attemptId).pipe(
            Effect.map((row) =>
              Option.match(row, {
                onNone: () => true,
                onSome: (ran) => ran.computerId === from,
              }),
            ),
            Effect.provideService(SqliteGatewayDatabase, database),
          ),
        )
        return {
          recoveryId: recovered.transition.recoveryId,
          from,
          to: local,
          recoveryGeneration: recovered.transition.nextRecoveryGeneration,
          leaseEndedAt: recovered.prior.leaseNotAfter,
          takenOverAt: recovered.transition.occurredAt,
          ambiguous: {
            from: recovered.prior.updatedAt,
            until:
              fromRemoved === undefined
                ? recovered.prior.maxRenewableUntil
                : recovered.transition.occurredAt,
          },
          placeId,
          cutOff: cutOff.map((attempt) => attempt.attemptId),
        } satisfies TaskTakenOver
      })

    const commandsWaitingHereDue = (taskId: string) =>
      makeOutboxTargetDue(database, taskId).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The commands that waited for a Task's last holder could not be made due here; each is tried again at its own time.",
            { taskId, cause },
          ),
        ),
      )

    const takesTheSpaceRulesNow = (task: TaskView, removedHolder: string) =>
      Effect.gen(function* () {
        if (
          task.place?.list?.every((entry) => entry.host !== undefined) === true
        )
          return false
        const itsRules = yield* places.space(task.spaceRef.spaceId, {
          rules: task.rules,
          standing: task.standing === true,
        })
        if (placesListedOn(itsRules.rules.places, removedHolder)) return true
        const order = yield* places.launchOrder(task.taskId)
        return order !== null && launchRefusal(order) !== null
      })

    const move: TaskMoveApi["move"] = (input) =>
      Effect.gen(function* () {
        const found = yield* tasks.getTask(input.taskId)
        if (Option.isNone(found))
          return yield* refused(
            "not_found",
            input.taskId,
            `Task ${input.taskId} was not found.`,
          )
        const task = found.value
        if (task.settlement?.lifecycle === "terminal")
          return yield* refused(
            "settled",
            task.taskId,
            `Task ${task.taskId} has settled; a settled Task does not move.`,
          )
        const parentWorkspace = task.place?.parentWorkspace
        if (parentWorkspace !== undefined)
          return yield* refused(
            "runs_in_parent_workspace",
            task.taskId,
            `Task ${task.taskId} runs in the workspace of Task ${parentWorkspace} above it and has no copy of its own to take to another computer; neither Task moves to another computer until this Task settles or is canceled.`,
          )
        const inWorkspace = yield* workspaceChildrenAmong({
          open: tasks.listOpenOwnedChildTaskIds(task.taskId),
          getTask: tasks.getTask,
          parentTaskId: task.taskId,
        })
        if (inWorkspace.length > 0)
          return yield* refused(
            "child_in_workspace",
            task.taskId,
            `Task ${task.taskId} does not move to another computer while ${inWorkspace.map((child) => child.taskId).join(", ")} runs in its workspace; it moves once that Task settles or is canceled.`,
          )
        const running = runningAttempts(task)
        const local = yield* places.localComputerId
        const seat = yield* taskSeatRoute({
          taskId: task.taskId,
          spaceId: task.spaceRef.spaceId,
        }).pipe(Effect.provide(context))
        if (seat.kind === "remote")
          yield* takeSeat(
            task,
            seat.computer.computerId,
            input.holderAway === true,
          )
        const takenOver = yield* takeOverOf(
          task,
          local,
          running,
          task.place?.list?.[0]?.placeId ??
            task.attempts.findLast((attempt) => attempt.place !== undefined)
              ?.place?.placeId ??
            UNPLACED_PLACE,
        )
        const cutOff =
          takenOver === undefined ||
          (takenOver.cutOff.length === 0 &&
            !startsAgain(latestOwnAttempt(task)))
            ? undefined
            : {
                from: takenOver.from,
                placeId: takenOver.placeId,
                attemptIds: takenOver.cutOff,
              }
        return {
          tookSeat: seat.kind === "remote",
          rules:
            input.removedHolder !== undefined &&
            (yield* takesTheSpaceRulesNow(task, input.removedHolder))
              ? yield* currentSpaceRulesPin(rulesStore, task.spaceRef.spaceId)
              : undefined,
          takenOver,
          cutOff,
        }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TaskMoveRefused
            ? cause
            : refused(
                "unreadable",
                input.taskId,
                `Task ${input.taskId} could not be read to move it: ${describeCause(cause)}`,
              ),
        ),
        Effect.flatMap((checked) =>
          kernel
            .moveTask({
              taskId: input.taskId,
              moved: {
                reason: input.reason,
                rules: checked.rules,
                tellNextAttempt: input.tellNextAttempt,
              },
              takenOver: checked.takenOver,
              commandKey: input.commandKey,
              author: input.author,
              onCommitted: (task) =>
                input.onCommitted?.({ task, cutOff: checked.cutOff }) ??
                Effect.void,
            })
            .pipe(
              Effect.tap(() =>
                checked.tookSeat
                  ? commandsWaitingHereDue(input.taskId)
                  : Effect.void,
              ),
              Effect.map((task) => ({ task, cutOff: checked.cutOff })),
              Effect.mapError((cause) =>
                cause instanceof TaskMoveCommandRefused
                  ? refused(cause.refusal, input.taskId, cause.reason)
                  : refused(
                      "not_recorded",
                      input.taskId,
                      `Task ${input.taskId} could not be moved: ${describeCause(cause)}`,
                    ),
              ),
            ),
        ),
      )

    return TaskMove.of({ move })
  }),
)
