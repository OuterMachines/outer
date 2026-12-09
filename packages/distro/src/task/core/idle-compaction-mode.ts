import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  type IdleCompactionMode,
  IdleCompactionModeSchema,
  type TaskIdleCompaction,
} from "@outer/gate/contracts/task-idle-compaction"
import { Data, Effect, Option, Schema } from "effect"
import { taskSeatRoute } from "#outer/journal/person-command"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { visiblePersonTask } from "#outer/task/commands/person-task-verbs"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"

const TASK_IDLE_COMPACTION_KEY = "idleCompaction"

const decodeMode = Schema.decodeUnknownOption(IdleCompactionModeSchema)

export class IdleCompactionRefused extends Data.TaggedError(
  "IdleCompactionRefused",
)<{
  readonly code: "not_found" | "set_by_space" | "seat_not_held" | "unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

export function standingConversation(
  task: Pick<TaskView, "taskId" | "rootRef" | "declaration">,
) {
  return (
    task.taskId === task.rootRef.taskId &&
    task.declaration?.withoutGoal === true &&
    task.declaration.default === true
  )
}

function spaceCompactsAhead(spaceId: string) {
  return SpaceRulesStore.use((store) => store.current(spaceId)).pipe(
    Effect.map((view) => view.rules.idleCompaction?.enabled !== false),
    Effect.orElseSucceed(() => true),
  )
}

export function idleCompactionOf(
  task: Pick<
    TaskView,
    "taskId" | "rootRef" | "declaration" | "metadata" | "spaceRef"
  >,
) {
  if (standingConversation(task))
    return spaceCompactsAhead(task.spaceRef.spaceId).pipe(
      Effect.map(
        (ahead): TaskIdleCompaction => ({
          taskId: task.taskId,
          mode: ahead ? "before_expiry" : "never",
          setBy: "space",
        }),
      ),
    )
  return Effect.succeed(
    Option.match(decodeMode(task.metadata?.[TASK_IDLE_COMPACTION_KEY]), {
      onNone: (): TaskIdleCompaction => ({
        taskId: task.taskId,
        mode: "on_return",
        setBy: "default",
      }),
      onSome: (mode): TaskIdleCompaction => ({
        taskId: task.taskId,
        mode,
        setBy: "task",
      }),
    }),
  )
}

function personTask(input: {
  readonly person: ContextIdentityRef
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const visible = yield* visiblePersonTask(input)
    const found =
      visible === undefined
        ? Option.none<TaskView>()
        : yield* (yield* TaskQueryService).getTask(visible.taskId)
    if (Option.isNone(found))
      return yield* new IdleCompactionRefused({
        code: "not_found",
        message: `Task ${input.taskId} was not found.`,
      })
    return found.value
  })
}

export const readIdleCompactionAsPerson = (input: {
  readonly person: ContextIdentityRef
  readonly taskId: string
}) => personTask(input).pipe(Effect.flatMap(idleCompactionOf))

export const setIdleCompactionAsPerson = (input: {
  readonly person: ContextIdentityRef
  readonly taskId: string
  readonly mode: IdleCompactionMode
}) =>
  Effect.gen(function* () {
    const task = yield* personTask(input)
    if (standingConversation(task))
      return yield* new IdleCompactionRefused({
        code: "set_by_space",
        message: `Task ${task.taskId} is its Space's standing conversation, whose idle compaction is its Space's setting: change "Compact the conversation ahead of time" in the Space's settings.`,
      })
    const seat = yield* taskSeatRoute({
      taskId: task.taskId,
      spaceId: task.spaceRef.spaceId,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new IdleCompactionRefused({
            code: "unavailable",
            message: "The Task's seat could not be read.",
            cause,
          }),
      ),
    )
    if (seat.kind === "remote")
      return yield* new IdleCompactionRefused({
        code: "seat_not_held",
        message: `Task ${task.taskId} is held by another of your computers; set its idle compaction from that computer.`,
      })
    yield* (yield* TaskCommandService)
      .replaceMetadata({
        taskId: task.taskId,
        change: (metadata) => ({
          ...metadata,
          [TASK_IDLE_COMPACTION_KEY]: input.mode,
        }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new IdleCompactionRefused({
              code: "unavailable",
              message: "The Task's idle compaction could not be recorded.",
              cause,
            }),
        ),
      )
    const changed: TaskIdleCompaction = {
      taskId: task.taskId,
      mode: input.mode,
      setBy: "task",
    }
    return changed
  })
