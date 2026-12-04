import { watchTableWrites } from "#outer/database/table-writes"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SpaceRetentionService } from "@outer/gate/contracts/spaces"
import {
  taskCommandSubjectTaskId,
  type TaskCommand,
  TaskCommandRefusal,
} from "@outer/gate/contracts/task-commands"
import { and, inArray, notInArray } from "drizzle-orm"
import { Clock, Data, Duration, Effect, Option } from "effect"
import { executionDependencies } from "#outer/execution-core/schema"
import { taskSeatRoute } from "#outer/journal/person-command"
import {
  executeTaskCommand,
  type TaskCommandActor,
} from "#outer/roots/command-service"
import { readRootSpaceId, subtreeTaskIds } from "#outer/roots/root-space"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { startGatesOf } from "#outer/task/core/dependency-gates"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { TaskQueryService } from "#outer/task/queries/service"

export class TaskSubtreeDeleteRefused extends Data.TaggedError(
  "TaskSubtreeDeleteRefused",
)<{
  readonly code: "held_elsewhere" | "still_settling" | "not_found"
  readonly message: string
}> {}

const SETTLING_DEADLINE = Duration.seconds(20)
const SETTLING_TABLES = [
  "outer_tasks",
  "outer_execution_attempts",
  "outer_execution_dependencies",
]

const LIVE_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
  "planned",
  "queued",
  "running",
])

export function deleteTaskSubtree(input: {
  readonly actor: TaskCommandActor
  readonly personId: string
  readonly command: TaskCommand
}) {
  return Effect.gen(function* () {
    const command = input.command
    if (command.kind !== "retention" || command.action !== "delete")
      return yield* new TaskSubtreeDeleteRefused({
        code: "not_found",
        message: "A delete is a retention delete command.",
      })
    const named = taskCommandSubjectTaskId(command)
    const taskId = named ?? command.rootId
    const database = yield* SqliteGatewayDatabase
    const tasks = yield* TaskQueryService
    const root = yield* readRootSpaceId(command.rootId)
    const subtree = yield* subtreeTaskIds({
      database,
      rootId: command.rootId,
      taskId,
    })
    if (root === undefined || subtree.size === 0)
      return yield* new TaskSubtreeDeleteRefused({
        code: "not_found",
        message: `Task ${taskId} is not a Task under root Task ${command.rootId}.`,
      })
    for (const held of new Set([command.rootId, ...subtree])) {
      const route = yield* taskSeatRoute({
        taskId: held,
        spaceId: root.spaceId,
      })
      if (route.kind === "remote")
        return yield* new TaskSubtreeDeleteRefused({
          code: "held_elsewhere",
          message: `Task ${held} is held by computer ${route.computer.computerId}, so its subtree is deleted only on that computer; delete it there, or once it is held here.`,
        })
    }
    const restingSettledRoot = tasks
      .getTask(command.rootId)
      .pipe(
        Effect.map(
          (root) =>
            Option.isSome(root) &&
            root.value.settlement?.lifecycle === "terminal",
        ),
      )
    yield* executeTaskCommand({ actor: input.actor, command }).pipe(
      Effect.catchIf(
        (cause) =>
          cause instanceof TaskCommandRefusal && cause.code === "seat_not_held",
        (refused) =>
          Effect.flatMap(restingSettledRoot, (resting) =>
            resting ? Effect.void : Effect.fail(refused),
          ),
      ),
    )
    const retention = yield* SpaceRetentionService
    const operationContext = spaceOperationContextForPerson(input.personId)
    if (named !== null)
      yield* retention.checkSubtreeDeletion(
        operationContext,
        command.rootId,
        named,
      )
    const scheduler = yield* AttemptSchedulerService
    const ordered = [...subtree].toSorted((left, right) =>
      left.localeCompare(right),
    )
    for (const open of ordered) {
      const current = yield* tasks.getTask(open)
      if (
        Option.isNone(current) ||
        current.value.settlement?.lifecycle === "terminal"
      )
        continue
      yield* scheduler
        .cancelTask({
          taskId: open,
          reason:
            named === null
              ? "Deleted with its whole Task tree."
              : "Deleted with the Tasks under it.",
          commandKey: `subtree-delete:${command.provenance.commandId}:${open}`,
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              `Task ${open} was not canceled before its subtree was deleted; it may already have ended.`,
              { cause },
            ),
          ),
        )
    }
    const settled = Effect.gen(function* () {
      for (const held of subtree) {
        const current = yield* tasks.getTask(held)
        if (Option.isNone(current)) continue
        if (
          current.value.settlement?.lifecycle !== "terminal" ||
          current.value.attempts.some((attempt) =>
            LIVE_ATTEMPT_STATUSES.has(attempt.status),
          )
        )
          return false
      }
      const dependents = yield* database.db
        .selectDistinct({ taskId: executionDependencies.dependentTaskId })
        .from(executionDependencies)
        .where(
          and(
            inArray(executionDependencies.sourceTaskId, [...subtree]),
            notInArray(executionDependencies.dependentTaskId, [...subtree]),
          ),
        )
        .all()
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      for (const dependent of dependents) {
        const current = yield* tasks.getTask(dependent.taskId)
        if (
          Option.isNone(current) ||
          current.value.settlement?.lifecycle === "terminal"
        )
          continue
        const { gates } = yield* startGatesOf({
          database,
          task: current.value,
          at,
        })
        if (
          gates.some(
            (gate) =>
              subtree.has(gate.dependency.taskId) &&
              (gate.result === null || !gate.consumed),
          )
        )
          return false
      }
      return true
    })
    const deadline =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(SETTLING_DEADLINE)
    yield* Effect.scoped(
      Effect.gen(function* () {
        const writes = yield* watchTableWrites(database, SETTLING_TABLES)
        while (!(yield* settled)) {
          const now = yield* Clock.currentTimeMillis
          if (now >= deadline)
            return yield* new TaskSubtreeDeleteRefused({
              code: "still_settling",
              message: `Task ${taskId} and the Tasks under it were canceled, but they, or a Task waiting on them, have not finished taking the cancellation; send the delete again in a moment.`,
            })
          yield* writes.wait(deadline - now)
        }
        return undefined
      }),
    )
    return named === null
      ? yield* retention.requestTaskDeletion(operationContext, command.rootId)
      : yield* retention.requestSubtreeDeletion(
          operationContext,
          command.rootId,
          named,
        )
  })
}
