import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { EvidenceRecord } from "@outer/gate/contracts/evidence"
import {
  type TaskAddressRef,
  type TaskEvidenceRef,
  type TaskLineageRef,
  type TaskRecord,
  type TaskView,
  taskLabel,
} from "@outer/gate/contracts/task"
import { Effect, Context as EffectContext, Layer, Option } from "effect"
import { taskEvidenceRefFromRecord } from "#outer/evidence/refs"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import { canReadEvidenceRecord } from "#outer/task/composition/export-service"
import type { TaskShellError } from "#outer/task/errors"

export type ReferencedTaskInstructionPart = {
  readonly kind: "referenced_task"
  readonly taskId: string
  readonly budgetChars: number
  readonly source: string
  readonly title: string
  readonly content: string
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
}

export type TaskReferenceResolverServiceApi = {
  readonly resolveInstructionParts: (input: {
    readonly taskId: string
    readonly budgetChars?: number
  }) => Effect.Effect<
    ReadonlyArray<ReferencedTaskInstructionPart>,
    TaskShellError
  >
}

export class TaskReferenceResolverService extends EffectContext.Service<
  TaskReferenceResolverService,
  TaskReferenceResolverServiceApi
>()("@outer/distro/TaskReferenceResolverService") {}

function nowIso() {
  return new Date().toISOString()
}

function refTaskId(ref: TaskAddressRef) {
  return ref.taskId
}

function refKey(ref: TaskAddressRef) {
  switch (ref.kind) {
    case "task":
      return `task:${ref.taskId}`
    case "task_turn":
      return `task_turn:${ref.taskId}:${ref.turnId}`
    case "task_output":
      return `task_output:${ref.taskId}:${ref.outputId}`
    case "attempt":
      return `invocation:${ref.taskId}:${ref.attemptId}`
    case "evidence":
      return `evidence:${ref.taskId}:${ref.evidenceId}`
    case "artifact":
      return `artifact:${ref.taskId}:${ref.contentAddress}`
    case "receipt":
      return `receipt:${ref.taskId}:${ref.receiptId}`
  }
  return ref satisfies never
}

function uniqueAddressRefs<Ref extends TaskAddressRef>(
  refs: ReadonlyArray<Ref>,
): ReadonlyArray<Ref> {
  const seen = new Set<string>()
  const output: Ref[] = []
  for (const ref of refs) {
    const key = refKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    output.push(ref)
  }
  return output
}

function evidenceRefFromRecord(record: EvidenceRecord): TaskEvidenceRef {
  return taskEvidenceRefFromRecord(record)
}

function evidenceMatchesAddressRef(
  record: EvidenceRecord,
  ref: TaskAddressRef,
): boolean {
  switch (ref.kind) {
    case "task":
    case "task_turn":
    case "task_output":
    case "attempt":
      return true
    case "evidence":
      return record.evidenceId === ref.evidenceId
    case "receipt":
      return record.evidenceId === ref.receiptId
    case "artifact":
      return (
        record.kind === "artifact" &&
        record.objectRef?.contentAddress === ref.contentAddress
      )
  }
  return ref satisfies never
}

function activeGrantScopes(task: TaskView) {
  const now = Date.now()
  return new Set(
    task.authority.grants.flatMap((grant) => {
      if (grant.expiresAt === undefined || grant.expiresAt === null) {
        return [grant.scope]
      }
      const expiresAt = Date.parse(grant.expiresAt)
      return Number.isNaN(expiresAt) || expiresAt <= now ? [] : [grant.scope]
    }),
  )
}

function sameIdentityScope(input: {
  readonly requestingTask: TaskView
  readonly referencedTask: TaskView
}) {
  if (
    input.requestingTask.identity.personId !==
    input.referencedTask.identity.personId
  ) {
    return false
  }
  if (
    input.requestingTask.identity.spaceId !==
    input.referencedTask.identity.spaceId
  ) {
    return false
  }
  return true
}

function canReadTaskSummary(input: {
  readonly requestingTask: TaskView
  readonly referencedTask: TaskView
}) {
  if (input.requestingTask.taskId === input.referencedTask.taskId) return true
  if (sameIdentityScope(input)) return true
  const scopes = activeGrantScopes(input.requestingTask)
  return (
    scopes.has("cross_task_reference") ||
    scopes.has(`task:${input.referencedTask.taskId}`) ||
    scopes.has(`space:${input.referencedTask.identity.spaceId}`) ||
    scopes.has("operator") ||
    scopes.has(`operator:${input.referencedTask.identity.personId}`)
  )
}

function refsFromSubmissionEvidence(task: TaskView) {
  return uniqueAddressRefs(
    task.content.turns
      .flatMap((turn) => turn.submission.parts)
      .flatMap((part) => part.ref ?? []),
  )
}

function mergeInstructionContent(
  content: ReadonlyArray<string>,
  budgetChars: number,
) {
  const joined = content.join("\n\n")
  return joined.length <= budgetChars
    ? joined
    : `${joined.slice(0, Math.max(0, budgetChars - 80)).trim()}\n\n[Referenced Task context truncated.]`
}

export function formatReferencedTaskPart(input: {
  readonly task: TaskView
  readonly evidence: ReadonlyArray<EvidenceRecord>
  readonly budgetChars: number
}): ReferencedTaskInstructionPart {
  const evidenceRefs = input.evidence.map(evidenceRefFromRecord)
  const settlement = input.task.settlement
    ? `Settlement: ${input.task.settlement.lifecycle} - ${
        input.task.settlement.terminalOutcome?.summary ??
        input.task.settlement.continuation?.reason ??
        "no terminal outcome"
      }`
    : "Settlement: none"
  const evidenceLines = input.evidence
    .slice(0, 12)
    .map((record) => `- ${record.kind}: ${record.summary}`)
  return {
    kind: "referenced_task",
    taskId: input.task.taskId,
    budgetChars: input.budgetChars,
    source: `task:${input.task.taskId}`,
    title: `Referenced Task: ${taskLabel(input.task)}`,
    evidenceRefs,
    content: mergeInstructionContent(
      [
        `Status: ${input.task.status}`,
        settlement,
        `Goal: ${input.task.goalContent.statement}`,
        evidenceLines.length ? `Evidence:\n${evidenceLines.join("\n")}` : "",
      ].filter(Boolean),
      input.budgetChars,
    ),
  }
}

const taskReferenceResolverServiceLayerBase = Layer.effect(
  TaskReferenceResolverService,
  Effect.gen(function* () {
    const taskCommands = yield* TaskCommandService
    const taskQueries = yield* TaskQueryService
    const evidenceRepository = taskEvidenceOf(yield* SqliteGatewayDatabase)

    const getTask = (taskId: string) =>
      Effect.gen(function* () {
        const maybeTask = yield* taskQueries.getTask(taskId)
        return Option.isSome(maybeTask) ? maybeTask.value : null
      })

    const referenceDiagnostic = (input: {
      readonly taskId: string
      readonly summary: string
      readonly metadata?: NonNullable<TaskRecord["metadata"]>
    }) =>
      Effect.logWarning(input.summary, {
        module: "task.reference-resolution",
        taskId: input.taskId,
        ...input.metadata,
      })

    const allowedEvidenceForRef = (input: {
      readonly requestingTask: TaskView
      readonly referencedTask: TaskView
      readonly ref: TaskAddressRef
    }) =>
      Effect.gen(function* () {
        const records = yield* evidenceRepository.listEvidenceForTask(
          input.referencedTask.taskId,
        )
        const candidates = records.filter((record) =>
          evidenceMatchesAddressRef(record, input.ref),
        )
        const allowed = candidates.filter((record) =>
          canReadEvidenceRecord({
            requestingTask: input.requestingTask,
            referencedTask: input.referencedTask,
            evidenceRecord: record,
          }),
        )
        return allowed
      })

    const ensureExternalReferenceLineage = (input: {
      readonly requestingTask: TaskView
      readonly referencedTask: TaskView
      readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
    }) =>
      Effect.gen(function* () {
        if (input.requestingTask.taskId === input.referencedTask.taskId) {
          return
        }
        const lineage = input.requestingTask.lineage ?? []
        const exists = lineage.some(
          (item) =>
            item.relation === "external_reference" &&
            item.taskRef.kind === "task" &&
            item.taskRef.taskId === input.referencedTask.taskId,
        )
        if (exists) return
        const edge: TaskLineageRef = {
          relation: "external_reference",
          rootRef: input.referencedTask.rootRef,
          taskRef: { kind: "task", taskId: input.referencedTask.taskId },
          evidenceRefs: [...input.evidenceRefs],
          createdAt: nowIso(),
        }
        yield* taskCommands.appendLineage({
          taskId: input.requestingTask.taskId,
          lineage: edge,
        })
      })

    const resolveInstructionParts: TaskReferenceResolverServiceApi["resolveInstructionParts"] =
      (input) =>
        Effect.gen(function* () {
          const requestingTask = yield* getTask(input.taskId)
          if (!requestingTask) return []
          const refs = uniqueAddressRefs([
            ...refsFromSubmissionEvidence(requestingTask),
          ])
          const parts: ReferencedTaskInstructionPart[] = []
          const partBudget = Math.max(1_000, input.budgetChars ?? 8_000)
          for (const ref of refs) {
            const referencedTask = yield* getTask(refTaskId(ref))
            if (!referencedTask) {
              yield* referenceDiagnostic({
                taskId: requestingTask.taskId,
                summary: `Referenced Task "${refTaskId(ref)}" was not found.`,
                metadata: { ref },
              })
              continue
            }
            if (
              !canReadTaskSummary({
                requestingTask,
                referencedTask,
              })
            ) {
              yield* referenceDiagnostic({
                taskId: requestingTask.taskId,
                summary: `Referenced Task "${referencedTask.taskId}" is not visible to this Task.`,
                metadata: { ref },
              })
              continue
            }
            const allowedEvidence = yield* allowedEvidenceForRef({
              requestingTask,
              referencedTask,
              ref,
            })
            yield* ensureExternalReferenceLineage({
              requestingTask,
              referencedTask,
              evidenceRefs: allowedEvidence.map(evidenceRefFromRecord),
            })
            parts.push(
              formatReferencedTaskPart({
                task: referencedTask,
                evidence: allowedEvidence,
                budgetChars: Math.floor(partBudget / Math.max(1, refs.length)),
              }),
            )
          }
          return parts
        })

    return TaskReferenceResolverService.of({
      resolveInstructionParts,
    })
  }),
)

export const taskReferenceResolverServiceLayer =
  taskReferenceResolverServiceLayerBase
