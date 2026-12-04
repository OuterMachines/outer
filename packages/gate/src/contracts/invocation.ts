import { AttemptApiGrantSchema } from "@outer/gate/contracts/attempt-api-grant"
import {
  ExecutionPurposeSchema,
  ExecutionPurposeSelectionSchema,
} from "@outer/gate/contracts/execution-purpose"
import { ExecutionKindSchema } from "@outer/gate/contracts/callable-admission"
import {
  ProcessorExecutionCommitSchema,
  CommittedExecutionSelectionSchema,
} from "@outer/gate/contracts/execution-selection"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { outerCallableRefFromAddress } from "@outer/gate/contracts/address-refs"
import { EffectiveExternalContextManifestSchema } from "@outer/gate/contracts/effective-external-context"
import { AttemptInstructionCommitExtensionFields } from "@outer/gate/contracts/instruction-artifacts"
import {
  decodeAttemptExecutionEnvelope,
  AttemptChildTaskAdmissionRefSchema,
  AttemptExecutionEnvelopeSchema,
  AttemptParentRefSchema,
  attemptProjectionIssue,
} from "@outer/gate/contracts/invocation-address"
import { EffectiveSkillManifestSchema } from "@outer/gate/contracts/prepared-skill"
import { AttemptResourceAuthoritySnapshotSchema } from "@outer/gate/contracts/space-folders"
import {
  assertSupportedSchemaVersion,
  decodeUnknownSyncWithVersionGuard,
} from "@outer/gate/contracts/schema-version"
import {
  AttemptInputCommitIdSchema,
  TaskContextCheckpointRefSchema,
  TaskContextEvidenceFrontierSchema,
  TaskContextPreviewSchema,
  TaskContextScopeSchema,
} from "@outer/gate/contracts/task-context"
import {
  EvidenceProposalIdSchema,
  AttemptSettlementSchema,
  TaskAddressRefSchema,
  type TaskEvidenceRef,
  TaskEvidenceRefSchema,
  TaskAttemptContinuitySchema,
  TaskAttemptDisplaySchema,
  TaskAttemptMetricsSchema,
  TaskAttemptStatusSchema,
  TaskOutputKindSchema,
  TaskStaleDispositionDiagnosticSchema,
} from "@outer/gate/contracts/task"
import { WorkspaceClaimSchema } from "@outer/gate/contracts/workspace"
import { ArtifactRefSchema } from "@outer/gate/contracts/record-refs"
import { Predicate, Result, Schema } from "effect"

export const ATTEMPT_SCHEMA_VERSION = "invocation.v3" as const
export const ATTEMPT_INPUT_COMMIT_SCHEMA_VERSION =
  "invocation-input-commit.v4" as const
export const PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION =
  "processor-invocation-output.v2" as const

const AttemptNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const AttemptRecordJsonSchema = Schema.Record(Schema.String, Schema.Unknown)
const AttemptIsoTimestampSchema = AttemptNonEmptyStringSchema
const AttemptCorrelationRefSchema = AttemptNonEmptyStringSchema
const AttemptPolicyRefSchema = AttemptNonEmptyStringSchema
const AttemptCancellationRefSchema = AttemptNonEmptyStringSchema
const AttemptAuthorityRefSchema = AttemptNonEmptyStringSchema
const AttemptEvidenceProposalIdWireSchema = Schema.toEncoded(
  EvidenceProposalIdSchema,
)
const AttemptSha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const AttemptOptionalCapabilityIdSchema = Schema.optional(
  AttemptNonEmptyStringSchema,
)
const AttemptOptionalProtocolIdSchema = Schema.optional(
  AttemptNonEmptyStringSchema,
)
const AttemptProviderIdSchema = AttemptNonEmptyStringSchema

export const AttemptProviderRefSchema = Schema.Struct({
  kind: Schema.Literals([
    "model",
    "tool",
    "realtime",
    "task_processor",
    "processor",
  ]),
  providerId: AttemptProviderIdSchema,
  protocolId: AttemptOptionalProtocolIdSchema,
  capabilityId: AttemptOptionalCapabilityIdSchema,
})
export type AttemptProviderRef = Schema.Schema.Type<
  typeof AttemptProviderRefSchema
>

/**
 * The host-authored, exact input authority for one Attempt. A Processor may
 * attest this commit but cannot construct or replace it.
 */
export const AttemptInputCommitSchema = Schema.Struct({
  apiGrant: Schema.optional(AttemptApiGrantSchema),
  processorExecution: Schema.NullOr(ProcessorExecutionCommitSchema),
  executionKind: ExecutionKindSchema,
  executionPurpose: ExecutionPurposeSchema,
  schemaVersion: Schema.Literal(ATTEMPT_INPUT_COMMIT_SCHEMA_VERSION),
  commitId: AttemptInputCommitIdSchema,
  commitHash: AttemptSha256ContentAddressSchema,
  taskContextHash: AttemptSha256ContentAddressSchema,
  contextPrefixHash: AttemptSha256ContentAddressSchema,
  effectiveSkillManifest: EffectiveSkillManifestSchema,
  effectiveExternalContextManifest: EffectiveExternalContextManifestSchema,
  ...AttemptInstructionCommitExtensionFields,
  scope: TaskContextScopeSchema,
  checkpointRef: Schema.NullOr(TaskContextCheckpointRefSchema),
  sourceFrontier: TaskContextEvidenceFrontierSchema,
  provider: AttemptProviderRefSchema,
  execution: AttemptExecutionEnvelopeSchema,
  continuity: Schema.optional(TaskAttemptContinuitySchema),
  orderedInputRefs: Schema.Array(TaskEvidenceRefSchema),
  input: AttemptRecordJsonSchema,
  materializerVersion: AttemptNonEmptyStringSchema,
  committedAt: AttemptIsoTimestampSchema,
}).check(
  Schema.makeFilter((commit) => {
    const grant = commit.apiGrant
    const execution = commit.execution
    return grant &&
      (grant.rootId !== execution.rootRef.taskId ||
        grant.taskId !== execution.taskRef.taskId ||
        grant.attemptId !== execution.attemptRef.attemptId ||
        grant.principal.contextIdentityId !==
          execution.attemptGrant.taskResourceRoot.owner.personId ||
        grant.issuedAt > commit.committedAt ||
        grant.expiresAt <= commit.committedAt)
      ? "The API grant must bind this exact committed Attempt."
      : undefined
  }),
  Schema.makeFilter((commit) =>
    Schema.is(ExecutionPurposeSelectionSchema)({
      executionKind: commit.executionKind,
      executionPurpose: commit.executionPurpose,
    })
      ? undefined
      : "Invocation input commit execution purpose must match its execution kind.",
  ),
  Schema.makeFilter((commit) => {
    const manifest = commit.effectiveExternalContextManifest
    const execution = commit.execution
    return commit.effectiveSkillManifest.spaceId !==
      execution.attemptGrant.taskResourceRoot.owner.spaceId ||
      manifest.scope.personId !==
        execution.attemptGrant.taskResourceRoot.owner.personId ||
      manifest.scope.spaceId !==
        execution.attemptGrant.taskResourceRoot.owner.spaceId ||
      manifest.scope.rootId !== execution.rootRef.taskId ||
      manifest.scope.taskId !== execution.taskRef.taskId
      ? "The Invocation input commit manifests must match the exact execution scope."
      : undefined
  }),
)
export type AttemptInputCommit = Schema.Schema.Type<
  typeof AttemptInputCommitSchema
>

export const AttemptKindSchema = AttemptProviderRefSchema.fields.kind
export type AttemptKind = Schema.Schema.Type<typeof AttemptKindSchema>

/**
 * Record whether an Invocation of this provider kind takes a workspace grant.
 *
 * Conversation and execution are different things, and the provider kind is
 * already where they part. `model` is the digestion face — the atomic answer a
 * turn is digested into, selected when the composition policy is not
 * `may_delegate_task` — and it plans nothing, delegates nothing and mutates no
 * tree. `task_processor` is the execution face, and it is the one that runs a
 * processor loop over a Space's workspace.
 *
 * Stated once, here, beside the kind it reads, because two places have to agree
 * on it and must not drift: the run path that issues the grant, and the
 * admission rule that decides who is claiming a tree. If they ever disagree the
 * rule becomes a lie — either refusing turns that touch nothing, or admitting
 * writers it has no record of.
 *
 */
export function attemptKindTakesWorkspaceGrant(kind: AttemptKind): boolean {
  return kind !== "model"
}

export const AttemptSelfReportedOutcomeClaimSchema = Schema.Struct({
  source: Schema.Literal("invocation-runtime"),
  outcomeKind: Schema.Literals(["succeeded", "failed", "canceled"]),
  summary: AttemptNonEmptyStringSchema,
  reportedAt: AttemptIsoTimestampSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  verificationAuthority: Schema.Literal("host"),
})
export type AttemptSelfReportedOutcomeClaim = Schema.Schema.Type<
  typeof AttemptSelfReportedOutcomeClaimSchema
>

export const AttemptProviderContinuationRequestSchema = Schema.Struct({
  kind: Schema.Literal("await_event"),
  correlationRef: AttemptCorrelationRefSchema,
})
export type AttemptProviderContinuationRequest = Schema.Schema.Type<
  typeof AttemptProviderContinuationRequestSchema
>

const AttemptProviderSettlementClaimFieldsSchema = Schema.Struct({
  lifecycle: Schema.Literals(["waiting", "blocked", "terminal"]),
  terminalOutcome: Schema.NullOr(
    Schema.Literals(["succeeded", "failed", "canceled"]),
  ),
  continuation: Schema.NullOr(AttemptProviderContinuationRequestSchema),
  disposition: Schema.optional(Schema.Never),
})

/** Provider claim mapped by the host into a sequenced Invocation settlement. */
export const AttemptProviderSettlementClaimSchema =
  AttemptProviderSettlementClaimFieldsSchema.check(
    Schema.makeFilter((claim) => {
      if (claim.lifecycle === "terminal") {
        if (!claim.terminalOutcome) {
          return {
            path: ["terminalOutcome"],
            issue: "Terminal provider claims require a terminal outcome.",
          }
        }
        if (claim.continuation) {
          return {
            path: ["continuation"],
            issue: "Terminal provider claims carry no continuation.",
          }
        }
        return undefined
      }
      if (claim.terminalOutcome) {
        return {
          path: ["terminalOutcome"],
          issue: "Waiting and blocked provider claims are not terminal.",
        }
      }
      if (claim.lifecycle === "waiting") return undefined
      return claim.continuation === null
        ? undefined
        : {
            path: ["continuation"],
            issue: "Blocked provider claims carry no continuation.",
          }
    }),
  )
export type AttemptProviderSettlementClaim = Schema.Schema.Type<
  typeof AttemptProviderSettlementClaimSchema
>
const AttemptIdSchema = AttemptNonEmptyStringSchema
const AttemptTaskIdSchema = AttemptNonEmptyStringSchema

const AttemptFieldsSchema = Schema.Struct({
  executionKind: ExecutionKindSchema,
  executionPurpose: ExecutionPurposeSchema,
  schemaVersion: Schema.Literal(ATTEMPT_SCHEMA_VERSION),
  attemptId: AttemptIdSchema,
  taskId: AttemptTaskIdSchema,
  execution: AttemptExecutionEnvelopeSchema,
  provider: AttemptProviderRefSchema,
  proposalId: Schema.optional(AttemptEvidenceProposalIdWireSchema),
  display: TaskAttemptDisplaySchema,
  metrics: TaskAttemptMetricsSchema,
  status: TaskAttemptStatusSchema,
  sequence: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  settlement: Schema.NullOr(AttemptSettlementSchema),
  terminalOutcome: Schema.optional(Schema.Never),
  disposition: Schema.optional(Schema.Never),
  staleDispositionDiagnostics: Schema.Array(
    TaskStaleDispositionDiagnosticSchema,
  ),
  continuity: Schema.optional(TaskAttemptContinuitySchema),
  inputCommit: Schema.optional(AttemptInputCommitSchema),
  taskContextPreview: Schema.optional(TaskContextPreviewSchema),
  input: AttemptRecordJsonSchema,
  startedAt: Schema.optional(AttemptIsoTimestampSchema),
  completedAt: Schema.optional(Schema.NullOr(AttemptIsoTimestampSchema)),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  metadata: Schema.optional(AttemptRecordJsonSchema),
})
export const AttemptSchema = AttemptFieldsSchema.check(
  Schema.makeFilter(attemptProjectionIssue),
  Schema.makeFilter((attempt) =>
    Schema.is(ExecutionPurposeSelectionSchema)({
      executionKind: attempt.executionKind,
      executionPurpose: attempt.executionPurpose,
    })
      ? undefined
      : "Attempt execution purpose must match its execution kind.",
  ),
  Schema.makeFilter((attempt) =>
    attempt.inputCommit !== undefined &&
    (attempt.inputCommit.executionKind !== attempt.executionKind ||
      attempt.inputCommit.executionPurpose !== attempt.executionPurpose)
      ? "Attempt execution purpose must match its immutable input commitment."
      : undefined,
  ),
)
export type Attempt = Schema.Schema.Type<typeof AttemptSchema>

export const AttemptInputSchema = AttemptRecordJsonSchema
export type AttemptInput = Schema.Schema.Type<typeof AttemptInputSchema>

const AttemptProtocolIdSchema = Schema.Literal("outer.processor")

const ProcessorProviderRefSchema = Schema.Struct({
  kind: Schema.Literal("processor"),
  providerId: AttemptProviderIdSchema,
  protocolId: AttemptProtocolIdSchema,
  capabilityId: AttemptOptionalCapabilityIdSchema,
})
const AttemptVariant2ProtocolIdSchema = Schema.Literal("outer.task-processor")

const TaskProcessorProviderRefSchema = Schema.Struct({
  kind: Schema.Literal("task_processor"),
  providerId: AttemptProviderIdSchema,
  protocolId: AttemptVariant2ProtocolIdSchema,
  capabilityId: AttemptOptionalCapabilityIdSchema,
})

const TaskAttemptRootRefSchema = Schema.Struct({
  kind: Schema.Literal("attempt"),
  taskId: AttemptTaskIdSchema,
  attemptId: AttemptIdSchema,
})

const AttemptTaskRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: AttemptTaskIdSchema,
})

export const ProcessorAttemptInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_SCHEMA_VERSION),
  workspaceIsolation: Schema.optional(WorkspaceClaimSchema),
  folderAuthoritySnapshot: Schema.optional(
    AttemptResourceAuthoritySnapshotSchema,
  ),
  provider: ProcessorProviderRefSchema,
  taskRef: AttemptTaskRefSchema,
  attemptRef: Schema.optional(TaskAttemptRootRefSchema),
  authorityRefs: Schema.Array(AttemptAuthorityRefSchema),
  inputEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  prompt: Schema.optional(Schema.String),
  payload: Schema.optional(AttemptRecordJsonSchema),
  materializedContext: Schema.optional(AttemptRecordJsonSchema),
  metadata: Schema.optional(AttemptRecordJsonSchema),
})
export type ProcessorAttemptInput = Schema.Schema.Type<
  typeof ProcessorAttemptInputSchema
>

export const TaskProcessorAttemptInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_SCHEMA_VERSION),
  workspaceIsolation: Schema.optional(WorkspaceClaimSchema),
  folderAuthoritySnapshot: Schema.optional(
    AttemptResourceAuthoritySnapshotSchema,
  ),
  provider: TaskProcessorProviderRefSchema,
  taskRef: AttemptTaskRefSchema,
  attemptRef: Schema.optional(TaskAttemptRootRefSchema),
  authorityRefs: Schema.Array(AttemptAuthorityRefSchema),
  inputEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  prompt: Schema.optional(Schema.String),
  payload: Schema.optional(AttemptRecordJsonSchema),
  materializedContext: Schema.optional(AttemptRecordJsonSchema),
  metadata: Schema.optional(AttemptRecordJsonSchema),
})
export type TaskProcessorAttemptInput = Schema.Schema.Type<
  typeof TaskProcessorAttemptInputSchema
>

export const ATTEMPT_OUTPUT_DELIVERABLE_MAX_COUNT = 8
export const ATTEMPT_OUTPUT_DELIVERABLE_MAX_CONTENT_LENGTH = 1_000_000
const ATTEMPT_OUTPUT_DELIVERABLE_MAX_FILE_NAME_LENGTH = 200

/**
 * A file an Invocation declares as the answer, not as trace. The
 * declaration is text, because the envelope is a JSON tool call and a byte
 * channel from a sandboxed Invocation does not exist yet; the host is what
 * turns it into Artifact bytes, a byte length, an object ref and a content
 * address, so a provider can never hand back an unaddressed file. `fileName`
 * is a leaf name: a path separator or a parent segment would let a declaration
 * name a location instead of a file.
 */
export const AttemptOutputDeliverableSchema = Schema.Struct({
  fileName: AttemptNonEmptyStringSchema.check(
    Schema.isMaxLength(ATTEMPT_OUTPUT_DELIVERABLE_MAX_FILE_NAME_LENGTH),
    Schema.makeFilter((fileName) =>
      fileName.includes("/") ||
      fileName.includes("\\") ||
      fileName === "." ||
      fileName === ".."
        ? "An Invocation output deliverable file name must be a leaf name."
        : undefined,
    ),
  ),
  mediaType: AttemptNonEmptyStringSchema,
  /**
   * The file's role inside the accepted result. This is declared by the
   * Invocation rather than inferred from media type, file order, or colour in a
   * reader. Older envelopes may omit it; the host records those as supporting
   * artifacts, never as the answer.
   */
  kind: Schema.optional(TaskOutputKindSchema),
  // Not trimmed: the content is the file. Trimming it would make the stored
  // bytes, the byte length and the content address disagree with what the
  // producer declared. Blank content is still refused.
  content: Schema.String.check(
    Schema.isMaxLength(ATTEMPT_OUTPUT_DELIVERABLE_MAX_CONTENT_LENGTH),
    Schema.makeFilter((content) =>
      content.trim().length === 0
        ? "An Invocation output deliverable must carry content."
        : undefined,
    ),
  ),
})
export type AttemptOutputDeliverable = Schema.Schema.Type<
  typeof AttemptOutputDeliverableSchema
>

export const AttemptOutputDeliverablesSchema = Schema.Array(
  AttemptOutputDeliverableSchema,
).check(
  Schema.isMaxLength(ATTEMPT_OUTPUT_DELIVERABLE_MAX_COUNT),
  Schema.makeFilter((deliverables) =>
    new Set(deliverables.map((deliverable) => deliverable.fileName)).size ===
    deliverables.length
      ? undefined
      : "Invocation output deliverables must name distinct files.",
  ),
)

/**
 * Processor invocation output settles the delegated Processor face back
 * into Task evidence and optional child-Task refs. It deliberately has no
 * session/run identifiers; scheduler-owned invocation attempts remain the only
 * execution identity.
 */
export const ProcessorAttemptOutputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION),
  summary: AttemptNonEmptyStringSchema,
  body: Schema.optional(AttemptNonEmptyStringSchema),
  settlement: AttemptProviderSettlementClaimSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  deliverables: Schema.optional(AttemptOutputDeliverablesSchema),
  childTaskRefs: Schema.optional(Schema.Array(TaskAddressRefSchema)),
  metadata: Schema.optional(AttemptRecordJsonSchema),
})
export type ProcessorAttemptOutput = Schema.Schema.Type<
  typeof ProcessorAttemptOutputSchema
>

export const TaskProcessorAttemptOutputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION),
  summary: AttemptNonEmptyStringSchema,
  body: Schema.optional(AttemptNonEmptyStringSchema),
  settlement: AttemptProviderSettlementClaimSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  deliverables: Schema.optional(AttemptOutputDeliverablesSchema),
  childTaskRefs: Schema.optional(Schema.Array(TaskAddressRefSchema)),
  metadata: Schema.optional(AttemptRecordJsonSchema),
})
export type TaskProcessorAttemptOutput = Schema.Schema.Type<
  typeof TaskProcessorAttemptOutputSchema
>

export const AttemptOutputSchema = Schema.Struct({
  body: AttemptNonEmptyStringSchema,
  summary: AttemptNonEmptyStringSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  deliverables: Schema.optional(AttemptOutputDeliverablesSchema),
  metadata: Schema.optional(AttemptRecordJsonSchema),
})
export type AttemptOutput = Schema.Schema.Type<typeof AttemptOutputSchema>

export const AttemptReceiptRefSchema = TaskEvidenceRefSchema
export type AttemptReceiptRef = Schema.Schema.Type<
  typeof AttemptReceiptRefSchema
>

/* -------------------------------------------------------------------------- */
/* The callables withheld from an invocation                        */
/* -------------------------------------------------------------------------- */

/**
 * Exclusion happens at the visibility filter, which used to
 * return the survivors and drop the excluded ones on the floor. This block is
 * the record of that drop: what a caller was NOT offered, observed at the filter
 * rather than reconstructed by differencing two lists.
 *
 * A withheld entry carries a NAME, an ADDRESS, a REASON CLASS and a POLICY REF
 * and nothing else. No arguments, no input schema, no target detail: the record
 * exists so a reader can see that a callable was withheld, and must not become a
 * side channel describing the shape of a tool the caller could not reach.
 */
export const ATTEMPT_WITHHELD_CALLABLES_SCHEMA_VERSION =
  "invocation.withheld_callables.v1" as const

/**
 * The bound on a single block. A Space publishing thousands of callables under a
 * deny-all policy would otherwise write thousands of entries onto every
 * invocation record; past this count the block states an omitted count instead.
 */
export const ATTEMPT_WITHHELD_CALLABLES_LIMIT = 64

/**
 * The reason classes the contract declares. Anything else — including a class a
 * policy invents — records as `unspecified` rather than dropping the entry: an
 * exclusion nobody can name is still an exclusion, and losing it would make the
 * callable indistinguishable from one that does not exist.
 */
export const ATTEMPT_WITHHELD_CALLABLE_REASONS = [
  "visibility_policy",
  "authority",
  "unspecified",
] as const

export const AttemptWithheldCallableReasonSchema = Schema.Literals([
  ...ATTEMPT_WITHHELD_CALLABLE_REASONS,
])
export type AttemptWithheldCallableReason = Schema.Schema.Type<
  typeof AttemptWithheldCallableReasonSchema
>

/** Fail closed: an undeclared reason class narrows to `unspecified`. */
export function attemptWithheldCallableReason(
  value: GatewayUnknownValue,
): AttemptWithheldCallableReason {
  return Schema.is(AttemptWithheldCallableReasonSchema)(value)
    ? value
    : "unspecified"
}

/**
 * The withheld callable's own `outer://…/callables/…` address in the §17
 * vocabulary, parsed here rather than copied on trust, so an exclusion record
 * can never name a callable the address space does not describe.
 */
const AttemptWithheldCallableAddressSchema = AttemptNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    Result.match(outerCallableRefFromAddress(value), {
      onFailure: (error) => error.message,
      onSuccess: () => undefined,
    }),
  ),
)

export const AttemptWithheldCallableSchema = Schema.Struct({
  name: AttemptNonEmptyStringSchema,
  address: AttemptWithheldCallableAddressSchema,
  reason: AttemptWithheldCallableReasonSchema,
  policyRef: AttemptPolicyRefSchema,
})
export type AttemptWithheldCallable = Schema.Schema.Type<
  typeof AttemptWithheldCallableSchema
>

export const AttemptWithheldCallablesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_WITHHELD_CALLABLES_SCHEMA_VERSION),
  entries: Schema.Array(AttemptWithheldCallableSchema),
  /** How many exclusions the bound dropped. Zero is a claim, not a default. */
  omittedCount: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
})
export type AttemptWithheldCallables = Schema.Schema.Type<
  typeof AttemptWithheldCallablesSchema
>

/**
 * Builds the block from observed exclusions, bounded, deduplicated by address so
 * a callable two policies both exclude appears once, and carrying exactly the
 * four permitted fields — anything else a caller hands in is dropped here rather
 * than trusted to be stripped downstream.
 *
 * An empty `entries` with `omittedCount: 0` is a RECORD that nothing was
 * withheld. It is not the same as no block at all, which is what an invocation
 * scheduled before this row carries, and the surfaces read the difference.
 */
export function attemptWithheldCallablesBlock(input: {
  readonly entries: ReadonlyArray<{
    readonly name: string
    readonly address: string
    readonly reason?: GatewayUnknownValue
    readonly policyRef: string
  }>
  readonly limit?: number
  readonly alreadyOmitted?: number
}): AttemptWithheldCallables {
  const limit = Math.max(0, input.limit ?? ATTEMPT_WITHHELD_CALLABLES_LIMIT)
  const kept: AttemptWithheldCallable[] = []
  const seen = new Set<string>()
  let omitted = Math.max(0, Math.trunc(input.alreadyOmitted ?? 0))
  for (const entry of input.entries) {
    if (seen.has(entry.address)) continue
    seen.add(entry.address)
    if (kept.length >= limit) {
      omitted++
      continue
    }
    kept.push({
      name: entry.name,
      address: entry.address,
      reason: attemptWithheldCallableReason(entry.reason),
      policyRef: entry.policyRef,
    })
  }
  return {
    schemaVersion: ATTEMPT_WITHHELD_CALLABLES_SCHEMA_VERSION,
    entries: kept,
    omittedCount: omitted,
  }
}

const AttemptStartFields = {
  executionSelection: Schema.optional(CommittedExecutionSelectionSchema),
  schemaVersion: Schema.Literal(ATTEMPT_SCHEMA_VERSION),
  executionKind: ExecutionKindSchema,
  executionPurpose: ExecutionPurposeSchema,
  taskId: AttemptTaskIdSchema,
  proposalId: Schema.optional(AttemptEvidenceProposalIdWireSchema),
  display: Schema.optional(TaskAttemptDisplaySchema),
  parentAttemptRef: Schema.optional(AttemptParentRefSchema),
  childTaskAdmissionRef: Schema.optional(AttemptChildTaskAdmissionRefSchema),
  idempotencyKey: Schema.optional(AttemptNonEmptyStringSchema),
  deadlineAt: Schema.optional(Schema.NullOr(AttemptNonEmptyStringSchema)),
  cancellationRef: Schema.optional(AttemptCancellationRefSchema),
  authorityRefs: Schema.optional(Schema.Array(AttemptAuthorityRefSchema)),
  capabilityCeiling: Schema.optional(Schema.Array(AttemptAuthorityRefSchema)),
  withheldCallables: Schema.optional(AttemptWithheldCallablesSchema),
  artifactRefs: Schema.optional(Schema.Array(ArtifactRefSchema)),
  input: AttemptRecordJsonSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
}

export const ResolvedAttemptStartInputSchema = Schema.Struct({
  ...AttemptStartFields,
  provider: AttemptProviderRefSchema,
}).check(
  Schema.makeFilter((start) =>
    Schema.is(ExecutionPurposeSelectionSchema)({
      executionKind: start.executionKind,
      executionPurpose: start.executionPurpose,
    })
      ? undefined
      : "Invocation execution purpose must match its execution kind.",
  ),
)
export type ResolvedAttemptStartInput = Schema.Schema.Type<
  typeof ResolvedAttemptStartInputSchema
>

export const ExecutionSelectionStartInputSchema = Schema.Struct({
  ...AttemptStartFields,
  target: Schema.Struct({ kind: Schema.Literal("execution_selection") }),
}).check(
  Schema.makeFilter((start) =>
    Schema.is(ExecutionPurposeSelectionSchema)({
      executionKind: start.executionKind,
      executionPurpose: start.executionPurpose,
    })
      ? undefined
      : "Invocation execution purpose must match its execution kind.",
  ),
)
export type ExecutionSelectionStartInput = Schema.Schema.Type<
  typeof ExecutionSelectionStartInputSchema
>

export const AttemptStartInputSchema = Schema.Union([
  ResolvedAttemptStartInputSchema,
  ExecutionSelectionStartInputSchema,
])
export type AttemptStartInput = Schema.Schema.Type<
  typeof AttemptStartInputSchema
>

export type AttemptTerminalEvidence = TaskEvidenceRef

function decodeVersionedAttemptSchema<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(schemaName: string, schema: S) {
  return decodeUnknownSyncWithVersionGuard({
    schema,
    schemaName,
    supportedVersion: ATTEMPT_SCHEMA_VERSION,
  })
}

const decodeAttemptSchema = Schema.decodeUnknownSync(AttemptSchema)
export const decodeAttempt = (value: GatewayUnknownValue) => {
  assertSupportedSchemaVersion({
    schemaName: "Attempt",
    supportedVersion: ATTEMPT_SCHEMA_VERSION,
    value,
  })
  const execution = Predicate.isObject(value) ? value.execution : undefined
  decodeAttemptExecutionEnvelope(execution)
  return decodeAttemptSchema(value, { onExcessProperty: "error" })
}
export const decodeAttemptStartInput = decodeVersionedAttemptSchema(
  "AttemptStartInput",
  AttemptStartInputSchema,
)
export const decodeAttemptInputCommit = Schema.decodeUnknownSync(
  AttemptInputCommitSchema,
  { onExcessProperty: "error" },
)
export const decodeAttemptOutput = Schema.decodeUnknownSync(AttemptOutputSchema)
export const decodeAttemptSelfReportedOutcomeClaim = Schema.decodeUnknownSync(
  AttemptSelfReportedOutcomeClaimSchema,
)
export const decodeProcessorAttemptInput = decodeVersionedAttemptSchema(
  "ProcessorAttemptInput",
  ProcessorAttemptInputSchema,
)
export const decodeProcessorAttemptOutput = Schema.decodeUnknownSync(
  ProcessorAttemptOutputSchema,
  { onExcessProperty: "error" },
)
export const decodeTaskProcessorAttemptInput = decodeVersionedAttemptSchema(
  "TaskProcessorAttemptInput",
  TaskProcessorAttemptInputSchema,
)
export const decodeTaskProcessorAttemptOutput = Schema.decodeUnknownSync(
  TaskProcessorAttemptOutputSchema,
  { onExcessProperty: "error" },
)
