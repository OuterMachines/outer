import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type Attempt,
  type AttemptStartInput,
} from "@outer/gate/contracts/invocation"
import {
  decodeAttemptExecutionEnvelope,
  ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION,
} from "@outer/gate/contracts/invocation-address"
import type { AttemptResourceGrant } from "@outer/gate/contracts/invocation-resource-grant"
import type { TaskView } from "@outer/gate/contracts/task"

import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { recordValue } from "#outer/task/invocation/scheduler-internal/coerce"
import { mergeEvidenceRefs } from "#outer/task/invocation/scheduler-internal/evidence-refs"

export * from "@outer/invocation-kernel/scheduler/internal/attempt-input"

export function makeAttemptId() {
  return `attempt:${crypto.randomUUID()}`
}

const attemptTransportKeys = new Set([
  "taskGoalRef",
  "dependencyResults",
  "dueAt",
  "programTaskInput",
  "llmExecution",
  "nativeProviderOperation",
  "turnId",
  "channelId",
  "chatJid",
  "restack",
  "infrastructureReentryReason",
  "executorClass",
  "harnessEgressRoute",
  "harnessEgressConnectionId",
  "processorTrustTier",
  "processorClaimContract",
  "runtimePackResolution",
  "seatDecisionBinding",
  "continuationSeatDecisionBinding",
  "continuation",
])

export function attemptBoundaryProjection(
  input: Readonly<Record<string, GatewayUnknownValue>>,
) {
  const rawInput = recordValue(input)
  const continuation = recordValue(rawInput.continuation)
  const continuationSeatDecisionBinding =
    continuation.continuationSeatDecisionBinding
  const transport = {
    ...Object.fromEntries(
      Object.entries(rawInput).filter(([key]) => attemptTransportKeys.has(key)),
    ),
    ...(continuationSeatDecisionBinding === undefined
      ? {}
      : { continuationSeatDecisionBinding }),
  }
  const boundaryInput = Object.fromEntries(
    Object.entries(rawInput).filter(
      ([key]) =>
        !attemptTransportKeys.has(key) && key !== "infrastructureReentryReason",
    ),
  )
  return { boundaryInput, transport }
}

type AttemptArtifactRef = Attempt["execution"]["artifactRefs"][number]

function mergeArtifactRefs(
  refs: ReadonlyArray<AttemptArtifactRef>,
  next: ReadonlyArray<AttemptArtifactRef>,
) {
  const seen = new Set(refs.map(canonicalJson))
  const output = [...refs]
  for (const ref of next) {
    const key = canonicalJson(ref)
    if (seen.has(key)) continue
    seen.add(key)
    output.push(ref)
  }
  return output
}

function persistedSameTaskParentAttempt(
  input: Pick<AttemptStartInput, "taskId" | "parentAttemptRef">,
  task: Pick<TaskView, "taskId" | "attempts">,
) {
  const parent = input.parentAttemptRef
  if (!parent || parent.taskRef.taskId !== task.taskId) return undefined
  return task.attempts.find(
    (candidate) =>
      candidate.execution.attemptRef.attemptId ===
        parent.attemptRef.attemptId &&
      candidate.execution.rootRef.taskId === parent.rootRef.taskId &&
      candidate.execution.taskRef.taskId === parent.taskRef.taskId,
  )
}

export function attemptExecutionOf(
  input: Pick<
    AttemptStartInput,
    | "taskId"
    | "parentAttemptRef"
    | "childTaskAdmissionRef"
    | "idempotencyKey"
    | "evidenceRefs"
    | "artifactRefs"
  >,
  task: Pick<TaskView, "taskId" | "rootRef" | "attempts">,
  attemptGrant: AttemptResourceGrant,
) {
  const attemptId = attemptGrant.attemptRef.attemptId
  const parentAttempt = persistedSameTaskParentAttempt(input, task)
  return decodeAttemptExecutionEnvelope({
    schemaVersion: ATTEMPT_EXECUTION_ENVELOPE_SCHEMA_VERSION,
    rootRef: task.rootRef,
    taskRef: { kind: "task", taskId: input.taskId },
    attemptRef: { kind: "attempt" as const, taskId: input.taskId, attemptId },
    parentAttemptRef: input.parentAttemptRef,
    childTaskAdmissionRef: input.childTaskAdmissionRef,
    idempotencyKey: input.idempotencyKey ?? `invocation:${attemptId}`,
    deadlineAt: attemptGrant.deadlineAt,
    cancellationRef: attemptGrant.cancellationRef,
    authorityRefs: attemptGrant.authorityRefs,
    attemptGrant,
    inputEvidenceRefs: mergeEvidenceRefs(
      parentAttempt?.execution.inputEvidenceRefs ?? [],
      input.evidenceRefs,
    ),
    artifactRefs: mergeArtifactRefs(
      parentAttempt?.execution.artifactRefs ?? [],
      input.artifactRefs ?? [],
    ),
  })
}
