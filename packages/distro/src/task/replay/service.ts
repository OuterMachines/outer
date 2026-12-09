import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { isNull } from "drizzle-orm"
import { executionAttempts } from "#outer/execution-core/schema"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import {
  type TaskEvidenceRef,
  TaskEvidenceRefSchema,
  type TaskAttemptRef,
  type TaskRecord,
} from "@outer/gate/contracts/task"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { taskEvidenceRefFromRecord } from "../../evidence/refs.js"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { canonicalJson } from "../../space-lanes/canonical-json.js"
import { TaskService } from "../../roots/service.js"
import { TaskCommandService } from "../commands/service.js"
import { taskShellError, type TaskShellError } from "../errors.js"
import { TaskQueryService } from "../queries/service.js"
import * as Crypto from "@outer/utils/crypto"

const TaskReplayNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const TaskReplayDiagnosticSchema = Schema.Struct({
  kind: Schema.Literals([
    "missing_replay_fact",
    "interrupted_attempt",
    "missing_evidence",
    "missing_wait_record",
    "ownership_mismatch",
  ]),
  taskId: TaskReplayNonEmptyStringSchema,
  attemptId: Schema.optional(TaskReplayNonEmptyStringSchema),
  summary: TaskReplayNonEmptyStringSchema,
})
export type TaskReplayDiagnostic = Schema.Schema.Type<
  typeof TaskReplayDiagnosticSchema
>

export const TaskReplayAttemptRecoverySchema = Schema.Struct({
  attemptId: TaskReplayNonEmptyStringSchema,
  action: Schema.Literals(["already_terminal", "preserved_live_attempt"]),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type TaskReplayAttemptRecovery = Schema.Schema.Type<
  typeof TaskReplayAttemptRecoverySchema
>

export const TaskReplayPartialSagaSchema = Schema.Struct({
  attemptId: TaskReplayNonEmptyStringSchema,
  policy: Schema.Literals(["already_settled", "left_to_recover"]),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type TaskReplayPartialSaga = Schema.Schema.Type<
  typeof TaskReplayPartialSagaSchema
>

export const TaskReplayOwnershipSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  ownerPrincipal: OwnerPrincipalRefSchema,
})

export const TaskReplayResultSchema = Schema.Struct({
  taskId: TaskReplayNonEmptyStringSchema,
  status: Schema.String,
  ownership: TaskReplayOwnershipSchema,
  recoveredAttempts: Schema.Array(TaskReplayAttemptRecoverySchema),
  partialSagas: Schema.Array(TaskReplayPartialSagaSchema),
  nestedAttemptIds: Schema.Array(TaskReplayNonEmptyStringSchema),
  settlementEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  diagnostics: Schema.Array(TaskReplayDiagnosticSchema),
})
export type TaskReplayResult = Schema.Schema.Type<typeof TaskReplayResultSchema>

const decodeReplayResult = Schema.decodeUnknownSync(TaskReplayResultSchema)

export type TaskReplayServiceApi = {
  readonly recoverTask: (input: {
    readonly taskId: string
    readonly now?: string
  }) => Effect.Effect<
    TaskReplayResult,
    TaskShellError | PlatformError,
    Crypto.Crypto
  >
  readonly recoverAll: (input?: {
    readonly now?: string
  }) => Effect.Effect<
    ReadonlyArray<TaskReplayResult>,
    TaskShellError | PlatformError,
    Crypto.Crypto
  >
}

export class TaskReplayService extends EffectContext.Service<
  TaskReplayService,
  TaskReplayServiceApi
>()("@outer/distro/TaskReplayService") {}

export const TaskReplayFaultPointSchema = Schema.Literals([
  "before_wait_authority_commit",
  "after_wait_authority_commit",
  "before_attempt_authority_commit",
  "after_attempt_authority_commit",
  "before_projection_publish",
  "after_projection_publish",
])
export type TaskReplayFaultPoint = Schema.Schema.Type<
  typeof TaskReplayFaultPointSchema
>

export type TaskReplayFaultInjectorApi = {
  readonly checkpoint: (input: {
    readonly point: TaskReplayFaultPoint
    readonly taskId: string
    readonly attemptId?: string
  }) => Effect.Effect<void, Error>
}

function uniqueSortedStrings(values: ReadonlyArray<string>) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function uniqueSortedEvidenceRefs(values: ReadonlyArray<TaskEvidenceRef>) {
  const byIdentity = new Map<string, TaskEvidenceRef>()
  for (const value of values) {
    byIdentity.set(canonicalJson(value), value)
  }
  return [...byIdentity.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, value]) => value)
}

function replayApplicationOrder(
  task: TaskRecord,
): Effect.Effect<ReadonlyArray<TaskAttemptRef>, TaskShellError> {
  return Effect.gen(function* () {
    const attemptById = new Map<string, TaskAttemptRef>()
    for (const attempt of task.attempts) {
      if (attemptById.has(attempt.execution.attemptRef.attemptId)) {
        return yield* Effect.fail(
          taskShellError({
            message: `Task ${task.taskId} has ambiguous duplicate Attempt ${attempt.execution.attemptRef.attemptId}.`,
            module: "task.replay",
          }),
        )
      }
      attemptById.set(attempt.execution.attemptRef.attemptId, attempt)
    }

    const childrenByParent = new Map<string, TaskAttemptRef[]>()
    for (const attempt of task.attempts) {
      const parentRef = attempt.execution.parentAttemptRef
      if (!parentRef) continue
      const referencedTaskIds = [
        parentRef.taskRef.taskId,
        parentRef.attemptRef.taskId,
      ]
      const distinctTaskIds = new Set(referencedTaskIds)
      if (distinctTaskIds.size !== 1) {
        return yield* Effect.fail(
          taskShellError({
            message: `Nested Attempt ${attempt.execution.attemptRef.attemptId} has an ambiguous parent Task address.`,
            module: "task.replay",
          }),
        )
      }
      const parentTaskId = referencedTaskIds[0]
      if (parentTaskId !== task.taskId) continue
      const parent = attemptById.get(parentRef.attemptRef.attemptId)
      if (
        !parent ||
        parentRef.rootRef.taskId !== task.rootRef.taskId ||
        parent.execution.rootRef.taskId !== parentRef.rootRef.taskId ||
        parent.taskId !== parentRef.taskRef.taskId
      ) {
        return yield* Effect.fail(
          taskShellError({
            message: `Nested Attempt ${attempt.execution.attemptRef.attemptId} has an invalid parent backlink.`,
            module: "task.replay",
          }),
        )
      }
      const children =
        childrenByParent.get(parent.execution.attemptRef.attemptId) ?? []
      children.push(attempt)
      childrenByParent.set(parent.execution.attemptRef.attemptId, children)
    }

    const visitState = new Map<string, "visiting" | "visited">()
    const ordered: TaskAttemptRef[] = []
    const visit = (
      attempt: TaskAttemptRef,
    ): Effect.Effect<void, TaskShellError> =>
      Effect.gen(function* () {
        const state = visitState.get(attempt.execution.attemptRef.attemptId)
        if (state === "visited") return
        if (state === "visiting") {
          yield* Effect.fail(
            taskShellError({
              message: `Task ${task.taskId} has cyclic Invocation ancestry at ${attempt.execution.attemptRef.attemptId}.`,
              module: "task.replay",
            }),
          )
        }
        visitState.set(attempt.execution.attemptRef.attemptId, "visiting")
        for (const child of childrenByParent.get(
          attempt.execution.attemptRef.attemptId,
        ) ?? []) {
          yield* visit(child)
        }
        visitState.set(attempt.execution.attemptRef.attemptId, "visited")
        ordered.push(attempt)
      })

    for (const attempt of task.attempts) yield* visit(attempt)
    return ordered
  })
}

function partialSagaFromRecovery(
  recovery: TaskReplayAttemptRecovery,
): TaskReplayPartialSaga {
  const policy =
    recovery.action === "already_terminal"
      ? "already_settled"
      : "left_to_recover"
  return {
    attemptId: recovery.attemptId,
    policy,
    evidenceRefs: recovery.evidenceRefs,
  }
}

function evidenceRefsForIds(input: {
  readonly taskId: string
  readonly evidenceIds: ReadonlyArray<string>
  readonly evidenceById: ReadonlyMap<string, TaskEvidenceRef>
}) {
  const refs: TaskEvidenceRef[] = []
  const missing: string[] = []
  for (const evidenceId of input.evidenceIds) {
    const ref = input.evidenceById.get(evidenceId)
    if (ref) {
      refs.push(ref)
      continue
    }
    missing.push(evidenceId)
  }
  return { refs, missing }
}

const makeTaskReplayService = (input: {
  readonly faultInjector?: TaskReplayFaultInjectorApi
}) =>
  Effect.gen(function* () {
    const kernel = yield* TaskCommandService
    const taskQueries = yield* TaskQueryService
    const database = yield* SqliteGatewayDatabase
    const evidenceRepository = taskEvidenceOf(database)
    const taskTrees = yield* Effect.serviceOption(TaskService)
    const tenancyOwners = yield* Effect.serviceOption(
      TaskTenancyOwnerQueryService,
    )
    const faultInjector = input.faultInjector
      ? Option.some(input.faultInjector)
      : Option.none<TaskReplayFaultInjectorApi>()

    const checkpoint = (input: {
      readonly point: TaskReplayFaultPoint
      readonly taskId: string
      readonly attemptId?: string
    }) =>
      Option.isSome(faultInjector)
        ? faultInjector.value.checkpoint(input)
        : Effect.void

    const writeDiagnostic = (input: {
      readonly kind: TaskReplayDiagnostic["kind"]
      readonly taskId: string
      readonly attemptId?: string
      readonly summary: string
    }) =>
      Effect.logWarning(`Task replay diagnostic: ${input.summary}`).pipe(
        Effect.annotateLogs({
          diagnosticKind: input.kind,
          taskId: input.taskId,
          ...(input.attemptId === undefined
            ? {}
            : { attemptId: input.attemptId }),
        }),
        Effect.as({
          kind: input.kind,
          taskId: input.taskId,
          ...(input.attemptId === undefined
            ? {}
            : { attemptId: input.attemptId }),
          summary: input.summary,
        }),
      )

    const recoverAttempt = (input: {
      readonly task: TaskRecord
      readonly attempt: TaskAttemptRef
      readonly evidenceById: ReadonlyMap<string, TaskEvidenceRef>
      readonly diagnostics: TaskReplayDiagnostic[]
    }) =>
      Effect.gen(function* () {
        if (input.attempt.settlement?.lifecycle === "terminal") {
          const output = evidenceRefsForIds({
            taskId: input.task.taskId,
            evidenceIds: input.attempt.settlement.evidenceRefs.map(
              (ref) => ref.evidenceId,
            ),
            evidenceById: input.evidenceById,
          })
          if (output.missing.length > 0) {
            const diagnostic = yield* writeDiagnostic({
              kind: "missing_evidence",
              taskId: input.task.taskId,
              attemptId: input.attempt.execution.attemptRef.attemptId,
              summary: `Terminal invocation ${input.attempt.execution.attemptRef.attemptId} references missing evidence: ${output.missing.join(
                ", ",
              )}.`,
            })
            input.diagnostics.push(diagnostic)
          }
          return {
            attemptId: input.attempt.execution.attemptRef.attemptId,
            action: "already_terminal" as const,
            evidenceRefs: input.attempt.settlement.evidenceRefs,
          }
        }

        return {
          attemptId: input.attempt.execution.attemptRef.attemptId,
          action: "preserved_live_attempt" as const,
          evidenceRefs: input.attempt.evidenceRefs,
        }
      })

    const requireOwnership = (task: TaskRecord) =>
      Effect.gen(function* () {
        if (Option.isNone(taskTrees) || Option.isNone(tenancyOwners)) {
          return yield* Effect.fail(
            taskShellError({
              message:
                "Task replay requires canonical root Task and tenancy-owner authority.",
              module: "task.replay",
            }),
          )
        }
        const maybeRoot = yield* taskTrees.value.getRoot(task.rootRef.taskId)
        if (Option.isNone(maybeRoot)) {
          return yield* Effect.fail(
            taskShellError({
              message: `Task ${task.taskId} references missing root Task ${task.rootRef.taskId}.`,
              module: "task.replay",
            }),
          )
        }
        const taskTree = maybeRoot.value
        const attached = taskTree.tasks.some(
          (taskRef) =>
            taskRef.taskId === task.taskId &&
            taskRef.goal.ref.rootId === taskTree.root.rootId,
        )
        if (!attached) {
          return yield* Effect.fail(
            taskShellError({
              message: `Task ${task.taskId} is not structurally attached to root Task ${taskTree.root.rootId}.`,
              module: "task.replay",
            }),
          )
        }
        const attemptOrder = yield* replayApplicationOrder(task)
        const binding = yield* tenancyOwners.value.require({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: task.rootRef,
        })
        return {
          taskTree,
          ownership: {
            rootRef: binding.rootRef,
            ownerPrincipal: binding.ownerPrincipal,
          },
          attemptOrder,
        }
      })

    const recoverTask: TaskReplayServiceApi["recoverTask"] = (input) =>
      Effect.gen(function* () {
        const maybeTask = yield* taskQueries.getTask(input.taskId)
        if (Option.isNone(maybeTask)) {
          return yield* Effect.fail(
            new Error(`Task "${input.taskId}" was not found.`),
          )
        }
        const task = maybeTask.value
        const owned = yield* requireOwnership(task)
        const evidence = yield* evidenceRepository.listEvidenceForTask(
          task.taskId,
        )
        const evidenceById = new Map<string, TaskEvidenceRef>(
          evidence.map(
            (record) =>
              [record.evidenceId, taskEvidenceRefFromRecord(record)] as const,
          ),
        )
        const diagnostics: TaskReplayDiagnostic[] = []
        const recoveredAttemptById = new Map<
          string,
          TaskReplayAttemptRecovery
        >()
        for (const attempt of owned.attemptOrder) {
          recoveredAttemptById.set(
            attempt.execution.attemptRef.attemptId,
            yield* recoverAttempt({
              task,
              attempt,
              evidenceById,
              diagnostics,
            }),
          )
        }
        const recoveredAttempts: TaskReplayAttemptRecovery[] = []
        for (const attempt of task.attempts) {
          const recovery = recoveredAttemptById.get(
            attempt.execution.attemptRef.attemptId,
          )
          if (!recovery) {
            return yield* Effect.fail(
              taskShellError({
                message: `Task ${task.taskId} did not recover Attempt ${attempt.execution.attemptRef.attemptId}.`,
                module: "task.replay",
              }),
            )
          }
          recoveredAttempts.push(recovery)
        }
        const latest = yield* taskQueries.getTask(task.taskId)
        const recoveredTask = Option.isSome(latest) ? latest.value : task
        const settlementEvidenceRefs = uniqueSortedEvidenceRefs([
          ...(recoveredTask.settlement?.evidenceRefs ?? []),
          ...recoveredTask.attempts.flatMap(
            (attempt) => attempt.settlement?.evidenceRefs ?? [],
          ),
        ])
        yield* checkpoint({
          point: "before_projection_publish",
          taskId: task.taskId,
        })
        yield* checkpoint({
          point: "after_projection_publish",
          taskId: task.taskId,
        })
        return decodeReplayResult({
          taskId: task.taskId,
          status: recoveredTask.status,
          ownership: owned.ownership,
          recoveredAttempts,
          partialSagas: recoveredAttempts.map(partialSagaFromRecovery),
          nestedAttemptIds: uniqueSortedStrings(
            recoveredTask.attempts.flatMap((attempt) =>
              attempt.execution.parentAttemptRef
                ? [attempt.execution.attemptRef.attemptId]
                : [],
            ),
          ),
          settlementEvidenceRefs,
          diagnostics,
        })
      })

    return TaskReplayService.of({
      recoverTask,
      recoverAll: (input) =>
        Effect.gen(function* () {
          const live = yield* database.db
            .selectDistinct({ taskId: executionAttempts.taskId })
            .from(executionAttempts)
            .where(isNull(executionAttempts.outcome))
            .all()
            .pipe(
              Effect.mapError((cause) =>
                taskShellError({
                  message: "The Tasks with a live Attempt could not be read.",
                  module: "task.replay",
                  cause,
                }),
              ),
            )
          const results: TaskReplayResult[] = []
          for (const { taskId } of live) {
            if (Option.isNone(yield* taskQueries.getTask(taskId))) continue
            results.push(
              yield* kernel.withTaskLease(
                taskId,
                recoverTask({ taskId, now: input?.now }),
              ),
            )
          }
          return results
        }),
    })
  })

export function makeTaskReplayServiceLayer(
  input: { readonly faultInjector?: TaskReplayFaultInjectorApi } = {},
) {
  return Layer.effect(TaskReplayService, makeTaskReplayService(input))
}

export const taskReplayServiceLayerBase = makeTaskReplayServiceLayer()

export const taskReplayServiceLayer = taskReplayServiceLayerBase
