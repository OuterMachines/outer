import type { TaskTurn } from "@outer/gate/contracts/task"
import {
  dependencyResultSection,
  type DependencyResultReaders,
  steeringNote,
} from "@outer/invocation-kernel/scheduler/internal/attempt-input"
import {
  attachedFileLines,
  type TurnAttachedFile,
} from "#outer/conversation/turn-attachments"
import { recordValue } from "#outer/task/invocation/scheduler-internal/coerce"
import {
  hasCancelledTurnEndSettle,
  TURN_END_SETTLE_CANCELLED_NOTICE,
} from "#outer/execution-core/turn-end-requests"
import type { TaskDependencyResult } from "@outer/invocation-kernel/scheduler/internal/task-dependencies"
import { Effect, Predicate } from "effect"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { ConsumedInput } from "#outer/execution-core/ports"
import { raiseTurnStatuses } from "#outer/task/core/raise-turn-status"
import {
  forwardedTurnBody,
  turnMessageIdLines,
  turnText,
} from "#outer/conversation/turn-text"

type ConsumedTurn = {
  readonly turn: TaskTurn
  readonly attached: ReadonlyArray<TurnAttachedFile>
}

export function consumedTurnLine(
  consumed: ConsumedTurn,
  overrideText?: string,
) {
  const text = overrideText ?? turnText(consumed.turn.submission)
  const commandKey = recordValue(
    recordValue(consumed.turn.metadata).steering,
  ).commandKey
  const said =
    overrideText === undefined &&
    Predicate.isString(commandKey) &&
    commandKey.startsWith("folder-rebase:")
      ? steeringNote({ commandKey, text, from: consumed.turn.origin.from })
      : text
  return [
    ...forwardedTurnBody(consumed.turn, said),
    ...(hasCancelledTurnEndSettle(consumed.turn.metadata)
      ? [TURN_END_SETTLE_CANCELLED_NOTICE]
      : []),
    ...attachedFileLines(consumed.attached),
    ...turnMessageIdLines(consumed.turn),
  ].join("\n")
}

export function consumedTurnText<E, E2, E4>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly consumed: ReadonlyArray<ConsumedInput>
  readonly readers: DependencyResultReaders
  readonly turn: (turnId: string) => Effect.Effect<ConsumedTurn | undefined, E2>
  readonly results: (
    refs: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<TaskDependencyResult>, E>
  readonly events: (
    refs: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, E4>
}) {
  return Effect.gen(function* () {
    const turns = yield* Effect.forEach(
      input.consumed.flatMap((entry) =>
        entry.kind === "turn" || entry.kind === "answer" ? [entry.ref] : [],
      ),
      input.turn,
    )
    const sorted = turns
      .flatMap((consumed) => (consumed === undefined ? [] : [consumed]))
      .sort((left, right) => left.turn.sequence - right.turn.sequence)
    const statuses = yield* raiseTurnStatuses({
      database: input.database,
      taskId: input.taskId,
      turns: sorted.map((consumed) => consumed.turn),
    })
    const staleNotices: Array<string> = []
    const active = sorted.filter((consumed) => {
      const status = statuses.get(consumed.turn.turnId)
      if (status !== undefined && !status.actionable) {
        staleNotices.push(status.endedNotice)
        return false
      }
      return true
    })
    const parts: Array<string> = active.map((consumed) =>
      consumedTurnLine(consumed),
    )
    parts.push(
      ...(yield* input.events(
        input.consumed.flatMap((entry) =>
          entry.kind === "event" ? [entry.ref] : [],
        ),
      )),
    )
    const settled = yield* input.results(
      input.consumed.flatMap((entry) =>
        entry.kind === "result" ? [entry.ref] : [],
      ),
    )
    if (settled.length > 0)
      parts.push(
        dependencyResultSection({ results: settled, readers: input.readers }),
      )
    if (parts.length === 0 && staleNotices.length > 0)
      return staleNotices.join("\n\n")
    return parts.length === 0 ? undefined : parts.join("\n\n")
  })
}
