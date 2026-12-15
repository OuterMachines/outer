import { RAISE_TURN_SOURCE, type TaskTurn } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerTaskRaises } from "#outer/database/task-raise-schema"
import { executionInputs } from "#outer/execution-core/schema"

const RaiseMetadataSchema = Schema.Struct({
  raise: Schema.Struct({
    raiseId: Schema.NonEmptyString,
    step: Schema.optional(Schema.Finite),
  }),
})

const SteeringCommandKeySchema = Schema.Struct({
  steering: Schema.Struct({
    commandKey: Schema.NonEmptyString,
  }),
})

const RaiseRouteEntrySchema = Schema.Struct({
  catcherTaskId: Schema.String,
  toldAt: Schema.String,
  outcome: Schema.optional(Schema.String),
})

const decodeRaiseMetadata = Schema.decodeUnknownOption(RaiseMetadataSchema)
const decodeSteeringCommandKey = Schema.decodeUnknownOption(
  SteeringCommandKeySchema,
)
const decodeRouteEntries = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(RaiseRouteEntrySchema)),
)

const RAISE_COMMAND_KEY_PATTERN = /^raise:(raise:[^:]+):(\d+)$/u

type RaiseTurnRef = {
  readonly raiseId: string
  readonly step?: number
}

export type RaiseTurnStatus = {
  readonly raiseId: string
  readonly actionable: boolean
  readonly endedNotice: string
}

export function turnRaiseRef(
  turn: Pick<TaskTurn, "origin" | "metadata">,
): RaiseTurnRef | undefined {
  if (turn.origin.source === RAISE_TURN_SOURCE) {
    const fromOrigin = decodeRaiseMetadata(turn.origin.metadata)
    if (Option.isSome(fromOrigin)) {
      return fromOrigin.value.raise.step === undefined
        ? { raiseId: fromOrigin.value.raise.raiseId }
        : {
            raiseId: fromOrigin.value.raise.raiseId,
            step: fromOrigin.value.raise.step,
          }
    }
  }
  const steering = decodeSteeringCommandKey(turn.metadata)
  if (Option.isSome(steering)) {
    const matched = RAISE_COMMAND_KEY_PATTERN.exec(
      steering.value.steering.commandKey,
    )
    if (matched !== null && matched[1] !== undefined) {
      const step = Number(matched[2])
      return Number.isSafeInteger(step)
        ? { raiseId: matched[1], step }
        : { raiseId: matched[1] }
    }
  }
  return undefined
}

function endedReasonText(
  state: string,
  closedReason: string | null,
): string | undefined {
  if (state === "handled") return ": someone handled it"
  if (state === "closed") {
    if (closedReason === "recovered")
      return ": the Task that raised it recovered"
    if (closedReason === "canceled")
      return ": the Task that raised it was canceled"
    if (closedReason === "dismissed") return ": it was dismissed"
    if (closedReason === "expired") return ": it expired"
    return ""
  }
  return undefined
}

function evaluateRaiseTurn(input: {
  readonly ref: RaiseTurnRef
  readonly taskId: string
  readonly row:
    | {
        readonly raiseId: string
        readonly state: string
        readonly closedReason: string | null
        readonly summary: string
        readonly routeJson: string
      }
    | undefined
}): RaiseTurnStatus {
  const { ref, taskId, row } = input
  if (row === undefined) {
    return {
      raiseId: ref.raiseId,
      actionable: false,
      endedNotice: `[Raise ${ref.raiseId} already ended, so nothing more is needed and do not call tools.tasks.raise for it.]`,
    }
  }
  const ended = endedReasonText(row.state, row.closedReason)
  if (ended !== undefined) {
    return {
      raiseId: ref.raiseId,
      actionable: false,
      endedNotice: `[Raise ${ref.raiseId} (${row.summary}) already ended${ended}, so nothing more is needed and do not call tools.tasks.raise for it.]`,
    }
  }
  const route = Option.getOrElse(decodeRouteEntries(row.routeJson), () => [])
  const currentIndex = route.length - 1
  const current = route[currentIndex]
  const waitingHere =
    current !== undefined &&
    current.outcome === undefined &&
    current.catcherTaskId === taskId &&
    (ref.step === undefined || ref.step === currentIndex)
  return {
    raiseId: ref.raiseId,
    actionable: waitingHere,
    endedNotice: `[Raise ${ref.raiseId} (${row.summary}) is no longer waiting on this Task, so do not call tools.tasks.raise for it.]`,
  }
}

export function raiseTurnStatuses(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly turns: ReadonlyArray<
    Pick<TaskTurn, "turnId" | "origin" | "metadata">
  >
}) {
  return Effect.gen(function* () {
    const raiseRefs = new Map<string, RaiseTurnRef>()
    const raiseIds = new Set<string>()
    for (const turn of input.turns) {
      const ref = turnRaiseRef(turn)
      if (ref === undefined) continue
      raiseRefs.set(turn.turnId, ref)
      raiseIds.add(ref.raiseId)
    }
    const statuses = new Map<string, RaiseTurnStatus>()
    if (raiseIds.size === 0) return statuses
    const rows = yield* input.database.db
      .select({
        raiseId: outerTaskRaises.raiseId,
        state: outerTaskRaises.state,
        closedReason: outerTaskRaises.closedReason,
        summary: outerTaskRaises.summary,
        routeJson: outerTaskRaises.routeJson,
      })
      .from(outerTaskRaises)
      .where(inArray(outerTaskRaises.raiseId, [...raiseIds]))
      .all()
    const byId = new Map(rows.map((row) => [row.raiseId, row]))
    for (const [turnId, ref] of raiseRefs) {
      statuses.set(
        turnId,
        evaluateRaiseTurn({
          ref,
          taskId: input.taskId,
          row: byId.get(ref.raiseId),
        }),
      )
    }
    return statuses
  })
}

export function withdrawStaleTaskRaiseInputs(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly turns: ReadonlyArray<
    Pick<TaskTurn, "turnId" | "origin" | "metadata">
  >
}) {
  return Effect.gen(function* () {
    const statuses = yield* raiseTurnStatuses(input)
    const staleRefs = [...statuses.entries()].flatMap(([turnId, status]) =>
      status.actionable ? [] : [turnId],
    )
    if (staleRefs.length === 0) return new Set<string>()
    yield* input.database.db
      .update(executionInputs)
      .set({ state: "withdrawn" })
      .where(
        and(
          eq(executionInputs.taskId, input.taskId),
          eq(executionInputs.kind, "turn"),
          inArray(executionInputs.ref, staleRefs),
          eq(executionInputs.state, "queued"),
        ),
      )
      .run()
    return new Set(staleRefs)
  })
}
