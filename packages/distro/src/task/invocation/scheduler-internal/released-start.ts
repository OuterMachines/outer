import type { GatewayRecord } from "@outer/gate/contracts/common"
import type { TaskView } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  dependencyResultFields,
  dependencyResultSection,
  type DependencyResultReaders,
  taskSteeredTurns,
  taskSteeringNotes,
} from "@outer/invocation-kernel/scheduler/internal/attempt-input"
import { Clock, Effect, Option, Schema, type Types } from "effect"
import { handedFilesOf } from "#outer/conversation/task-message-files"
import {
  attachedFileLines,
  handedFileLines,
  type TurnAttachedFile,
} from "#outer/conversation/turn-attachments"
import {
  forwardedTurnLines,
  turnMessageIdLines,
} from "#outer/conversation/turn-text"
import { turnFromLines } from "@outer/gate/contracts/turn-from"
import { sinceChannelMessageSent } from "#outer/apps/channel-message-timing"
import {
  channelSender,
  taskDeliveryOf,
} from "#outer/task/composition/task-delivery"
import { consumedTurnLine } from "#outer/task/invocation/scheduler-internal/turn-input"
import type { ConsumedInput } from "#outer/execution-core/ports"
import type { TaskDependencyResult } from "@outer/invocation-kernel/scheduler/internal/task-dependencies"
import { releasedResultsOf } from "#outer/task/core/dependency-gates"
import { forkedTurnsPrompt } from "#outer/task/composition/forked-turns"
import { initialTaskTurn } from "#outer/task/projections/submission"

type AttachedByTurn = ReadonlyMap<string, ReadonlyArray<TurnAttachedFile>>

function steeredLines(task: TaskView, attached: AttachedByTurn) {
  const recorded = new Map(
    task.content.turns.map((turn) => [turn.turnId, turn]),
  )
  const notes = taskSteeringNotes(task)
  return taskSteeredTurns(task)
    .filter((turn) => turn.text.length > 0)
    .map((turn, index) => {
      const own = recorded.get(turn.turnId)
      const files = attached.get(turn.turnId) ?? []
      return own !== undefined && forwardedTurnLines(own).length > 0
        ? consumedTurnLine({ turn: own, attached: files })
        : [notes[index] ?? "", ...attachedFileLines(files)].join("\n")
    })
}

function saidToGoallessTask(task: TaskView, attached: AttachedByTurn) {
  const recorded = new Map(
    task.content.turns.map((turn) => [turn.turnId, turn]),
  )
  const said = taskSteeredTurns(task).flatMap((turn) => {
    const own = recorded.get(turn.turnId)
    return [
      turn.text,
      ...attachedFileLines(attached.get(turn.turnId) ?? []),
      ...(own === undefined ? [] : turnMessageIdLines(own)),
    ].filter((part) => part.trim().length > 0)
  })
  return said.length === 0
    ? undefined
    : [...handedFileLines(handedFilesOf(task)), ...said]
        .filter((part) => part.trim().length > 0)
        .join("\n\n")
}

const decodeToldOnMove = Schema.decodeUnknownOption(
  Schema.Struct({
    toldOnMove: Schema.Struct({
      text: Schema.String,
      attemptsAtMove: Schema.Number,
    }),
  }),
)

export function toldOnMove(task: Pick<TaskView, "metadata" | "attempts">) {
  return Option.match(decodeToldOnMove(task.metadata), {
    onNone: () => [],
    onSome: ({ toldOnMove: told }) =>
      task.attempts.length <= told.attemptsAtMove + 1 ? [told.text] : [],
  })
}

function askedLines(task: TaskView) {
  const route = Option.getOrUndefined(taskDeliveryOf(task))
  if (route !== undefined)
    return turnFromLines(channelSender({ delivery: route }))
  const from = initialTaskTurn(task)?.origin.from
  return from === undefined || from.kind === "task" ? [] : turnFromLines(from)
}

export function goalPrompt(
  task: TaskView,
  attached: AttachedByTurn = new Map(),
) {
  const said =
    task.declaration?.withoutGoal === true
      ? saidToGoallessTask(task, attached)
      : undefined
  if (said !== undefined) return [said, ...toldOnMove(task)].join("\n\n")
  return [
    task.goalContent.statement,
    task.goalContent.details ?? "",
    askedLines(task).join("\n"),
    ...handedFileLines(handedFilesOf(task)),
    ...forkedTurnsPrompt(task),
    ...steeredLines(task, attached),
    ...toldOnMove(task),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n")
}

type ReleasedStartText = {
  readonly prompt: string
  readonly fields: GatewayRecord
}

export function releasedStartText<E2, E3, E4>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskView
  readonly inputs: ReadonlyArray<ConsumedInput>
  readonly readBefore: ReadonlySet<string>
  readonly readers: DependencyResultReaders
  readonly sentMarks: (
    results: ReadonlyArray<TaskDependencyResult>,
  ) => Effect.Effect<ReadonlyArray<TaskDependencyResult>, E2>
  readonly attachedOf: (
    turnIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, ReadonlyArray<TurnAttachedFile>>, E3>
  readonly eventsHeard: (refs: ReadonlyArray<string>) => Effect.Effect<
    {
      readonly prompts: ReadonlyArray<string>
      readonly dueAt: string | undefined
    },
    E4
  >
}) {
  return Effect.gen(function* () {
    const results = input.inputs.flatMap((entry) =>
      entry.kind === "result" ? [entry.ref] : [],
    )
    const events = input.inputs.flatMap((entry) =>
      entry.kind === "event" ? [entry.ref] : [],
    )
    const { prompts: heard, dueAt } = yield* input.eventsHeard(events)
    const goallessEventOnly =
      input.task.declaration?.withoutGoal === true &&
      events.length > 0 &&
      !input.inputs.some(
        (entry) => entry.kind === "turn" || entry.kind === "answer",
      )
    const opening = initialTaskTurn(input.task)
    const givesOpening =
      opening !== undefined &&
      input.inputs.some(
        (entry) => entry.kind === "turn" && entry.ref === opening.turnId,
      )
    const told: TaskView = {
      ...input.task,
      content: {
        ...input.task.content,
        turns: input.task.content.turns.filter(
          (turn) => !input.readBefore.has(turn.turnId),
        ),
      },
    }
    const dependsOnOrder = new Map(
      input.task.dependsOn.map((dependency, index) => [
        dependency.taskId,
        index,
      ]),
    )
    const released = yield* input.sentMarks(
      (yield* releasedResultsOf({
        database: input.database,
        task: input.task,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        refs: results,
      }))
        .map(({ result }) => result)
        .toSorted(
          (left, right) =>
            (dependsOnOrder.get(left.taskId) ?? dependsOnOrder.size) -
            (dependsOnOrder.get(right.taskId) ?? dependsOnOrder.size),
        ),
    )
    const fields: Types.Mutable<GatewayRecord> = {
      ...dependencyResultFields({ results: released }),
      steering: {
        carried: [
          ...new Set([
            ...input.inputs.flatMap((entry) =>
              entry.kind === "turn" ? [entry.ref] : [],
            ),
            ...taskSteeredTurns(told).map((turn) => turn.turnId),
          ]),
        ],
      },
    }
    if (events[0] !== undefined) fields["triggerEvent"] = events[0]
    if (dueAt !== undefined) fields["dueAt"] = dueAt
    const attached = yield* input.attachedOf(
      taskSteeredTurns(told).map((turn) => turn.turnId),
    )
    const text: ReleasedStartText = {
      prompt: [
        goallessEventOnly
          ? toldOnMove(input.task).join("\n\n")
          : givesOpening
            ? [
                ...handedFileLines(handedFilesOf(told)),
                ...steeredLines(told, attached),
              ].join("\n\n")
            : goalPrompt(told, attached),
        ...heard,
        released.length === 0
          ? ""
          : dependencyResultSection({
              results: released,
              readers: input.readers,
            }),
      ]
        .filter((part) => part.trim().length > 0)
        .join("\n\n"),
      fields,
    }
    yield* channelTurnsStarted(input.task, fields)
    return text
  })
}

function channelTurnsStarted(task: TaskView, fields: GatewayRecord) {
  const carried = new Set(
    Schema.decodeUnknownOption(
      Schema.Struct({
        steering: Schema.Struct({ carried: Schema.Array(Schema.String) }),
      }),
    )(fields).pipe(
      Option.match({
        onNone: () => [],
        onSome: (decoded) => decoded.steering.carried,
      }),
    ),
  )
  const route = Option.getOrUndefined(taskDeliveryOf(task))
  const opening = initialTaskTurn(task)
  const started = task.content.turns.flatMap((turn) => {
    if (!carried.has(turn.turnId)) return []
    const from = turn.origin.from
    if (from?.kind === "channel")
      return [
        {
          channel: from.channel,
          thread: from.thread,
          messageId: from.messageId,
        },
      ]
    return route !== undefined && turn.turnId === opening?.turnId
      ? [
          {
            channel: route.channel,
            thread: route.thread,
            messageId: route.messageId,
          },
        ]
      : []
  })
  const firstFromChannel =
    started.length === 0 && route !== undefined && task.attempts.length <= 1
      ? [
          {
            channel: route.channel,
            thread: route.thread,
            messageId: route.messageId,
          },
        ]
      : []
  return Effect.forEach(
    [...started, ...firstFromChannel],
    (turn) =>
      Effect.gen(function* () {
        yield* Effect.logInfo(
          "An Attempt's turn starts with a channel message.",
          {
            code: "channel_message_turn_started",
            taskId: task.taskId,
            channelId: turn.channel,
            ...(turn.messageId === undefined
              ? {}
              : { messageId: turn.messageId }),
            ...(yield* sinceChannelMessageSent({
              messageId: turn.messageId,
              thread: turn.thread,
            })),
          },
        )
      }),
    { discard: true },
  )
}
