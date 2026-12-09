import { canonicalAttemptOperationJson as canonicalAttemptAdmissionJson } from "@outer/invocation-kernel/attempt-operation-profile"
import type { FolderPreparationAuthority } from "@outer/gate/contracts/space-folders"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { ModelToolDefinition } from "@outer/gate/contracts/model"
import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import type { AttemptResourceGrant } from "@outer/gate/contracts/invocation-resource-grant"
import {
  type Attempt,
  AttemptOutputDeliverableSchema,
  AttemptSelfReportedOutcomeClaimSchema,
  type AttemptStartInput,
  type ResolvedAttemptStartInput,
} from "@outer/gate/contracts/invocation"
import {
  SettlementDiagnosticSchema,
  TaskEvidenceRefSchema,
  TaskAttemptMetricsSchema,
  TaskResultValueSchema,
  type TaskEvidenceRef,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  ExecutorClassSchema,
  SettlementFailureClassSchema,
} from "@outer/settlement"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "@outer/invocation-kernel/durable-identity"

export function scheduleSemanticInputDigest(input: AttemptStartInput) {
  return durableIdentityDigest("outer.invocation-schedule.semantic-input.v1", [
    canonicalAttemptAdmissionJson(input),
  ]).pipe(Effect.map((digest) => `sha256:${digest}`))
}

export type ScheduledAttempt = Pick<Attempt, "attemptId" | "taskId">

export type PrepareAttemptPromptInput = {
  readonly processorExecution?: ProcessorExecutionCommit | null
  readonly folderPreparationAuthority: FolderPreparationAuthority
  readonly taskPlaceBinding: TaskPlaceBinding
  readonly start: ResolvedAttemptStartInput
  readonly task: TaskView
  readonly attemptId: string
  readonly goalRevisionId: string
  readonly admittedAt: string
  readonly attemptGrant: AttemptResourceGrant
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  readonly effectiveSkillManifest: EffectiveSkillManifest
  readonly modelToolDefinitions: ReadonlyArray<ModelToolDefinition>
}

const AttemptProviderResultBaseFields = {
  executorClass: Schema.optional(ExecutorClassSchema),
  summary: Schema.String,
  body: Schema.optional(Schema.String),
  deliverables: Schema.optional(Schema.Array(AttemptOutputDeliverableSchema)),
  generatedTitle: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  diagnostics: Schema.optional(Schema.Array(SettlementDiagnosticSchema)),
  metrics: Schema.optional(TaskAttemptMetricsSchema),
  values: Schema.optional(Schema.Array(TaskResultValueSchema)),
  selfReportedOutcomeClaim: Schema.optional(
    AttemptSelfReportedOutcomeClaimSchema,
  ),
  failureClass: Schema.optional(SettlementFailureClassSchema),
} as const

export const AttemptProviderResultSchema = Schema.Union([
  Schema.Struct({
    ...AttemptProviderResultBaseFields,
    lifecycle: Schema.Literal("terminal"),
    terminalOutcome: Schema.Literals(["succeeded", "canceled"]),
    continuation: Schema.Null,
  }),
  Schema.Struct({
    ...AttemptProviderResultBaseFields,
    lifecycle: Schema.Literal("terminal"),
    terminalOutcome: Schema.Literal("failed"),
    continuation: Schema.Null,
  }),
  Schema.Struct({
    ...AttemptProviderResultBaseFields,
    lifecycle: Schema.Literal("waiting"),
    terminalOutcome: Schema.Null,
    continuation: Schema.NullOr(
      Schema.Struct({
        kind: Schema.Literal("await_event"),
        correlationRef: Schema.String,
      }),
    ),
  }),
  Schema.Struct({
    ...AttemptProviderResultBaseFields,
    lifecycle: Schema.Literal("blocked"),
    terminalOutcome: Schema.Null,
    continuation: Schema.Null,
  }),
])

export type AttemptProviderResult = Schema.Codec.Encoded<
  typeof AttemptProviderResultSchema
>

export const AdmittedAttemptProviderResultSchema =
  AttemptProviderResultSchema.pipe(
    Schema.brand("AdmittedAttemptProviderResult"),
  )

export type AdmittedAttemptProviderResult = Schema.Schema.Type<
  typeof AdmittedAttemptProviderResultSchema
>
