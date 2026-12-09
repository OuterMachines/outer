import {
  AuthoringAddressRefSchema,
  type AuthoringAddress,
} from "@outer/gate/contracts/space-thread"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import {
  TASK_THREAD_ANCHOR_KEY,
  TaskThreadAnchorSchema,
} from "@outer/gate/contracts/task-transcript"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { TASK_GRAPH_CHILD_CREATOR } from "#outer/task/persistence/repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerAuthoringAddresses } from "#outer/database/authoring-admission-schema"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"

import { conversationRootOf } from "#outer/spaces/default-root"
import {
  restoredConversationOf,
  taskTurnIds,
} from "#outer/conversation/conversation-reader"
import { AdmissionReceiptRepository } from "#outer/task/ingress/admission-receipts"
import { taskDeliveryOf } from "#outer/task/composition/task-delivery"

export type AuthoredTurnRoot =
  | {
      readonly kind: "conversation"
      readonly address: AuthoringAddress
    }
  | {
      readonly kind: "root_input"
      readonly address: AuthoringAddress
    }

const decodeAuthoringAddressRef = Schema.decodeUnknownSync(
  AuthoringAddressRefSchema,
)

type AuthoredTurnTask = Pick<
  TaskRecord,
  "taskId" | "rootRef" | "metadata" | "identity"
> &
  Partial<Pick<TaskRecord, "origin">>

function answersOwnChannelThread(task: AuthoredTurnTask) {
  return (
    task.taskId !== task.rootRef.taskId &&
    task.origin !== undefined &&
    Option.isSome(taskDeliveryOf({ origin: task.origin }))
  )
}

type AuthoredTurnLane = {
  readonly kind: AuthoredTurnRoot["kind"]
  readonly spaceId: string
  readonly authoringAddressId: string
  readonly turnId: string
}

function turnIdsOf(task: AuthoredTurnTask) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const turns = yield* taskTurnIds({
      database,
      spaceId: task.identity.spaceId,
      taskId: task.taskId,
      restored: restoredConversationOf(task.metadata),
    })
    return turns.map((turn) => turn.turnId)
  })
}

function laneOfTurn(task: AuthoredTurnTask, turnId: string) {
  const input = { task }
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const rows = yield* db
      .select({
        authoringAddressId: outerAuthoringAddresses.authoringAddressId,
        sourceKind: outerAuthoringAddresses.sourceKind,
      })
      .from(outerAuthoringAddresses)
      .where(
        and(
          eq(outerAuthoringAddresses.taskId, input.task.taskId),
          eq(outerAuthoringAddresses.turnId, turnId),
          eq(outerAuthoringAddresses.rootId, input.task.rootRef.taskId),
        ),
      )
      .all()
    const [row] = rows
    if (!row || rows.length !== 1) return Option.none<AuthoredTurnLane>()
    if (row.sourceKind !== "root") return Option.none<AuthoredTurnLane>()
    const conversation =
      answersOwnChannelThread(input.task) ||
      Option.isSome(yield* conversationRootOf(input.task.rootRef.taskId))
    const lane: AuthoredTurnLane = {
      kind: conversation ? "conversation" : "root_input",
      spaceId: input.task.identity.spaceId,
      authoringAddressId: row.authoringAddressId,
      turnId,
    }
    return Option.some(lane)
  })
}

export function authoredTurnLaneFor(input: {
  readonly task: AuthoredTurnTask
  readonly turnId?: string
}) {
  return Effect.gen(function* () {
    const [turnId] = yield* turnIdsOf(input.task)
    return turnId === undefined ||
      (input.turnId !== undefined && turnId !== input.turnId)
      ? Option.none<AuthoredTurnLane>()
      : yield* laneOfTurn(input.task, turnId)
  })
}

function consumedAuthoredTurnId(task: AuthoredTurnTask) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const authored = new Set(
      (yield* db
        .select({ turnId: outerAuthoringAddresses.turnId })
        .from(outerAuthoringAddresses)
        .where(
          and(
            eq(outerAuthoringAddresses.taskId, task.taskId),
            eq(outerAuthoringAddresses.rootId, task.rootRef.taskId),
          ),
        )
        .all()).map((row) => row.turnId),
    )
    if (authored.size === 0) return undefined
    const inputs = yield* db
      .select({ ref: executionInputs.ref, state: executionInputs.state })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, task.taskId),
          eq(executionInputs.kind, "turn"),
        ),
      )
      .all()
    const consumed = new Set(
      inputs.filter((row) => row.state === "consumed").map((row) => row.ref),
    )
    const recordedHere = new Set(inputs.map((row) => row.ref))
    const bornFromItsTurn = task.rootRef.taskId !== task.taskId
    return (yield* turnIdsOf(task))
      .filter(
        (turnId, position) =>
          authored.has(turnId) &&
          (consumed.has(turnId) ||
            !recordedHere.has(turnId) ||
            (bornFromItsTurn && position === 0)),
      )
      .at(-1)
  })
}

export function standingAuthoredTurnRootFor(input: {
  readonly task: AuthoredTurnTask
}) {
  return Effect.gen(function* () {
    const turnId = yield* consumedAuthoredTurnId(input.task)
    return turnId === undefined
      ? Option.none<AuthoredTurnRoot>()
      : yield* rootOfLane(input.task, yield* laneOfTurn(input.task, turnId))
  })
}

function rootOfLane(
  task: AuthoredTurnTask,
  lane: Option.Option<AuthoredTurnLane>,
) {
  const input = { task }
  return Effect.gen(function* () {
    if (Option.isNone(lane)) return Option.none<AuthoredTurnRoot>()
    const address =
      yield* (yield* AdmissionReceiptRepository).loadAuthoringAddress(
        decodeAuthoringAddressRef({
          kind: "authoring_address",
          authoringAddressId: lane.value.authoringAddressId,
        }),
      )
    if (
      address === null ||
      address.taskRef.taskId !== input.task.taskId ||
      address.turnId !== lane.value.turnId ||
      address.rootRef.taskId !== input.task.rootRef.taskId
    )
      return Option.none<AuthoredTurnRoot>()
    return Option.some({ kind: lane.value.kind, address })
  })
}

type CommissionedTask = Pick<
  TaskView,
  | "taskId"
  | "rootRef"
  | "metadata"
  | "lineage"
  | "standing"
  | "triggers"
  | "detached"
  | "attempts"
  | "identity"
> &
  Partial<Pick<TaskView, "origin">>

export type CommissioningTurnRoot<T extends CommissionedTask> = {
  readonly authoringTask: T
  readonly authored: AuthoredTurnRoot
}

const decodeCommissionedChild = Schema.decodeUnknownOption(
  Schema.Struct({
    createdBy: Schema.Literal(TASK_GRAPH_CHILD_CREATOR),
    actorAttemptId: Schema.String,
    [TASK_THREAD_ANCHOR_KEY]: TaskThreadAnchorSchema,
  }),
)

function commissioningTurnIdOf(
  child: CommissionedTask,
  parent: CommissionedTask,
) {
  const metadata = Option.getOrUndefined(
    decodeCommissionedChild(child.metadata),
  )
  if (metadata === undefined) return undefined
  const anchor = metadata[TASK_THREAD_ANCHOR_KEY]
  return anchor.taskId === parent.taskId &&
    parent.attempts.some(
      (attempt) => attempt.attemptId === metadata.actorAttemptId,
    )
    ? anchor.turnId
    : undefined
}

function runsUnattended(task: CommissionedTask) {
  return (
    task.standing === true ||
    task.triggers !== undefined ||
    task.detached === true
  )
}

const decodeFiledChild = Schema.decodeUnknownOption(
  Schema.Struct({
    createdBy: Schema.Literal(TASK_GRAPH_CHILD_CREATOR),
    actorAttemptId: Schema.String,
  }),
)

function filedByAnotherTask<T extends CommissionedTask, E, R>(input: {
  readonly child: T
  readonly parent: T
  readonly loadTask: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    const none = Option.none<CommissioningTurnRoot<T>>()
    const filed = Option.getOrUndefined(decodeFiledChild(input.child.metadata))
    if (filed === undefined) return none
    const { db } = yield* SqliteGatewayDatabase
    const [actor] = yield* db
      .select({ taskId: executionAttempts.taskId })
      .from(executionAttempts)
      .where(eq(executionAttempts.attemptId, filed.actorAttemptId))
      .limit(1)
      .all()
    if (
      actor === undefined ||
      actor.taskId === input.parent.taskId ||
      actor.taskId === input.child.taskId
    )
      return none
    const filer = yield* input.loadTask(actor.taskId)
    if (
      Option.isNone(filer) ||
      filer.value.rootRef.taskId !== input.child.rootRef.taskId ||
      runsUnattended(filer.value)
    )
      return none
    const handled = yield* db
      .select({ turnId: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, actor.taskId),
          eq(executionInputs.kind, "turn"),
          eq(executionInputs.state, "consumed"),
          eq(executionInputs.attemptId, filed.actorAttemptId),
        ),
      )
      .orderBy(desc(executionInputs.acceptOrder))
      .all()
    for (const { turnId } of handled) {
      const authored = yield* rootOfLane(
        filer.value,
        yield* laneOfTurn(filer.value, turnId),
      )
      if (Option.isSome(authored))
        return Option.some({
          authoringTask: filer.value,
          authored: authored.value,
        })
    }
    return none
  })
}

export function commissioningTurnRootFor<
  T extends CommissionedTask,
  E,
  R,
>(input: {
  readonly task: T
  readonly loadTask: (taskId: string) => Effect.Effect<Option.Option<T>, E, R>
}) {
  return Effect.gen(function* () {
    const none = Option.none<CommissioningTurnRoot<T>>()
    const visited = new Set([input.task.taskId])
    let task = input.task
    while (!runsUnattended(task)) {
      const parentTaskId = parentTaskIdOf(task)
      if (parentTaskId === undefined || visited.has(parentTaskId)) return none
      visited.add(parentTaskId)
      const parent = yield* input.loadTask(parentTaskId)
      if (
        Option.isNone(parent) ||
        parent.value.rootRef.taskId !== task.rootRef.taskId
      )
        return none
      const turnId = commissioningTurnIdOf(task, parent.value)
      const authored =
        turnId === undefined
          ? Option.none<AuthoredTurnRoot>()
          : yield* rootOfLane(
              parent.value,
              yield* laneOfTurn(parent.value, turnId),
            )
      if (Option.isSome(authored))
        return Option.some({
          authoringTask: parent.value,
          authored: authored.value,
        })
      const filed = yield* filedByAnotherTask({
        child: task,
        parent: parent.value,
        loadTask: input.loadTask,
      })
      if (Option.isSome(filed)) return filed
      task = parent.value
    }
    return none
  })
}

export function authoredTurnWaiting(task: AuthoredTurnTask) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const rows = yield* db
      .select({ turnId: outerAuthoringAddresses.turnId })
      .from(executionInputs)
      .innerJoin(
        outerAuthoringAddresses,
        and(
          eq(outerAuthoringAddresses.taskId, executionInputs.taskId),
          eq(outerAuthoringAddresses.turnId, executionInputs.ref),
          eq(outerAuthoringAddresses.rootId, task.rootRef.taskId),
        ),
      )
      .where(
        and(
          eq(executionInputs.taskId, task.taskId),
          eq(executionInputs.kind, "turn"),
          eq(executionInputs.state, "queued"),
        ),
      )
      .limit(1)
      .all()
    return rows.length > 0
  })
}
