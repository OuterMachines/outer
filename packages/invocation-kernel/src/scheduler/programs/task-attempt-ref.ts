import {
  recordFromAttemptInput,
  valueFromAttemptInput,
} from "@outer/invocation-kernel/scheduler/internal/coerce"
import type {
  Attempt,
  AttemptInputCommit,
  AttemptProviderRef,
} from "@outer/gate/contracts/invocation"
import { decodeAttemptInputPlace } from "@outer/gate/contracts/place"
import { decodeAttemptContinuity } from "@outer/gate/contracts/invocation-continuity"
import type { TaskContextPreview } from "@outer/gate/contracts/task-context"
import type {
  TaskAttemptExecutor,
  TaskAttemptExecutorKind,
  TaskAttemptRef,
  TaskRootContextPreview,
} from "@outer/gate/contracts/task"
import {
  TaskAttemptRestackSchema,
  TaskDependencyInputSchema,
} from "@outer/gate/contracts/task"
import { TaskGoalRefSchema } from "@outer/gate/contracts/root-goal"
import { TaskProgramSchema } from "@outer/gate/contracts/task-execution"
import { Data, Effect, Option, Schema } from "effect"

export function taskAttemptExecutorKindOf(
  provider: Pick<AttemptProviderRef, "kind">,
): TaskAttemptExecutorKind {
  return provider.kind === "tool" ? "program" : "agent"
}

const ProgramLanguageSchema = Schema.Struct({
  language: TaskProgramSchema.fields.language,
})

function projectedRestack(
  attempt: Attempt,
): Pick<TaskAttemptRef, "restack"> | Record<string, never> {
  const input = attempt.input
  const restack = recordFromAttemptInput(input, "restack")
  const decoded = Schema.decodeUnknownOption(TaskAttemptRestackSchema)(
    restack,
    { onExcessProperty: "ignore" },
  )
  return decoded._tag === "Some" ? { restack: decoded.value } : {}
}

const DEFAULT_THINKING = "default"
const STANDARD_SPEED = "standard"

function projectedExecutor(attempt: Attempt) {
  const kind = taskAttemptExecutorKindOf(attempt.provider)
  switch (kind) {
    case "program": {
      const program = Schema.decodeUnknownOption(ProgramLanguageSchema)(
        recordFromAttemptInput(attempt.input, "materializedToolProgram"),
        { onExcessProperty: "ignore" },
      )
      return Effect.succeed<TaskAttemptExecutor>(
        Option.isSome(program)
          ? { kind, language: program.value.language }
          : { kind },
      )
    }
    case "agent": {
      const selection =
        attempt.inputCommit?.processorExecution?.decision.selection
      if (selection === undefined)
        return Effect.fail(
          new TaskAttemptProjectionError({
            attemptId: attempt.attemptId,
            message:
              "An agent Attempt must commit its harness, model, thinking level and speed before it is recorded.",
            cause: attempt.provider,
          }),
        )
      return Effect.succeed<TaskAttemptExecutor>({
        kind,
        harness: selection.execution.processorId,
        model: selection.modelId,
        thinking:
          selection.execution.reasoning.kind === "set"
            ? selection.execution.reasoning.value
            : DEFAULT_THINKING,
        speed:
          selection.execution.speed.kind === "standard"
            ? STANDARD_SPEED
            : selection.execution.speed.serviceTierId,
      })
    }
  }
  return kind satisfies never
}

function projectedSkillHistory(
  manifest: AttemptInputCommit["effectiveSkillManifest"],
): NonNullable<TaskAttemptRef["historicalSkill"]> {
  return {
    spaceId: manifest.spaceId,
    registryRevision: manifest.currentRegistryRevision,
    runtimeInventoryRevision: manifest.runtimeInventoryRevision,
    selectionDigest: manifest.selectionDigest,
    manifestDigest: manifest.digest,
    entries: manifest.entries.map((entry) => ({
      skillId: entry.preparedSkill.skillId,
      preparedSkillIdentity: entry.preparedSkill.identity,
      ownerKind: entry.preparedSkill.owner.kind,
      ownerId: entry.preparedSkill.owner.ownerId,
      bundleId: entry.preparedSkill.bundle.bundleId,
      bundleVersion: entry.preparedSkill.bundle.version,
      bundleFingerprint: entry.source.bundleFingerprint,
      documentContentAddress: entry.preparedSkill.document.contentAddress,
      packageFingerprint: entry.preparedSkill.package.fingerprint,
      integrityFingerprint: entry.preparedSkill.integrityFingerprint,
      sourceKind: entry.source.kind,
      sourceId: entry.source.sourceId,
    })),
  }
}

function projectedExternalContextHistory(
  manifest: AttemptInputCommit["effectiveExternalContextManifest"],
): NonNullable<TaskAttemptRef["historicalExternalContext"]> {
  return {
    sourceRevision: manifest.sourceRevision,
    selectionDigest: manifest.selectionDigest,
    manifestDigest: manifest.digest,
    sourceClass: manifest.trustedExplanation.sourceClass,
    semanticEventClasses: [...manifest.trustedExplanation.semanticEventClasses],
    operationNames: [...manifest.trustedExplanation.operationNames],
    selectionReason: manifest.trustedExplanation.selectionReason,
    entries: manifest.entries.map((entry) => ({
      bindingId: entry.bindingId,
      bindingRevision: entry.bindingRevision,
      installationId: entry.source.installationId,
      pluginId: entry.source.pluginId,
      artifactFingerprint: entry.source.artifactFingerprint,
      providerId: entry.source.providerId,
      ingressId: entry.source.ingressId,
      contextClass: entry.contextClass,
      semanticEventClass: entry.semanticEventClass,
      declarationId: entry.declarationId,
      declarationIntegrityFingerprint: entry.declarationIntegrityFingerprint,
      sourceExplanation: entry.sourceExplanation,
      routingReceiptId: entry.routingReceiptId,
      contextSelectionReceiptId: entry.contextSelectionReceiptId,
      operationNames: entry.operations.map(({ operationId }) => operationId),
      expiresAt: entry.expiresAt,
      revocation: entry.revocation,
    })),
  }
}

function projectedExecutorClass(
  attempt: Attempt,
): Pick<TaskAttemptRef, "executorClass"> {
  const executorClass =
    attempt.input.executorClass ?? attempt.settlement?.executorClass
  return executorClass === "witnessed" ||
    executorClass === "boundary_verified" ||
    executorClass === "unconfined"
    ? { executorClass }
    : {}
}

function projectedContinuity(
  attempt: Attempt,
): Pick<TaskAttemptRef, "continuity"> | Record<string, never> {
  return attempt.continuity === undefined
    ? {}
    : {
        continuity: decodeAttemptContinuity(attempt.continuity),
      }
}

function projectedEnvironment(
  attempt: Attempt,
): Pick<TaskAttemptRef, "place"> | Record<string, never> {
  const place = Option.flatMapNullishOr(
    decodeAttemptInputPlace(attempt.input),
    (input) => input.place,
  )
  return Option.isSome(place) ? { place: place.value } : {}
}

export function taskRootContextPreviewFromTaskContext(
  preview: TaskContextPreview,
): TaskRootContextPreview {
  const checkpoint = preview.checkpointRef
    ? { taskContextEpoch: preview.checkpointRef.taskContextEpoch }
    : {}
  return {
    state: preview.state,
    precision: preview.precision,
    providerId: preview.resolvedModel?.providerId ?? null,
    modelId: preview.resolvedModel?.modelId ?? null,
    inputTokens: preview.inputTokens,
    contextWindowTokens: preview.contextWindowTokens,
    outputReserveTokens: preview.outputReserveTokens,
    usagePercent: preview.usagePercent,
    checkpointId: preview.checkpointRef?.checkpointId ?? null,
    ...checkpoint,
    failureReason: preview.failureReason,
    calculatedAt: preview.calculatedAt,
  }
}

export class TaskAttemptProjectionError extends Data.TaggedError(
  "TaskAttemptProjectionError",
)<{
  readonly attemptId: string
  readonly message: string
  readonly cause: unknown
}> {}

export function taskAttemptRefFromAttempt(
  attempt: Attempt,
  unplacedExecutor?: TaskAttemptExecutor,
) {
  return Effect.gen(function* () {
    const goalRef = yield* Schema.decodeUnknownEffect(TaskGoalRefSchema)(
      valueFromAttemptInput(attempt.input, "taskGoalRef"),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new TaskAttemptProjectionError({
            attemptId: attempt.attemptId,
            message: "An admitted Attempt must freeze its Task goal revision.",
            cause,
          }),
      ),
    )
    const declaredResults = valueFromAttemptInput(
      attempt.input,
      "dependencyResults",
    )
    const dependencyResults =
      declaredResults === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(
            Schema.Array(TaskDependencyInputSchema),
            { onExcessProperty: "ignore" },
          )(declaredResults).pipe(
            Effect.mapError(
              (cause) =>
                new TaskAttemptProjectionError({
                  attemptId: attempt.attemptId,
                  message:
                    "An Attempt's frozen dependency results are malformed.",
                  cause,
                }),
            ),
          )
    const inputCommit = attempt.inputCommit
      ? {
          inputCommitRef: {
            commitId: attempt.inputCommit.commitId,
            commitHash: attempt.inputCommit.commitHash,
          },
          ...(attempt.inputCommit.processorExecution?.callableRoster
            ? {
                callableRoster:
                  attempt.inputCommit.processorExecution.callableRoster,
              }
            : {}),
          historicalSkill: projectedSkillHistory(
            attempt.inputCommit.effectiveSkillManifest,
          ),
          historicalExternalContext: projectedExternalContextHistory(
            attempt.inputCommit.effectiveExternalContextManifest,
          ),
        }
      : {}
    const taskContextPreview = attempt.taskContextPreview
      ? {
          taskContextPreview: taskRootContextPreviewFromTaskContext(
            attempt.taskContextPreview,
          ),
        }
      : {}
    const result: TaskAttemptRef = {
      attemptId: attempt.attemptId,
      taskId: attempt.taskId,
      goalRef,
      ...(dependencyResults === undefined ? {} : { dependencyResults }),
      execution: attempt.execution,
      proposalId: attempt.proposalId,
      ...projectedRestack(attempt),
      executor: unplacedExecutor ?? (yield* projectedExecutor(attempt)),
      ...projectedEnvironment(attempt),
      display: attempt.display,
      metrics: attempt.metrics,
      status: attempt.status,
      sequence: attempt.sequence,
      ...projectedExecutorClass(attempt),
      ...projectedContinuity(attempt),
      settlement: attempt.settlement,
      staleDispositionDiagnostics: [...attempt.staleDispositionDiagnostics],
      ...inputCommit,
      ...taskContextPreview,
      evidenceRefs: [...attempt.evidenceRefs],
    }
    return result
  })
}
