import {
  TaskBudgetsSchema,
  TaskBudgetUseSchema,
} from "@outer/gate/contracts/task-execution"
import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"
import { ComputerReadinessStateSchema } from "@outer/gate/contracts/computer-pairing"
import { TurnFromSchema } from "@outer/gate/contracts/turn-from"
import { TaskDeclarationSchema } from "@outer/gate/contracts/space-declaration"
import {
  EnvironmentDigestSchema,
  PlaceStartSchema,
  RecordedTaskPlaceChoiceSchema,
  TaskPlaceChoiceSchema,
  TaskPlacePinSchema,
} from "@outer/gate/contracts/place"
import { SpaceMessageProjectionSchema } from "@outer/gate/contracts/space-messages"
import {
  GoalContentSchema,
  TaskGoalRefSchema,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import { AttemptCallableRosterCommitmentSchema } from "@outer/gate/contracts/callable-admission"
import { CommittedExecutionSelectionSchema } from "@outer/gate/contracts/execution-selection"
import {
  TaskAddressRefSchema,
  TaskRefSchema,
  TaskEvidenceRefSchema,
  TaskIdSchema,
  type TaskId,
  AttemptIdSchema,
  type AttemptId,
  TaskAttemptStatusSchema,
  type TaskAttemptStatus,
  TaskPriorAttemptRefSchema,
  type TaskPriorAttemptRef,
  TaskOutputIdSchema,
  TaskOutputIdWireSchema,
  type TaskOutputId,
  type TaskAddressRef,
  type TaskRef,
  type TaskEvidenceRef,
} from "#task-refs.js"
export {
  TaskAddressRefSchema,
  TaskRefSchema,
  TaskEvidenceRefSchema,
  TaskIdSchema,
  type TaskId,
  AttemptIdSchema,
  type AttemptId,
  TaskAttemptStatusSchema,
  type TaskAttemptStatus,
  TaskPriorAttemptRefSchema,
  type TaskPriorAttemptRef,
  TaskOutputIdSchema,
  TaskOutputIdWireSchema,
  type TaskOutputId,
  type TaskAddressRef,
  type TaskRef,
  type TaskEvidenceRef,
} from "#task-refs.js"
import { EffectiveExternalContextSourceExplanationSchema } from "@outer/gate/contracts/effective-external-context"
import {
  TaskCwdSchema,
  TaskExecutorSchema,
  TaskForkedTurnsSchema,
  TaskInstructionsSchema,
  TaskProgramSchema,
  TaskWakeSchema,
  TaskToolsSchema,
} from "@outer/gate/contracts/task-execution"
import {
  type GatewayUnknownValue,
  GatewayContentAddressSchema,
} from "@outer/gate/contracts/common"
import {
  AuthorityRoleGrantPrincipalSchema,
  GrantConsequenceClassSchema,
  AttemptAsContextGrantPrincipalSchema,
  StableContextGrantPrincipalSchema,
  StableGrantPrincipalSchema,
  StableGroupGrantPrincipalSchema,
} from "@outer/gate/contracts/grant-principal"
import {
  AttemptExecutionEnvelopeSchema,
  attemptProjectionIssue,
} from "@outer/gate/contracts/invocation-address"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { taskRefsEqual } from "@outer/gate/contracts/task-refs"
import {
  ExecutorClassSchema,
  SettlementConsequenceClassSchema,
  SettlementContentAddressSchema,
  SettlementFailureClassSchema,
} from "@outer/settlement"
import { Exit, Option, Schema, Struct } from "effect"
import {
  ExternalTaskSchema,
  ExternalTaskResultSchema,
} from "@outer/gate/contracts/task-external"
import { TaskTriggersSchema } from "@outer/gate/contracts/task-trigger"
import { ComputerIdentityRefSchema } from "#computer-identity.js"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import {
  PersonTaskFolderBindingSetSchema,
  TaskFolderBindingSetSchema,
  personTaskFolderBindings,
} from "#space-folders.js"

export const TASK_ADMISSION_DISPOSITION_SCHEMA_VERSION =
  "task-admission-disposition.v1" as const

export const TASK_SCHEMA_VERSION = "task.v7" as const

const TaskNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const TASK_STATUS_LINE_MAX_LENGTH = 40
const statusLineEmoji =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}]|\u200d|\ufe0f|\u20e3)*$/u

export function taskStatusLineOf(line: string | undefined) {
  const trimmed = line?.trim().replace(/\s+/g, " ")
  if (trimmed === undefined || trimmed.length > TASK_STATUS_LINE_MAX_LENGTH)
    return undefined
  const [emoji = "", ...words] = trimmed.split(" ")
  return statusLineEmoji.test(emoji) && words.length >= 1 && words.length <= 2
    ? trimmed
    : undefined
}

export const TaskStatusLineSchema = Schema.String.annotate({
  identifier: "TaskStatusLine",
  description:
    'What the Task is doing, as a person glances at it under the conversation\'s name while it runs: one emoji, a single space, and then one or two words, such as "🔎 Tracing models" or "📦 Packaging". A status line of any other shape is dropped.',
})
const TaskRecordJsonSchema = Schema.Record(Schema.String, Schema.Unknown)
const TaskIsoTimestampSchema = TaskNonEmptyStringSchema
const TaskCorrelationRefSchema = TaskNonEmptyStringSchema
const TaskResourceDebitRefSchema = TaskNonEmptyStringSchema
const TaskNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const TaskPositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

/** Identifier for one user-originated turn appended to Task. */
export const TaskTurnIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskTurnId"),
)
export type TaskTurnId = Schema.Schema.Type<typeof TaskTurnIdSchema>

/** Identifier for an immutable point-in-time Task state boundary. */
export const TaskRevisionIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskRevisionId"),
)
export type TaskRevisionId = Schema.Schema.Type<typeof TaskRevisionIdSchema>

/** Identifier for decision-grade evidence owned by the Evidence graph. */
export const EvidenceIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("EvidenceId"),
)
export type EvidenceId = Schema.Schema.Type<typeof EvidenceIdSchema>

/** Identifier for evidence proposed before host admission. */
export const EvidenceProposalIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("EvidenceProposalId"),
)
export type EvidenceProposalId = Schema.Schema.Type<
  typeof EvidenceProposalIdSchema
>

/** Identifier for a receipt envelope in the Evidence graph. */
export const ReceiptIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("ReceiptId"),
)
export type ReceiptId = Schema.Schema.Type<typeof ReceiptIdSchema>

/** Identifier for a worker's self-reported terminal claim. */
export const OutcomeClaimIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("OutcomeClaimId"),
)
export type OutcomeClaimId = Schema.Schema.Type<typeof OutcomeClaimIdSchema>

/** Identifier for an independent verification decision over a claim. */
export const OutcomeVerificationIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("OutcomeVerificationId"),
)
export type OutcomeVerificationId = Schema.Schema.Type<
  typeof OutcomeVerificationIdSchema
>

/** Identifier for a stale or rejected invocation diagnostic. */
export const DiagnosticIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("DiagnosticId"),
)
export type DiagnosticId = Schema.Schema.Type<typeof DiagnosticIdSchema>

/** Identifier for a normalized ingress/delegation envelope. */
export const TaskIngressIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskIngressId"),
)
export type TaskIngressId = Schema.Schema.Type<typeof TaskIngressIdSchema>

/** Identifier for a runtime interaction answered under Task. */
export const TaskInteractionIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskInteractionId"),
)
export type TaskInteractionId = Schema.Schema.Type<
  typeof TaskInteractionIdSchema
>

/** Identifier for an authority grant attached to Task. */
export const TaskGrantIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskGrantId"),
)
export type TaskGrantId = Schema.Schema.Type<typeof TaskGrantIdSchema>

/** Identifier for the user principal attached to Task authority. */
export const TaskUserIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskUserId"),
)
export type TaskUserId = Schema.Schema.Type<typeof TaskUserIdSchema>

/** Reference to the upstream authority grant that justified a Task grant. */
export const TaskSourceGrantRefSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskSourceGrantRef"),
)
export type TaskSourceGrantRef = Schema.Schema.Type<
  typeof TaskSourceGrantRefSchema
>

/** Identifier for an active resource lock attached to Task. */
export const TaskResourceLockIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskResourceLockId"),
)
export type TaskResourceLockId = Schema.Schema.Type<
  typeof TaskResourceLockIdSchema
>

/** Identifier for grouping invocation attempts in Task projections. */
export const TaskAttemptDisplayGroupIdSchema = TaskNonEmptyStringSchema.pipe(
  Schema.brand("TaskAttemptDisplayGroupId"),
)
export type TaskAttemptDisplayGroupId = Schema.Schema.Type<
  typeof TaskAttemptDisplayGroupIdSchema
>

const TaskIdWireSchema = Schema.toEncoded(TaskIdSchema)
const TaskTurnIdWireSchema = Schema.toEncoded(TaskTurnIdSchema)
const TaskRevisionIdWireSchema = Schema.toEncoded(TaskRevisionIdSchema)
const AttemptIdWireSchema = Schema.toEncoded(AttemptIdSchema)
const EvidenceProposalIdWireSchema = Schema.toEncoded(EvidenceProposalIdSchema)
const DiagnosticIdWireSchema = Schema.toEncoded(DiagnosticIdSchema)
const TaskIngressIdWireSchema = Schema.toEncoded(TaskIngressIdSchema)
const TaskGrantIdWireSchema = Schema.toEncoded(TaskGrantIdSchema)
const TaskSourceGrantRefWireSchema = Schema.toEncoded(TaskSourceGrantRefSchema)
const TaskResourceLockIdWireSchema = Schema.toEncoded(TaskResourceLockIdSchema)
const TaskAttemptDisplayGroupIdWireSchema = Schema.toEncoded(
  TaskAttemptDisplayGroupIdSchema,
)
export const TaskStatusSchema = Schema.Literals([
  "up_to_date",
  "waiting",
  "running",
  "stopped",
  "finishing",
  "done",
  "watching",
  "settled",
  "failed",
  "canceled",
])
export type TaskStatus = Schema.Schema.Type<typeof TaskStatusSchema>

const TASK_TERMINAL_STATUSES = [
  "settled",
  "failed",
  "canceled",
] as const satisfies ReadonlyArray<TaskStatus>

const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set(
  TASK_TERMINAL_STATUSES,
)

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.has(status)
}

const TaskAttemptSequenceSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const TaskDependencySchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  deadline: Schema.optional(TaskIsoTimestampSchema),
}).annotate({ identifier: "TaskDependency" })
export type TaskDependency = Schema.Schema.Type<typeof TaskDependencySchema>

export const TaskSpaceReadersSchema = Schema.Struct({
  spaceId: TaskNonEmptyStringSchema,
  readers: Schema.Array(TaskNonEmptyStringSchema),
}).annotate({ identifier: "TaskSpaceReaders" })
export type TaskSpaceReaders = Schema.Schema.Type<typeof TaskSpaceReadersSchema>

export const TaskReturnRouteSchema = Schema.Struct({
  owner: OwnerPrincipalRefSchema,
  computer: ComputerIdentityRefSchema,
  spaceId: TaskNonEmptyStringSchema,
  audience: Schema.Array(TaskSpaceReadersSchema).check(Schema.isMinLength(1)),
}).annotate({ identifier: "TaskReturnRoute" })
export type TaskReturnRoute = Schema.Schema.Type<typeof TaskReturnRouteSchema>

export const TaskReturnToSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  rootRef: TaskRefSchema,
  route: Schema.optional(TaskReturnRouteSchema),
})
export type TaskReturnTo = Schema.Schema.Type<typeof TaskReturnToSchema>

/**
 * Task lineage is the durable parent/child graph used when delegation fragments
 * execution traces. It points at Task/Evidence addresses only; execution trace
 * projections beneath Task cannot become a lineage root.
 */
export const TaskLineageRefSchema = Schema.Struct({
  relation: Schema.Literals([
    "parent",
    "child",
    "continuation",
    "branch",
    "external_reference",
    "started_from",
  ]),
  rootRef: TaskRefSchema,
  taskRef: TaskAddressRefSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  createdAt: TaskIsoTimestampSchema,
}).annotate({ identifier: "TaskLineageRef" })
export type TaskLineageRef = Schema.Codec.Encoded<typeof TaskLineageRefSchema>

export function crossRootLineage(edge: Pick<TaskLineageRef, "relation">) {
  return (
    edge.relation === "external_reference" || edge.relation === "started_from"
  )
}

/**
 * A child Task link is the export-visible causal edge from a parent Task item
 * to delegated child Task. The edge carries addresses and evidence refs only.
 */
export const TaskChildLinkSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  childTaskRef: TaskAddressRefSchema,
  status: Schema.optional(TaskStatusSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  createdAt: TaskIsoTimestampSchema,
})
export type TaskChildLink = Schema.Codec.Encoded<typeof TaskChildLinkSchema>

export const AuthoredSubmissionPartSchema = Schema.Struct({
  kind: TaskNonEmptyStringSchema,
  text: Schema.optional(TaskNonEmptyStringSchema),
  mediaType: Schema.optional(TaskNonEmptyStringSchema),
  ref: Schema.optional(TaskAddressRefSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
})
export type AuthoredSubmissionPart = Schema.Codec.Encoded<
  typeof AuthoredSubmissionPartSchema
>

const AuthoredSubmissionSharedFields = {
  summary: Schema.optional(TaskNonEmptyStringSchema),
  parts: Schema.Array(AuthoredSubmissionPartSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
} as const

export const PromptAuthoredSubmissionSchema = Schema.Struct({
  kind: Schema.Literal("prompt"),
  ...AuthoredSubmissionSharedFields,
})
export type PromptAuthoredSubmission = Schema.Codec.Encoded<
  typeof PromptAuthoredSubmissionSchema
>

export const AUTHORED_SUBMISSION_KINDS = [
  "prompt",
  "event",
  "command",
  "system",
  "channel",
] as const

export const AuthoredSubmissionKindSchema = Schema.Literals(
  AUTHORED_SUBMISSION_KINDS,
)
export type AuthoredSubmissionKind = Schema.Schema.Type<
  typeof AuthoredSubmissionKindSchema
>

export const NonPromptAuthoredSubmissionSchema = Schema.Struct({
  kind: Schema.Literals(["event", "command", "system", "channel"]),
  ...AuthoredSubmissionSharedFields,
})

export const AuthoredSubmissionSchema = Schema.Union([
  PromptAuthoredSubmissionSchema,
  NonPromptAuthoredSubmissionSchema,
]).annotate({ identifier: "AuthoredSubmission" })
export type AuthoredSubmission = Schema.Codec.Encoded<
  typeof AuthoredSubmissionSchema
>

const TaskOptionalPersonIdSchema = Schema.optional(ContextIdentityIdSchema)

export const TaskOriginKindSchema = Schema.Literals([
  "user",
  "trigger",
  "system",
  "channel",
  "external",
])
export type TaskOriginKind = Schema.Schema.Type<typeof TaskOriginKindSchema>

export const TaskOriginSchema = Schema.Struct({
  kind: TaskOriginKindSchema,
  personId: TaskOptionalPersonIdSchema,
  spaceId: Schema.optional(TaskNonEmptyStringSchema),
  source: Schema.optional(TaskNonEmptyStringSchema),
  occurredAt: TaskIsoTimestampSchema,
  metadata: Schema.optional(TaskRecordJsonSchema),
}).annotate({ identifier: "TaskOrigin" })
export type TaskOrigin = Schema.Codec.Encoded<typeof TaskOriginSchema>

export const TaskTurnOriginSchema = Schema.Struct({
  ...TaskOriginSchema.fields,
  from: TurnFromSchema,
}).annotate({ identifier: "TaskTurnOrigin" })
export type TaskTurnOrigin = Schema.Codec.Encoded<typeof TaskTurnOriginSchema>

export const TaskTurnSchema = Schema.Struct({
  turnId: TaskTurnIdWireSchema,
  taskId: TaskIdWireSchema,
  sequence: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  origin: TaskTurnOriginSchema,
  submission: AuthoredSubmissionSchema,
  appendedAt: TaskIsoTimestampSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
})
export type TaskTurn = Schema.Codec.Encoded<typeof TaskTurnSchema>

export const TaskOutputMutationSchema = Schema.Literals([
  "none",
  "create_initial",
  "replace_current",
  "append_current",
  "supersede_current",
])
export type TaskOutputMutation = Schema.Schema.Type<
  typeof TaskOutputMutationSchema
>

const TaskOptionalGatewayIdSchema = Schema.optional(TaskNonEmptyStringSchema)
const TaskOptionalRuntimeInstanceIdSchema = Schema.optional(
  TaskNonEmptyStringSchema,
)
const TaskOptionalSocketConnectionIdSchema = Schema.optional(
  TaskNonEmptyStringSchema,
)

export const TaskRuntimePointerSchema = Schema.Struct({
  gatewayId: TaskOptionalGatewayIdSchema,
  runtimeInstanceId: TaskOptionalRuntimeInstanceIdSchema,
  socketConnectionId: TaskOptionalSocketConnectionIdSchema,
})
export type TaskRuntimePointer = Schema.Codec.Encoded<
  typeof TaskRuntimePointerSchema
>
export const TaskIdentityContextSchema = Schema.Struct({
  personId: ContextIdentityIdSchema,
  spaceId: TaskNonEmptyStringSchema,
  runtime: Schema.optional(TaskRuntimePointerSchema),
})
export type TaskIdentityContext = Schema.Codec.Encoded<
  typeof TaskIdentityContextSchema
>

export const TaskLookupInputSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  taskId: TaskIdWireSchema,
  identity: TaskIdentityContextSchema,
})
export type TaskLookupInput = Schema.Codec.Encoded<typeof TaskLookupInputSchema>

export const TASK_ATTEMPT_CONTINUITY_SCHEMA_VERSION =
  "invocation-infrastructure-reentry.v1" as const

/**
 * Durable Task-owned cause for replacing a process-lost Attempt with a later
 * logical Invocation. Processor and transport-lease identity are intentionally
 * absent.
 */
export const TaskAttemptInfrastructureContinuitySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_ATTEMPT_CONTINUITY_SCHEMA_VERSION),
  kind: Schema.Literal("infrastructure_recovery"),
  priorAttemptRef: TaskPriorAttemptRefSchema,
  effectOriginAttemptRef: Schema.optional(TaskPriorAttemptRefSchema),
  interruptedAt: TaskIsoTimestampSchema,
}).check(
  Schema.makeFilter((continuity) =>
    continuity.priorAttemptRef.failureClass === "infrastructure_failure" &&
    (continuity.effectOriginAttemptRef === undefined ||
      (continuity.effectOriginAttemptRef.taskId ===
        continuity.priorAttemptRef.taskId &&
        continuity.effectOriginAttemptRef.failureClass ===
          "infrastructure_failure"))
      ? undefined
      : "Infrastructure re-entry must name the Attempt that failed with infrastructure loss.",
  ),
)

export const TaskAttemptContinuitySchema =
  TaskAttemptInfrastructureContinuitySchema
export type TaskAttemptContinuity = Schema.Codec.Encoded<
  typeof TaskAttemptContinuitySchema
>

/** Current execution phase; terminal reason is deliberately not encoded here. */
export const TaskLifecycleStatusSchema = Schema.Literals([
  "running",
  "waiting",
  "blocked",
  "terminal",
])
export type TaskLifecycleStatus = Schema.Schema.Type<
  typeof TaskLifecycleStatusSchema
>

/** Current Invocation phase; terminal reason is deliberately not encoded here. */
export const AttemptLifecycleStatusSchema = Schema.Literals([
  "planned",
  "queued",
  "running",
  "waiting",
  "blocked",
  "terminal",
])
export type AttemptLifecycleStatus = Schema.Schema.Type<
  typeof AttemptLifecycleStatusSchema
>

export const TerminalOutcomeKindSchema = Schema.Literals([
  "succeeded",
  "failed",
  "canceled",
])
export type TerminalOutcomeKind = Schema.Schema.Type<
  typeof TerminalOutcomeKindSchema
>

/** Immutable reason and Evidence for a terminal settlement. */
export const TerminalOutcomeSchema = Schema.Struct({
  kind: TerminalOutcomeKindSchema,
  summary: TaskNonEmptyStringSchema,
  refusalCode: Schema.optional(TaskNonEmptyStringSchema),
  recordedAt: TaskIsoTimestampSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type TerminalOutcome = Schema.Codec.Encoded<typeof TerminalOutcomeSchema>

const ContinuationDirectiveSharedFields = {
  reason: TaskNonEmptyStringSchema,
  requestedAt: TaskIsoTimestampSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
} as const

export const NeedsInputReasonKindSchema = Schema.Literals([
  "missing_criteria",
  "missing_authority",
  "missing_information",
  "human_review",
])
export type NeedsInputReasonKind = Schema.Schema.Type<
  typeof NeedsInputReasonKindSchema
>

export const NeedsInputReasonSchema = Schema.Struct({
  kind: NeedsInputReasonKindSchema,
  what: TaskNonEmptyStringSchema,
})
export type NeedsInputReason = Schema.Schema.Type<typeof NeedsInputReasonSchema>

/** Typed host work needed before a non-terminal execution can resume. */
export const ContinuationDirectiveSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("await_event"),
    correlationRef: TaskCorrelationRefSchema,
    ...ContinuationDirectiveSharedFields,
  }),
])
export type ContinuationDirective = Schema.Codec.Encoded<
  typeof ContinuationDirectiveSchema
>

const TaskNonNegativeFiniteSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)

/** Host-accounted consumption cited by a settlement, independent of grants. */
export const ResourceUsageSchema = Schema.Struct({
  measurements: Schema.Array(
    Schema.Struct({
      resource: TaskNonEmptyStringSchema,
      unit: TaskNonEmptyStringSchema,
      consumed: TaskNonNegativeFiniteSchema,
      evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
    }),
  ),
  debitRefs: Schema.Array(TaskResourceDebitRefSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type ResourceUsage = Schema.Codec.Encoded<typeof ResourceUsageSchema>

export const SettlementDiagnosticSchema = Schema.Struct({
  code: TaskNonEmptyStringSchema,
  summary: TaskNonEmptyStringSchema,
}).annotate({ identifier: "SettlementDiagnostic" })
export type SettlementDiagnostic = Schema.Codec.Encoded<
  typeof SettlementDiagnosticSchema
>

const SettlementSharedFields = {
  kind: Schema.optional(Schema.Never),
  summary: Schema.optional(Schema.Never),
  retryable: Schema.optional(Schema.Never),
  disposition: Schema.optional(Schema.Never),
  failureClass: Schema.optional(SettlementFailureClassSchema),
  executorClass: Schema.optional(ExecutorClassSchema),
  terminalOutcome: Schema.NullOr(TerminalOutcomeSchema),
  continuation: Schema.NullOr(ContinuationDirectiveSchema),
  resourceUsage: ResourceUsageSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  diagnostics: Schema.optional(Schema.Array(SettlementDiagnosticSchema)),
  sequence: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
  ),
  recordedAt: TaskIsoTimestampSchema,
} as const

type SettlementState = {
  readonly lifecycle: TaskLifecycleStatus | AttemptLifecycleStatus
  readonly terminalOutcome: TerminalOutcome | null
  readonly continuation: ContinuationDirective | null
  readonly diagnostics?: ReadonlyArray<SettlementDiagnostic> | undefined
}

/** Returns the first illegal cross-dimension settlement combination. */
export function settlementCombinationIssue(settlement: SettlementState) {
  const isTerminal = settlement.lifecycle === "terminal"
  if (isTerminal !== (settlement.terminalOutcome !== null)) {
    return {
      path: ["terminalOutcome"],
      issue:
        "Terminal lifecycle requires exactly one terminal outcome; non-terminal lifecycle forbids one.",
    }
  }
  if (settlement.lifecycle === "waiting") return undefined
  if (settlement.lifecycle === "blocked") {
    if ((settlement.diagnostics ?? []).length === 0) {
      return {
        path: ["diagnostics"],
        issue: "A blocked settlement has a diagnostic.",
      }
    }
    return settlement.continuation === null
      ? undefined
      : {
          path: ["continuation"],
          issue: "Blocked lifecycle carries no continuation.",
        }
  }
  if (settlement.lifecycle === "terminal") {
    return settlement.continuation === null
      ? undefined
      : {
          path: ["continuation"],
          issue: "A terminal settlement carries no continuation.",
        }
  }
  return settlement.continuation === null
    ? undefined
    : {
        path: ["continuation"],
        issue: "Active lifecycle states cannot carry a continuation directive.",
      }
}

export const TaskLandingNoteSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("kept_unmerged"),
    folderId: TaskNonEmptyStringSchema,
    versionId: TaskNonEmptyStringSchema,
    recordedAt: TaskIsoTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("restricted_edit_discarded"),
    folderId: TaskNonEmptyStringSchema,
    recordedAt: TaskIsoTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("account_edit_not_asked"),
    path: TaskNonEmptyStringSchema,
    reason: TaskNonEmptyStringSchema,
    stray: Schema.optional(Schema.Boolean),
    restTaken: Schema.optional(Schema.Boolean),
    recordedAt: TaskIsoTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("merge_waiting"),
    reason: TaskNonEmptyStringSchema,
    inHead: Schema.optional(Schema.Literal(true)),
    recordedAt: TaskIsoTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("merge_clashed"),
    paths: Schema.Array(TaskNonEmptyStringSchema).check(Schema.isMinLength(1)),
    recordedAt: TaskIsoTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("merge_set_aside"),
    folderId: TaskNonEmptyStringSchema,
    versionId: TaskNonEmptyStringSchema,
    computer: TaskNonEmptyStringSchema,
    paths: Schema.Array(TaskNonEmptyStringSchema),
    recordedAt: TaskIsoTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("landed_on"),
    folderId: TaskNonEmptyStringSchema,
    versionId: TaskNonEmptyStringSchema,
    line: TaskNonEmptyStringSchema,
    recordedAt: TaskIsoTimestampSchema,
  }),
]).annotate({ identifier: "TaskLandingNote" })
export type TaskLandingNote = Schema.Codec.Encoded<typeof TaskLandingNoteSchema>

const TaskSettlementFieldsSchema = Schema.Struct({
  lifecycle: TaskLifecycleStatusSchema,
  ...SettlementSharedFields,
  landing: Schema.optional(Schema.Array(TaskLandingNoteSchema)),
  externalResult: Schema.optional(ExternalTaskResultSchema),
  entryRef: Schema.optional(TaskNonEmptyStringSchema),
  canceledBy: Schema.optional(
    Schema.Struct({ commandKey: TaskNonEmptyStringSchema }),
  ),
})
export const TaskSettlementSchema = TaskSettlementFieldsSchema.check(
  Schema.makeFilter(settlementCombinationIssue),
).annotate({ identifier: "TaskSettlement" })
export type TaskSettlement = Schema.Codec.Encoded<typeof TaskSettlementSchema>

export const TaskResultRevisionSchema = Schema.Struct({
  attemptId: AttemptIdWireSchema,
  goalRef: TaskGoalRefSchema,
  outputId: Schema.NullOr(TaskOutputIdWireSchema),
  settlement: TaskSettlementSchema,
})
export type TaskResultRevision = Schema.Codec.Encoded<
  typeof TaskResultRevisionSchema
>

export const TaskDependencyInputSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  releaseRef: TaskNonEmptyStringSchema,
  settlementRef: TaskNonEmptyStringSchema,
})

export const TaskResultValueSchema = Schema.Struct({
  name: TaskNonEmptyStringSchema,
  ref: TaskNonEmptyStringSchema,
  contentAddress: GatewayContentAddressSchema,
  bytes: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
})
export type TaskResultValue = Schema.Schema.Type<typeof TaskResultValueSchema>

export const SealedEditCopySchema = Schema.Struct({
  copyId: TaskNonEmptyStringSchema,
  folderId: TaskNonEmptyStringSchema,
  computerId: TaskNonEmptyStringSchema,
  baseVersionId: TaskNonEmptyStringSchema,
  sealedVersionId: Schema.NullOr(TaskNonEmptyStringSchema),
}).annotate({
  identifier: "SealedEditCopy",
  description:
    "An edit copy the Attempt's end sealed: the computer holding it, the version it was copied from and the sealed version, or null when it holds no change.",
})
export type SealedEditCopy = Schema.Schema.Type<typeof SealedEditCopySchema>

const AttemptSettlementFieldsSchema = Schema.Struct({
  lifecycle: AttemptLifecycleStatusSchema,
  copies: Schema.optional(Schema.Array(SealedEditCopySchema)),
  changed: Schema.optional(Schema.Boolean),
  values: Schema.optional(Schema.Array(TaskResultValueSchema)),
  pausedBy: Schema.optional(
    Schema.Struct({
      taskId: TaskIdWireSchema,
      commandKey: TaskNonEmptyStringSchema,
    }),
  ),
  programBody: Schema.optional(Schema.String),
  ...SettlementSharedFields,
})
export const AttemptSettlementSchema = AttemptSettlementFieldsSchema.check(
  Schema.makeFilter(settlementCombinationIssue),
)
export type AttemptSettlement = Schema.Codec.Encoded<
  typeof AttemptSettlementSchema
>

export const TaskOutputKindSchema = Schema.Literals([
  "answer",
  "artifact",
  "summary",
  "diagnostic",
])
export type TaskOutputKind = Schema.Schema.Type<typeof TaskOutputKindSchema>

export const TaskOutputStatusSchema = Schema.Literals([
  "current",
  "superseded",
  "failed",
])
export type TaskOutputStatus = Schema.Schema.Type<typeof TaskOutputStatusSchema>

export const TaskOutputSchema = Schema.Struct({
  outputId: TaskOutputIdWireSchema,
  taskId: TaskIdWireSchema,
  turnId: TaskTurnIdWireSchema,
  attemptId: Schema.optional(AttemptIdWireSchema),
  kind: TaskOutputKindSchema,
  status: TaskOutputStatusSchema,
  title: Schema.optional(TaskNonEmptyStringSchema),
  summary: TaskNonEmptyStringSchema,
  body: Schema.optional(TaskNonEmptyStringSchema),
  bodyRef: Schema.optional(TaskNonEmptyStringSchema),
  recordedAt: TaskIsoTimestampSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
})
export type TaskOutput = Schema.Codec.Encoded<typeof TaskOutputSchema>

export const TaskAttemptOutputSchema = Schema.Struct({
  outputId: TaskOutputIdWireSchema,
  turnId: TaskTurnIdWireSchema,
  kind: TaskOutputKindSchema,
  title: Schema.optional(TaskNonEmptyStringSchema),
  summary: TaskNonEmptyStringSchema,
  bodyRef: Schema.optional(TaskNonEmptyStringSchema),
  bodyEntryRef: Schema.optional(TaskNonEmptyStringSchema),
  recordedAt: TaskIsoTimestampSchema,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
}).annotate({ identifier: "TaskAttemptOutput" })
export type TaskAttemptOutput = Schema.Codec.Encoded<
  typeof TaskAttemptOutputSchema
>

export const TaskStaleDispositionDiagnosticSchema = Schema.Struct({
  diagnosticId: DiagnosticIdWireSchema,
  receivedSequence: TaskAttemptSequenceSchema,
  currentSequence: TaskAttemptSequenceSchema,
  receivedStatus: TaskAttemptStatusSchema,
  currentStatus: TaskAttemptStatusSchema,
  reason: TaskNonEmptyStringSchema,
  recordedAt: TaskIsoTimestampSchema,
})
export type TaskStaleDispositionDiagnostic = Schema.Codec.Encoded<
  typeof TaskStaleDispositionDiagnosticSchema
>

export const TaskAttemptDisplaySourceSchema = Schema.Literals([
  "start_input",
  "tool_call",
  "host",
])
export type TaskAttemptDisplaySource = Schema.Schema.Type<
  typeof TaskAttemptDisplaySourceSchema
>

export const TaskAttemptDisplaySchema = Schema.Struct({
  label: TaskNonEmptyStringSchema,
  groupId: TaskAttemptDisplayGroupIdWireSchema,
  groupLabel: TaskNonEmptyStringSchema,
  detail: Schema.NullOr(TaskNonEmptyStringSchema),
  source: TaskAttemptDisplaySourceSchema,
})
export type TaskAttemptDisplay = Schema.Codec.Encoded<
  typeof TaskAttemptDisplaySchema
>

export const TaskAttemptMetricsSchema = Schema.Struct({
  model: Schema.Struct({
    turns: TaskNonNegativeIntegerSchema,
    /** Host-observed physical provider opens; absent on pre-egress records. */
    providerAttempts: Schema.optional(TaskNonNegativeIntegerSchema),
    inputTokens: TaskNonNegativeIntegerSchema,
    outputTokens: TaskNonNegativeIntegerSchema,
    totalTokens: TaskNonNegativeIntegerSchema,
    cacheReadTokens: TaskNonNegativeIntegerSchema,
    cacheWriteTokens: TaskNonNegativeIntegerSchema,
    reasoningTokens: TaskNonNegativeIntegerSchema,
  }),
  tools: Schema.Struct({
    requested: TaskNonNegativeIntegerSchema,
    completed: TaskNonNegativeIntegerSchema,
    failed: TaskNonNegativeIntegerSchema,
    syncKernel: TaskNonNegativeIntegerSchema,
    batchedRuntime: TaskNonNegativeIntegerSchema,
  }),
  time: Schema.Struct({
    startedAt: TaskIsoTimestampSchema,
    heartbeatAt: Schema.optional(Schema.NullOr(TaskIsoTimestampSchema)),
    completedAt: Schema.NullOr(TaskIsoTimestampSchema),
    durationMs: Schema.NullOr(TaskNonNegativeIntegerSchema),
  }),
})
export type TaskAttemptMetrics = Schema.Codec.Encoded<
  typeof TaskAttemptMetricsSchema
>

const decodeTaskAttemptDisplay = Schema.decodeUnknownSync(
  TaskAttemptDisplaySchema,
)
const decodeTaskAttemptMetrics = Schema.decodeUnknownSync(
  TaskAttemptMetricsSchema,
)

export function makeTaskAttemptDisplay(input: {
  readonly label: string
  readonly groupId?: Schema.Codec.Encoded<
    typeof TaskAttemptDisplayGroupIdSchema
  >
  readonly groupLabel?: string
  readonly detail?: string | null
  readonly source?: TaskAttemptDisplaySource
}): TaskAttemptDisplay {
  const groupId: Schema.Codec.Encoded<typeof TaskAttemptDisplayGroupIdSchema> =
    input.groupId ?? input.label
  return decodeTaskAttemptDisplay({
    label: input.label,
    groupId,
    groupLabel: input.groupLabel ?? input.groupId ?? input.label,
    detail: input.detail ?? null,
    source: input.source ?? "host",
  })
}

export function makeTaskAttemptMetrics(input: {
  readonly startedAt: string
  readonly heartbeatAt?: string | null
  readonly completedAt?: string | null
  readonly durationMs?: number | null
  readonly model?: Partial<TaskAttemptMetrics["model"]>
  readonly tools?: Partial<TaskAttemptMetrics["tools"]>
}): TaskAttemptMetrics {
  return decodeTaskAttemptMetrics({
    model: {
      turns: input.model?.turns ?? 0,
      providerAttempts: input.model?.providerAttempts ?? 0,
      inputTokens: input.model?.inputTokens ?? 0,
      outputTokens: input.model?.outputTokens ?? 0,
      totalTokens: input.model?.totalTokens ?? 0,
      cacheReadTokens: input.model?.cacheReadTokens ?? 0,
      cacheWriteTokens: input.model?.cacheWriteTokens ?? 0,
      reasoningTokens: input.model?.reasoningTokens ?? 0,
    },
    tools: {
      requested: input.tools?.requested ?? 0,
      completed: input.tools?.completed ?? 0,
      failed: input.tools?.failed ?? 0,
      syncKernel: input.tools?.syncKernel ?? 0,
      batchedRuntime: input.tools?.batchedRuntime ?? 0,
    },
    time: {
      startedAt: input.startedAt,
      ...(input.heartbeatAt !== undefined
        ? { heartbeatAt: input.heartbeatAt }
        : {}),
      completedAt: input.completedAt ?? null,
      durationMs: input.durationMs ?? null,
    },
  })
}

export const TASK_ATTEMPT_EXECUTOR_KINDS = ["agent", "program"] as const
export const TaskAttemptExecutorKindSchema = Schema.Literals(
  TASK_ATTEMPT_EXECUTOR_KINDS,
)
export type TaskAttemptExecutorKind = Schema.Schema.Type<
  typeof TaskAttemptExecutorKindSchema
>

export const TaskAttemptExecutorSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("agent"),
    harness: TaskNonEmptyStringSchema,
    model: TaskNonEmptyStringSchema,
    thinking: TaskNonEmptyStringSchema,
    speed: TaskNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("program"),
    language: Schema.optional(TaskProgramSchema.fields.language),
  }),
]).annotate({ identifier: "TaskAttemptExecutor" })
export type TaskAttemptExecutor = Schema.Schema.Type<
  typeof TaskAttemptExecutorSchema
>

export const TaskRootContextPreviewSchema = Schema.Struct({
  state: Schema.Literals([
    "current",
    "warming",
    "checkpoint_required",
    "failed",
    "unavailable",
  ]),
  precision: Schema.Literals(["exact", "estimated", "unavailable"]),
  providerId: Schema.NullOr(TaskNonEmptyStringSchema),
  modelId: Schema.NullOr(TaskNonEmptyStringSchema),
  inputTokens: Schema.NullOr(TaskNonNegativeIntegerSchema),
  contextWindowTokens: Schema.NullOr(TaskPositiveIntegerSchema),
  outputReserveTokens: Schema.NullOr(TaskNonNegativeIntegerSchema),
  usagePercent: Schema.NullOr(TaskNonNegativeIntegerSchema),
  checkpointId: Schema.NullOr(TaskNonEmptyStringSchema),
  taskContextEpoch: Schema.optional(TaskPositiveIntegerSchema),
  failureReason: Schema.NullOr(TaskNonEmptyStringSchema),
  calculatedAt: TaskIsoTimestampSchema,
})
export type TaskRootContextPreview = Schema.Codec.Encoded<
  typeof TaskRootContextPreviewSchema
>

const TaskAttemptHistoricalSkillEntrySchema = Schema.Struct({
  skillId: TaskNonEmptyStringSchema,
  preparedSkillIdentity: GatewayContentAddressSchema,
  ownerKind: Schema.Literals(["standalone", "plugin", "space", "folder"]),
  ownerId: TaskNonEmptyStringSchema,
  bundleId: TaskNonEmptyStringSchema,
  bundleVersion: TaskNonEmptyStringSchema,
  bundleFingerprint: GatewayContentAddressSchema,
  documentContentAddress: GatewayContentAddressSchema,
  packageFingerprint: GatewayContentAddressSchema,
  integrityFingerprint: GatewayContentAddressSchema,
  sourceKind: Schema.Literals([
    "prepared_plugin",
    "prepared_installable",
    "space_folder",
    "folder",
  ]),
  sourceId: TaskNonEmptyStringSchema,
})

export const TaskAttemptHistoricalSkillSchema = Schema.Struct({
  spaceId: TaskNonEmptyStringSchema,
  registryRevision: GatewayContentAddressSchema,
  runtimeInventoryRevision: TaskNonNegativeIntegerSchema,
  selectionDigest: GatewayContentAddressSchema,
  manifestDigest: GatewayContentAddressSchema,
  entries: Schema.Array(TaskAttemptHistoricalSkillEntrySchema),
})
export type TaskAttemptHistoricalSkill = Schema.Schema.Type<
  typeof TaskAttemptHistoricalSkillSchema
>

const TaskAttemptHistoricalExternalContextEntrySchema = Schema.Struct({
  bindingId: TaskNonEmptyStringSchema,
  bindingRevision: TaskPositiveIntegerSchema,
  installationId: TaskNonEmptyStringSchema,
  pluginId: TaskNonEmptyStringSchema,
  artifactFingerprint: GatewayContentAddressSchema,
  providerId: TaskNonEmptyStringSchema,
  ingressId: TaskNonEmptyStringSchema,
  contextClass: TaskNonEmptyStringSchema,
  semanticEventClass: TaskNonEmptyStringSchema,
  declarationId: TaskNonEmptyStringSchema,
  declarationIntegrityFingerprint: GatewayContentAddressSchema,
  sourceExplanation: Schema.suspend(() =>
    Schema.toEncoded(EffectiveExternalContextSourceExplanationSchema),
  ),
  routingReceiptId: TaskNonEmptyStringSchema,
  contextSelectionReceiptId: TaskNonEmptyStringSchema,
  operationNames: Schema.Array(TaskNonEmptyStringSchema),
  expiresAt: Schema.NullOr(TaskIsoTimestampSchema),
  revocation: Schema.Struct({
    revision: TaskPositiveIntegerSchema,
    state: Schema.Literals(["active", "revoked"]),
    revocationRef: Schema.NullOr(TaskNonEmptyStringSchema),
    decidedAt: TaskIsoTimestampSchema,
  }),
})

export const TaskAttemptHistoricalExternalContextSchema = Schema.Struct({
  sourceRevision: TaskNonNegativeIntegerSchema,
  selectionDigest: GatewayContentAddressSchema,
  manifestDigest: GatewayContentAddressSchema,
  sourceClass: TaskNonEmptyStringSchema,
  semanticEventClasses: Schema.Array(TaskNonEmptyStringSchema),
  operationNames: Schema.Array(TaskNonEmptyStringSchema),
  selectionReason: TaskNonEmptyStringSchema,
  entries: Schema.Array(TaskAttemptHistoricalExternalContextEntrySchema),
})
export type TaskAttemptHistoricalExternalContext = Schema.Schema.Type<
  typeof TaskAttemptHistoricalExternalContextSchema
>

export const TaskAttemptRestackSchema = Schema.Struct({
  kind: Schema.Literal("dependency_content_changed"),
  upstreamTaskId: TaskIdWireSchema,
  latestRevisionId: TaskRevisionIdWireSchema,
})
export type TaskAttemptRestack = Schema.Schema.Type<
  typeof TaskAttemptRestackSchema
>

export const ArtifactRoleSchema = Schema.Literals([
  "deliverable",
  "tool_output",
  "provider_transcript",
  "ingress_evidence",
])
export type ArtifactRole = Schema.Schema.Type<typeof ArtifactRoleSchema>

export const TaskArtifactSchema = Schema.Struct({
  contentAddress: GatewayContentAddressSchema,
  mediaType: TaskNonEmptyStringSchema,
  byteLength: TaskNonNegativeIntegerSchema,
  role: ArtifactRoleSchema,
  summary: TaskNonEmptyStringSchema,
  fileName: Schema.optional(TaskNonEmptyStringSchema),
  listedAt: TaskIsoTimestampSchema,
}).annotate({ identifier: "TaskArtifact" })
export type TaskArtifact = Schema.Schema.Type<typeof TaskArtifactSchema>

export const TaskArtifactListingSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  attemptId: AttemptIdWireSchema,
  ...TaskArtifactSchema.fields,
}).annotate({ identifier: "TaskArtifactListing" })
export type TaskArtifactListing = Schema.Schema.Type<
  typeof TaskArtifactListingSchema
>

export const TaskAttemptWaitingSchema = Schema.Struct({
  reason: Schema.Literals([
    "host",
    "room",
    "model",
    "space",
    "owner",
    "setup",
    "summary",
  ]),
  statement: TaskNonEmptyStringSchema,
}).annotate({
  identifier: "TaskAttemptWaiting",
  description:
    "Why a live Attempt is waiting: its host is away, its host has no room, no model is connected, its Space is archived, every place in its list runs only its owner's work and the Task's person is not that owner, the only places it can run in are VMs whose setup for its Space is not built yet, or (summary) its long conversation is being summarized before the reply. It goes on as soon as that changes.",
})
export type TaskAttemptWaiting = Schema.Schema.Type<
  typeof TaskAttemptWaitingSchema
>

export const TaskAttemptRefusedPlaceSchema = Schema.Struct({
  placeId: TaskNonEmptyStringSchema,
  reason: TaskNonEmptyStringSchema,
}).annotate({
  identifier: "TaskAttemptRefusedPlace",
  description:
    "A place in the Task's list that did not start this Attempt, and why. The Attempt then went to the next place the list allows, or ended as a start that could not be made.",
})
export type TaskAttemptRefusedPlace = Schema.Schema.Type<
  typeof TaskAttemptRefusedPlaceSchema
>

export const TaskAttemptPhaseSchema = Schema.Literals([
  "launching",
  "working",
]).annotate({
  identifier: "TaskAttemptPhase",
  description:
    "Where a running Attempt is, for display only. launching: accepted, and the place, the session and the executor are being made ready and the turn handed over. working: the executor has taken the turn. It is never stored and nothing decides from it; absent when the Attempt is not running, is waiting, or runs somewhere this computer cannot see.",
})
export type TaskAttemptPhase = typeof TaskAttemptPhaseSchema.Type

export const TaskAttemptEndUnrecordedSchema = Schema.Struct({
  statement: TaskNonEmptyStringSchema,
}).annotate({
  identifier: "TaskAttemptEndUnrecorded",
  description:
    "Why a running Attempt whose turn already ended has no recorded end yet, such as a full disk. Outer records the end and goes on with the Task as soon as it can. It is never stored and nothing decides from it; absent once the end is recorded.",
})

const TaskAttemptRefFieldsSchema = Schema.Struct({
  attemptId: AttemptIdWireSchema,
  taskId: TaskIdWireSchema,
  goalRef: TaskGoalRefSchema,
  dependencyResults: Schema.optional(Schema.Array(TaskDependencyInputSchema)),
  dueAt: Schema.optional(TaskIsoTimestampSchema).annotate({
    description:
      "The time a schedule was due that this Attempt ran for, so a run that starts late reads as late.",
  }),
  turnsTaken: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["turn", "answer"]),
        ref: TaskNonEmptyStringSchema,
      }),
    ),
  ).annotate({
    description:
      "The turns this Attempt took, on an ended Attempt, so that any computer the Task goes to next does not give them again.",
  }),
  execution: AttemptExecutionEnvelopeSchema,
  proposalId: Schema.optional(EvidenceProposalIdWireSchema),
  restack: Schema.optional(TaskAttemptRestackSchema),
  executor: TaskAttemptExecutorSchema,
  place: Schema.optional(TaskPlaceChoiceSchema),
  placeHost: Schema.optional(ComputerIdentityRefSchema).annotate({
    description:
      "The computer the place this Attempt acts in is on, when that is not the computer that runs the Attempt (place.host, the Space's manager computer, where its harness or program runs).",
  }),
  environmentDigest: Schema.optional(EnvironmentDigestSchema),
  placeStart: Schema.optional(PlaceStartSchema),
  waiting: Schema.optional(TaskAttemptWaitingSchema),
  phase: Schema.optional(TaskAttemptPhaseSchema),
  endUnrecorded: Schema.optional(TaskAttemptEndUnrecordedSchema),
  refusedPlaces: Schema.optional(Schema.Array(TaskAttemptRefusedPlaceSchema)),
  display: TaskAttemptDisplaySchema,
  metrics: TaskAttemptMetricsSchema,
  status: TaskAttemptStatusSchema,
  sequence: TaskAttemptSequenceSchema,
  sourceRevision: Schema.optional(TaskPositiveIntegerSchema),
  condition: Schema.optional(
    Schema.NullOr(
      Schema.Literals([
        "interrupted",
        "crashed",
        "recovering",
        "reconciling",
        "quarantined",
      ]),
    ),
  ),
  /** Host-attested loop owner, available before settlement for live root Task UI. */
  executorClass: Schema.optional(ExecutorClassSchema),
  continuity: Schema.optional(TaskAttemptContinuitySchema),
  settlement: Schema.NullOr(AttemptSettlementSchema),
  terminalOutcome: Schema.optional(Schema.Never),
  staleDispositionDiagnostics: Schema.Array(
    TaskStaleDispositionDiagnosticSchema,
  ),
  inputCommitRef: Schema.optional(
    Schema.Struct({
      commitId: TaskNonEmptyStringSchema,
      commitHash: SettlementContentAddressSchema,
    }),
  ),
  /** Immutable bounded historical prepared-skill truth for this exact Attempt. */
  callableRoster: Schema.optional(AttemptCallableRosterCommitmentSchema),
  historicalSkill: Schema.optional(TaskAttemptHistoricalSkillSchema),
  /** Immutable bounded historical external-context truth for this Attempt. */
  historicalExternalContext: Schema.optional(
    TaskAttemptHistoricalExternalContextSchema,
  ),
  /** root Task context prepared before this exact Invocation was dispatched. */
  taskContextPreview: Schema.optional(TaskRootContextPreviewSchema),
  /** root Task context recalculated after this Invocation settled, for the next one. */
  nextTaskContextPreview: Schema.optional(TaskRootContextPreviewSchema),
  artifacts: Schema.optional(Schema.Array(TaskArtifactSchema)),
  output: Schema.optional(TaskAttemptOutputSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export const TaskAttemptRefSchema = TaskAttemptRefFieldsSchema.check(
  Schema.makeFilter((attempt) => attemptProjectionIssue(attempt)),
  Schema.makeFilter((attempt) => {
    const continuity = attempt.continuity
    if (!continuity) return undefined
    const parent = attempt.execution.parentAttemptRef
    return parent?.taskRef.kind === "task" &&
      parent.taskRef.taskId === attempt.taskId &&
      parent.attemptRef.attemptId === continuity.priorAttemptRef.attemptId &&
      continuity.priorAttemptRef.taskId === attempt.taskId
      ? undefined
      : "Invocation continuity must identify the exact same-Task parent Invocation."
  }),
  Schema.makeFilter((attempt) => {
    if (!attempt.inputCommitRef) {
      return attempt.callableRoster === undefined &&
        attempt.historicalSkill === undefined &&
        attempt.historicalExternalContext === undefined
        ? undefined
        : "An Invocation without an InputCommit cannot project provision manifests."
    }
    return attempt.historicalSkill && attempt.historicalExternalContext
      ? undefined
      : "A committed Invocation projection requires its bounded historical Skill and external-context identities."
  }),
).annotate({ identifier: "TaskAttemptRef" })
export type TaskAttemptRef = Schema.Codec.Encoded<typeof TaskAttemptRefSchema>

export const RecordedTaskAttemptRefSchema = TaskAttemptRefSchema.mapFields(
  Struct.assign({
    place: Schema.optional(RecordedTaskPlaceChoiceSchema),
  }),
  { unsafePreserveChecks: true },
)

export const TaskExportSelectionSchema = Schema.Struct({
  includeSubmissionHistory: Schema.optional(Schema.Boolean),
  includeLineage: Schema.optional(Schema.Boolean),
  includeOutputs: Schema.optional(Schema.Boolean),
  includeAttempts: Schema.optional(Schema.Boolean),
  includeEvidence: Schema.optional(Schema.Boolean),
  includeArtifacts: Schema.optional(Schema.Boolean),
  includeAuthority: Schema.optional(Schema.Boolean),
  includeResources: Schema.optional(Schema.Boolean),
})
export type TaskExportSelection = Schema.Codec.Encoded<
  typeof TaskExportSelectionSchema
>

export const TaskAttemptExportSummarySchema = Schema.Struct({
  attempt: TaskAttemptRefSchema,
  settlement: Schema.optional(TaskSettlementSchema),
  disposition: Schema.optional(Schema.Never),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type TaskAttemptExportSummary = Schema.Codec.Encoded<
  typeof TaskAttemptExportSummarySchema
>

export const TaskTurnInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_SCHEMA_VERSION),
  taskId: TaskIdWireSchema,
  origin: TaskOriginSchema,
  submission: AuthoredSubmissionSchema,
  evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
  metadata: Schema.optional(TaskRecordJsonSchema),
})
export type TaskTurnInput = Schema.Codec.Encoded<typeof TaskTurnInputSchema>

export const TaskIngressOriginKindSchema = Schema.Literals([
  "prompt",
  "app_event",
  "channel_message",
  "command",
  "root",
  "hook",
  "deep_link",
  "runtime_interaction_reply",
])
export type TaskIngressOriginKind = Schema.Schema.Type<
  typeof TaskIngressOriginKindSchema
>

export const TaskIngressActionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_task"),
    submission: AuthoredSubmissionSchema,
    title: Schema.optional(TaskNonEmptyStringSchema),
    dependencyRefs: Schema.optional(Schema.Array(TaskAddressRefSchema)),
  }),
])
export type TaskIngressAction = Schema.Codec.Encoded<
  typeof TaskIngressActionSchema
>

export const TaskPlacementPolicySchema = Schema.Literals([
  "local-only",
  "any",
  "prefer-home",
])
export type TaskPlacementPolicy = Schema.Schema.Type<
  typeof TaskPlacementPolicySchema
>

export const TaskPlacementSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("pin"),
    computerRef: ComputerIdentityRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("policy"),
    policy: TaskPlacementPolicySchema,
  }),
])
export type TaskPlacement = Schema.Schema.Type<typeof TaskPlacementSchema>

export const TaskDelegationHintSchema = Schema.Struct({
  kind: Schema.Literals([
    "requested_space",
    "requested_route",
    "selected_folder",
    "deadline",
    "budget",
    "privacy_boundary",
    "answer_without_tools",
    "administrator_note",
  ]),
  value: Schema.optional(Schema.Unknown),
  evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
})
export type TaskDelegationHint = Schema.Codec.Encoded<
  typeof TaskDelegationHintSchema
>

export const TaskDelegationConstraintSchema = Schema.Struct({
  kind: Schema.Literals([
    "space",
    "route",
    "deadline",
    "budget",
    "privacy_boundary",
    "no_tools",
    "required_capability",
    "authority",
    "resource_limit",
  ]),
  required: Schema.optional(Schema.Boolean),
  value: Schema.optional(Schema.Unknown),
  evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
})
export type TaskDelegationConstraint = Schema.Codec.Encoded<
  typeof TaskDelegationConstraintSchema
>
const TaskOptionalCausationIdSchema = Schema.optional(TaskNonEmptyStringSchema)
const TaskOptionalCorrelationIdSchema = Schema.optional(
  TaskNonEmptyStringSchema,
)
const TaskOptionalOriginDeliveryIdSchema = Schema.optional(
  TaskNonEmptyStringSchema,
)

export const TaskIngressCorrelationSchema = Schema.Struct({
  correlationId: TaskOptionalCorrelationIdSchema,
  causationId: TaskOptionalCausationIdSchema,
  originDeliveryId: TaskOptionalOriginDeliveryIdSchema,
  idempotencyKey: Schema.optional(TaskNonEmptyStringSchema),
})
export type TaskIngressCorrelation = Schema.Codec.Encoded<
  typeof TaskIngressCorrelationSchema
>

const retiredRootKey = (left: string, right: string) => `${left}${right}`

const retiredConversationRootKey = retiredRootKey("ses", "sionId")
const retiredExecutionRootKey = retiredRootKey("run", "Id")
const retiredAmbientContextKey = retiredRootKey("rawSes", "sionContext")
const TaskOptionalSpaceSlugSchema = Schema.optional(TaskNonEmptyStringSchema)

/**
 * Task ingress is the delegation envelope: the one cross-boundary shape for
 * user prompts, app events, channel input, commands, tasks, hooks, deep links,
 * workflow wakes, and interaction replies. It selects a Task action before
 * runtime execution can begin, so ingress can create Task, target existing
 * Task, cancel Task, or attach a reply to Task without
 * introducing another product root or handing raw prompt/trace context to a
 * router.
 */
export const TaskIngressEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_SCHEMA_VERSION),
  ingressId: Schema.optional(TaskIngressIdWireSchema),
  requestedAt: Schema.optional(TaskIsoTimestampSchema),
  originKind: TaskIngressOriginKindSchema,
  origin: Schema.optional(TaskOriginSchema),
  spaceSlug: TaskOptionalSpaceSlugSchema,
  action: TaskIngressActionSchema,
  selectedRefs: Schema.optional(Schema.Array(TaskAddressRefSchema)),
  inputEvidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
  dependencyRefs: Schema.optional(Schema.Array(TaskAddressRefSchema)),
  placement: Schema.optional(TaskPlacementSchema),
  hints: Schema.optional(Schema.Array(TaskDelegationHintSchema)),
  constraints: Schema.optional(Schema.Array(TaskDelegationConstraintSchema)),
  correlation: Schema.optional(TaskIngressCorrelationSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
  [retiredConversationRootKey]: Schema.optional(Schema.Never),
  [retiredExecutionRootKey]: Schema.optional(Schema.Never),
  [retiredAmbientContextKey]: Schema.optional(Schema.Never),
  globalToolInventory: Schema.optional(Schema.Never),
}).check(
  Schema.makeFilter((envelope) =>
    envelope.ingressId && !envelope.requestedAt && !envelope.origin?.occurredAt
      ? {
          path: ["requestedAt"],
          issue:
            "A caller-supplied Task ingress identity requires a stable requestedAt or origin.occurredAt for replay.",
        }
      : undefined,
  ),
)
export type TaskIngressEnvelope = Schema.Codec.Encoded<
  typeof TaskIngressEnvelopeSchema
>
export const TaskDelegationEnvelopeSchema = TaskIngressEnvelopeSchema
export type TaskDelegationEnvelope = TaskIngressEnvelope

export const TaskStableContextGrantPrincipalSchema =
  StableContextGrantPrincipalSchema
export const TaskStableGroupGrantPrincipalSchema =
  StableGroupGrantPrincipalSchema
export const TaskAttemptAsContextGrantPrincipalSchema =
  AttemptAsContextGrantPrincipalSchema
export const TaskAuthorityRoleGrantPrincipalSchema =
  AuthorityRoleGrantPrincipalSchema
export const TaskGrantPrincipalSchema = StableGrantPrincipalSchema
export type TaskGrantPrincipal = Schema.Schema.Type<
  typeof TaskGrantPrincipalSchema
>

export const TaskConsequenceClassSchema = SettlementConsequenceClassSchema
const TaskGrantConsequenceClassSchema = GrantConsequenceClassSchema
const TaskAuthorityGrantBaseFields = {
  grantId: TaskGrantIdWireSchema,
  scope: TaskNonEmptyStringSchema,
  sourceGrantRef: Schema.optional(TaskSourceGrantRefWireSchema),
  issuedAt: TaskIsoTimestampSchema,
  expiresAt: Schema.optional(Schema.NullOr(TaskIsoTimestampSchema)),
  evidenceRef: Schema.optional(TaskEvidenceRefSchema),
}

const TaskAuthorityGrantSchema = Schema.Union([
  Schema.Struct({
    ...TaskAuthorityGrantBaseFields,
    principal: TaskAttemptAsContextGrantPrincipalSchema,
    consequenceClass: TaskGrantConsequenceClassSchema,
  }),
  Schema.Struct({
    ...TaskAuthorityGrantBaseFields,
    principal: Schema.Union([
      TaskStableContextGrantPrincipalSchema,
      TaskStableGroupGrantPrincipalSchema,
      TaskAuthorityRoleGrantPrincipalSchema,
    ]),
    consequenceClass: Schema.optional(TaskGrantConsequenceClassSchema),
  }),
])
export type TaskAuthorityGrant = Schema.Schema.Type<
  typeof TaskAuthorityGrantSchema
>

export const TaskAuthorityStateSchema = Schema.Struct({
  grants: Schema.Array(TaskAuthorityGrantSchema),
  blockedReasons: Schema.Array(TaskNonEmptyStringSchema),
}).annotate({ identifier: "TaskAuthorityState" })
export type TaskAuthorityState = Schema.Codec.Encoded<
  typeof TaskAuthorityStateSchema
>

export const TaskResourceStateSchema = Schema.Struct({
  budgets: Schema.Array(
    Schema.Struct({
      meter: TaskNonEmptyStringSchema,
      limit: Schema.Number.check(Schema.isFinite()),
      used: Schema.Number.check(Schema.isFinite()),
      evidenceRef: Schema.optional(TaskEvidenceRefSchema),
    }),
  ),
  locks: Schema.Array(
    Schema.Struct({
      lockId: TaskResourceLockIdWireSchema,
      resource: TaskNonEmptyStringSchema,
      acquiredAt: TaskIsoTimestampSchema,
    }),
  ),
}).annotate({ identifier: "TaskResourceState" })
export type TaskResourceState = Schema.Codec.Encoded<
  typeof TaskResourceStateSchema
>

export const TaskAdmissionDispositionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_ADMISSION_DISPOSITION_SCHEMA_VERSION),
  dispositionRef: GatewayContentAddressSchema,
  issuer: Schema.Literal("task_effect_admission"),
  operation: Schema.Literal("subtree_delegation"),
  consequenceClass: SettlementConsequenceClassSchema,
  ingressId: TaskNonEmptyStringSchema,
  commandFingerprint: GatewayContentAddressSchema,
  sourceScopeFingerprint: GatewayContentAddressSchema,
}).check(
  Schema.makeFilter((disposition) =>
    disposition.consequenceClass === "reversible" ||
    disposition.consequenceClass === "consequential" ||
    disposition.consequenceClass === "irreversible"
      ? undefined
      : "A subtree delegation admits only an explicitly declared effectful disposition.",
  ),
)
export type TaskAdmissionDisposition = Schema.Schema.Type<
  typeof TaskAdmissionDispositionSchema
>

export const TaskRulesPinSchema = Schema.Struct({
  versionId: TaskNonEmptyStringSchema,
  mainVersionId: Schema.NullOr(TaskNonEmptyStringSchema),
}).annotate({ identifier: "TaskRulesPin" })
export type TaskRulesPin = Schema.Schema.Type<typeof TaskRulesPinSchema>

export const TaskWithheldAttemptSchema = Schema.Struct({
  attemptId: AttemptIdWireSchema,
  startedAt: TaskIsoTimestampSchema,
  status: TaskAttemptStatusSchema,
  condition: Schema.optional(Schema.Literal("interrupted")),
}).annotate({ identifier: "TaskWithheldAttempt" })
export type TaskWithheldAttempt = Schema.Schema.Type<
  typeof TaskWithheldAttemptSchema
>

const TaskRecordFields = {
  executionSelection: CommittedExecutionSelectionSchema,
  schemaVersion: Schema.Literal(TASK_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
  taskId: TaskIdWireSchema,
  title: Schema.optional(TaskNonEmptyStringSchema),
  statusLine: Schema.optional(TaskNonEmptyStringSchema),
  identity: TaskIdentityContextSchema,
  origin: TaskOriginSchema,
  goalRef: TaskGoalRefSchema,
  tools: Schema.optional(TaskToolsSchema),
  declaration: Schema.optional(TaskDeclarationSchema),
  executor: Schema.optional(TaskExecutorSchema),
  standing: Schema.optional(Schema.Boolean),
  startFolderId: Schema.optional(Schema.NonEmptyString),
  cwd: Schema.optional(TaskCwdSchema),
  replyOnly: Schema.optional(Schema.Boolean),
  forkTurns: Schema.optional(TaskForkedTurnsSchema),
  instructions: Schema.optional(TaskInstructionsSchema),
  budgets: Schema.optional(TaskBudgetsSchema),
  detached: Schema.optional(Schema.Boolean),
  wake: Schema.optional(TaskWakeSchema),
  rules: Schema.optional(TaskRulesPinSchema),
  currentRevision: Schema.optional(TaskResultRevisionSchema),
  dependsOn: Schema.Array(TaskDependencySchema),
  returnTo: Schema.optional(TaskReturnToSchema),
  external: Schema.optional(ExternalTaskSchema),
  triggers: Schema.optional(TaskTriggersSchema),
  consequenceClass: Schema.optional(SettlementConsequenceClassSchema),
  createdAt: TaskIsoTimestampSchema,
  updatedAt: TaskIsoTimestampSchema,
  initiatingEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  currentOutputId: Schema.NullOr(TaskOutputIdWireSchema),
  admissionDisposition: Schema.optional(TaskAdmissionDispositionSchema),
  attempts: Schema.Array(TaskAttemptRefSchema),
  withheldAttempts: Schema.optional(Schema.Array(TaskWithheldAttemptSchema)),
  withheldRevisionSequence: Schema.optional(TaskNonNegativeIntegerSchema),
  lineage: Schema.optional(Schema.Array(TaskLineageRefSchema)),
  settlement: Schema.NullOr(TaskSettlementSchema),
  landing: Schema.optional(Schema.Array(TaskLandingNoteSchema)),
  disposition: Schema.optional(Schema.Never),
  authority: TaskAuthorityStateSchema,
  resources: TaskResourceStateSchema,
  folderBindings: TaskFolderBindingSetSchema,
  place: Schema.optional(TaskPlacePinSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
  turns: Schema.optional(Schema.Never),
  outputs: Schema.optional(Schema.Never),
} as const

const TaskRecordFieldsSchema = Schema.Struct(TaskRecordFields)

function taskRecordFieldsIssue(
  task: Schema.Schema.Type<typeof TaskRecordFieldsSchema>,
) {
  if (
    task.goalRef.rootId !== task.rootRef.taskId ||
    task.goalRef.taskId !== task.taskId
  )
    return "A Task must retain the exact Goal reference of its owning root Task and Task."
  const mismatchedInitiatingRefIndex = task.initiatingEvidenceRefs.findIndex(
    (ref) => ref.taskId !== task.taskId,
  )
  if (mismatchedInitiatingRefIndex >= 0) {
    return {
      path: ["initiatingEvidenceRefs", mismatchedInitiatingRefIndex, "taskId"],
      issue: "Task Evidence refs must remain bound to their containing Task.",
    }
  }

  const mismatchedLineageIndex = (task.lineage ?? []).findIndex(
    (lineage) =>
      !crossRootLineage(lineage) &&
      !taskRefsEqual(lineage.rootRef, task.rootRef),
  )
  if (mismatchedLineageIndex >= 0) {
    return {
      path: ["lineage", mismatchedLineageIndex, "rootRef"],
      issue:
        "Task lineage must remain within the owning root Task unless it is an explicit external_reference or started_from.",
    }
  }

  const mismatchedFolderBindingIndex = task.folderBindings.bindings.findIndex(
    (binding) => binding.taskRef.taskId !== task.taskId,
  )
  if (mismatchedFolderBindingIndex >= 0) {
    return {
      path: [
        "folderBindings",
        "bindings",
        mismatchedFolderBindingIndex,
        "taskRef",
      ],
      issue: "Task folder bindings must belong to their containing Task.",
    }
  }

  const dependencies = new Map<string, TaskDependency>()
  for (const [index, dependency] of task.dependsOn.entries()) {
    const previous = dependencies.get(dependency.taskId)
    if (previous !== undefined && previous.deadline !== dependency.deadline)
      return {
        path: ["dependsOn", index],
        issue: "A dependency edge has one deadline.",
      }
    dependencies.set(dependency.taskId, dependency)
  }

  const selfDependencyIndex = task.dependsOn.findIndex(
    (dependency) => dependency.taskId === task.taskId,
  )
  if (selfDependencyIndex >= 0) {
    return {
      path: ["dependsOn", selfDependencyIndex, "taskId"],
      issue: "A Task cannot depend on itself.",
    }
  }

  const mismatchedAttemptOwnerIndex = task.attempts.findIndex(
    (attempt) =>
      attempt.execution.attemptGrant.taskResourceRoot.owner.personId !==
        task.identity.personId ||
      attempt.execution.attemptGrant.taskResourceRoot.owner.spaceId !==
        task.identity.spaceId,
  )
  if (mismatchedAttemptOwnerIndex >= 0) {
    return {
      path: [
        "attempts",
        mismatchedAttemptOwnerIndex,
        "execution",
        "attemptGrant",
        "taskResourceRoot",
        "owner",
      ],
      issue:
        "Invocation resource grants must remain bound to their containing Task author and Space.",
    }
  }

  const mismatchedAttemptIndex = task.attempts.findIndex(
    (attempt) =>
      attempt.taskId !== task.taskId ||
      attempt.execution.rootRef.taskId !== task.rootRef.taskId,
  )
  return mismatchedAttemptIndex >= 0
    ? {
        path: ["attempts", mismatchedAttemptIndex, "taskId"],
        issue:
          "Task invocations inherit ownership through their containing Task and must reference that Task.",
      }
    : undefined
}

export const TaskRecordSchema = TaskRecordFieldsSchema.check(
  Schema.makeFilter(taskRecordFieldsIssue),
)
export type TaskRecord = Schema.Codec.Encoded<typeof TaskRecordSchema>

/**
 * Conversation and output material is rebuilt from authoritative Evidence and
 * is never persisted inside Task. This projection is deliberately a separate
 * shape so storage, mutation, and migration code cannot accidentally treat a
 * rendered conversation as Task authority.
 */
export const TaskContentProjectionSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  turns: Schema.Array(TaskTurnSchema),
  outputs: Schema.Array(TaskOutputSchema),
  messages: Schema.optional(Schema.Array(SpaceMessageProjectionSchema)),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
}).annotate({ identifier: "TaskContentProjection" })
export type TaskContentProjection = Schema.Codec.Encoded<
  typeof TaskContentProjectionSchema
>

export const TaskBlockedReasonSchema = Schema.Struct({
  kind: Schema.Literal("dependency_unsatisfiable"),
  taskId: TaskIdWireSchema,
  outcome: Schema.Literals(["failed", "canceled", "blocked"]),
}).annotate({ identifier: "TaskBlockedReason" })
export type TaskBlockedReason = Schema.Schema.Type<
  typeof TaskBlockedReasonSchema
>

export const TaskAwaySchema = Schema.Struct({
  computer: TaskNonEmptyStringSchema,
  statement: TaskNonEmptyStringSchema,
  headline: Schema.optional(TaskNonEmptyStringSchema).annotate({
    description:
      'The few words a narrow status line shows in place of statement, such as "No access to <computer>"; absent when the computer was removed rather than out of reach.',
  }),
  readiness: Schema.optional(ComputerReadinessStateSchema).annotate({
    description:
      "Why that computer takes no work right now: starting while its Gateway comes up, updating while it runs an installed update on probation, unreachable while it does not answer; absent when it was removed.",
  }),
  place: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Present when that computer only holds the place this Task's running Attempt calls into: the Task goes on where it thinks, and only its calls there fail until that computer is back, so nothing waits on it.",
  }),
}).annotate({
  identifier: "TaskAway",
  description:
    "A paired computer this Task needs is away or can't be reached right now, because it holds this Task, holds the tree this Task asked something of, or holds the place its running Attempt calls into: its name as the person sees it, and what that means for the Task. Read when the view is sent, never stored; absent while that computer answers or when nothing here needs it.",
})
export type TaskAway = Schema.Schema.Type<typeof TaskAwaySchema>

export const TASK_SHORT_ID_MIN_LENGTH = 4

export const TaskShortIdSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{4,64}$/),
).annotate({ identifier: "TaskShortId" })
export type TaskShortId = Schema.Schema.Type<typeof TaskShortIdSchema>

export function taskShortIdQuery(text: string) {
  const query = text.trim().toLowerCase()
  return /^task\s+([0-9a-f]{4,64})$/.exec(query)?.[1] ?? query
}

export function taskShortIdMatches(shortId: string, text: string) {
  const query = taskShortIdQuery(text)
  return /^[0-9a-f]{4,64}$/.test(query) && shortId.startsWith(query)
}

export function taskLabel(task: {
  readonly title?: string | null | undefined
  readonly shortId: string
}) {
  const title = task.title?.trim()
  return title ? `${title} (${task.shortId})` : `Task ${task.shortId}`
}

const TaskViewFields = {
  ...TaskRecordFields,
  turnRefs: Schema.Array(TaskAddressRefSchema),
  outputRefs: Schema.Array(TaskAddressRefSchema),
  shortId: TaskShortIdSchema,
  status: TaskStatusSchema,
  waitingOn: Schema.Array(TaskIdWireSchema),
  waitingReasons: Schema.optional(Schema.Array(TaskNonEmptyStringSchema)),
  blockedReason: Schema.optional(TaskBlockedReasonSchema),
  away: Schema.optional(TaskAwaySchema),
  spaceRef: SpaceRefSchema,
  goal: TaskGoalRevisionSchema,
  goalContent: GoalContentSchema,
  content: TaskContentProjectionSchema,
  currentResultEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  turnCount: Schema.optional(
    TaskNonNegativeIntegerSchema.annotate({
      description:
        "Present when content.turns holds only the Task's newest turns: how many turns the Task has had.",
    }),
  ),
  outputCount: Schema.optional(
    TaskNonNegativeIntegerSchema.annotate({
      description:
        "Present when content.outputs holds only the Task's newest outputs: how many outputs the Task has had.",
    }),
  ),
  attemptCount: Schema.optional(
    TaskNonNegativeIntegerSchema.annotate({
      description:
        "Present when attempts holds only the Task's current Attempt, as an app reads it: how many Attempts the Task has had.",
    }),
  ),
} as const

const UncheckedTaskViewSchema = Schema.Struct(TaskViewFields)

function taskViewFieldsIssue(
  view: Schema.Schema.Type<typeof UncheckedTaskViewSchema>,
) {
  const mismatchedTurnRefIndex = view.turnRefs.findIndex(
    (ref) => ref.kind !== "task_turn" || ref.taskId !== view.taskId,
  )
  if (mismatchedTurnRefIndex >= 0)
    return {
      path: ["turnRefs", mismatchedTurnRefIndex],
      issue: "Task turn refs must name turns in their containing Task.",
    }
  const mismatchedOutputRefIndex = view.outputRefs.findIndex(
    (ref) => ref.kind !== "task_output" || ref.taskId !== view.taskId,
  )
  if (mismatchedOutputRefIndex >= 0)
    return {
      path: ["outputRefs", mismatchedOutputRefIndex],
      issue: "Task output refs must name outputs in their containing Task.",
    }
  if (
    view.currentOutputId !== null &&
    !view.outputRefs.some(
      (ref) =>
        ref.kind === "task_output" && ref.outputId === view.currentOutputId,
    )
  )
    return {
      path: ["currentOutputId"],
      issue: "The current Task output must have a structural output ref.",
    }
  for (const [field, refs] of [
    ["currentResultEvidenceRefs", view.currentResultEvidenceRefs],
    ["evidenceRefs", view.evidenceRefs],
  ] as const) {
    const mismatchedEvidenceRefIndex = refs.findIndex(
      (ref) => ref.taskId !== view.taskId,
    )
    if (mismatchedEvidenceRefIndex >= 0) {
      return {
        path: [field, mismatchedEvidenceRefIndex, "taskId"],
        issue: "Task Evidence refs must remain bound to their containing Task.",
      }
    }
  }
  if (
    view.goal.ref.rootId !== view.rootRef.taskId ||
    view.goal.ref.taskId !== view.taskId ||
    view.goal.ref.revisionId !== view.goalRef.revisionId
  )
    return "A Task view must resolve its exact retained Task Goal reference."
  if (
    !Schema.toEquivalence(GoalContentSchema)(view.goal.goal, view.goalContent)
  )
    return "A Task view cannot replace its admitted inline Goal content."
  if (view.content.taskId !== view.taskId) {
    return {
      path: ["content", "taskId"],
      issue: "A Task content projection must belong to its Task.",
    }
  }
  const collections = [
    ["turns", view.content.turns],
    ["outputs", view.content.outputs],
  ] as const
  for (const [field, values] of collections) {
    const mismatchedIndex = values.findIndex(
      (value) => value.taskId !== view.taskId,
    )
    if (mismatchedIndex >= 0) {
      return {
        path: ["content", field, mismatchedIndex, "taskId"],
        issue: "Projected Task content must remain bound to its Task.",
      }
    }
  }
  return undefined
}

const ProjectedTaskViewSchema = UncheckedTaskViewSchema.check(
  Schema.makeFilter(taskRecordFieldsIssue),
)
  .check(Schema.makeFilter(taskViewFieldsIssue))
  .annotate({ identifier: "TaskView" })
export type TaskView = Schema.Codec.Encoded<typeof ProjectedTaskViewSchema>

export const TaskViewSchema: Schema.Codec<
  Schema.Schema.Type<typeof ProjectedTaskViewSchema>,
  TaskView
> = ProjectedTaskViewSchema

const PERSON_TASK_ATTEMPT_FIELDS = [
  "attemptId",
  "taskId",
  "status",
  "sequence",
  "phase",
  "waiting",
  "condition",
  "place",
  "placeHost",
  "placeStart",
  "refusedPlaces",
  "dependencyResults",
  "dueAt",
  "display",
  "metrics",
] as const

const PERSON_TASK_LIST_ATTEMPT_FIELDS = [
  "attemptId",
  "taskId",
  "status",
  "sequence",
  "phase",
  "waiting",
  "condition",
  "place",
  "placeHost",
] as const

const PERSON_TASK_LIST_ITEM_FIELDS = [
  "schemaVersion",
  "taskId",
  "rootRef",
  "shortId",
  "title",
  "statusLine",
  "status",
  "waitingOn",
  "waitingReasons",
  "blockedReason",
  "away",
  "spaceRef",
  "executor",
  "declaration",
  "standing",
  "triggers",
  "lineage",
  "dependsOn",
  "createdAt",
  "updatedAt",
] as const

const PERSON_TASK_VIEW_FIELDS = [
  ...PERSON_TASK_LIST_ITEM_FIELDS,
  "identity",
  "origin",
  "executionSelection",
  "tools",
  "external",
  "place",
  "resources",
  "goalContent",
  "content",
  "evidenceRefs",
] as const

const PersonAttemptSettlementSchema = AttemptSettlementFieldsSchema.mapFields(
  Struct.omit(["resourceUsage"]),
)
  .check(Schema.makeFilter(settlementCombinationIssue))
  .annotate({ identifier: "PersonAttemptSettlement" })

const PersonTaskSettlementSchema = TaskSettlementFieldsSchema.mapFields(
  Struct.assign({
    resourceUsage: ResourceUsageSchema.mapFields(Struct.pick(["evidenceRefs"])),
  }),
)
  .check(Schema.makeFilter(settlementCombinationIssue))
  .annotate({ identifier: "PersonTaskSettlement" })

const PersonTaskResultRevisionSchema = TaskResultRevisionSchema.mapFields(
  Struct.assign({ settlement: PersonTaskSettlementSchema }),
).annotate({ identifier: "PersonTaskResultRevision" })

export const PersonTaskAttemptSchema = TaskAttemptRefFieldsSchema.mapFields(
  (fields) => ({
    ...Struct.pick(fields, PERSON_TASK_ATTEMPT_FIELDS),
    settlement: Schema.NullOr(PersonAttemptSettlementSchema),
  }),
).annotate({
  identifier: "PersonTaskAttempt",
  description:
    "One Attempt as a person's client reads it: its status and phase, what it waits on, where it ran, how its VM started, how it ran and its settlement without the usage it was charged. The rest of the Attempt is read from the Attempt itself.",
})
export type PersonTaskAttempt = Schema.Codec.Encoded<
  typeof PersonTaskAttemptSchema
>

const PersonTaskListAttemptSchema = TaskAttemptRefFieldsSchema.mapFields(
  Struct.pick(PERSON_TASK_LIST_ATTEMPT_FIELDS),
).annotate({ identifier: "PersonTaskListAttempt" })

const boundToTask = (view: {
  readonly taskId: string
  readonly evidenceRefs: ReadonlyArray<{ readonly taskId: string }>
  readonly content: { readonly taskId: string }
}) =>
  view.content.taskId !== view.taskId
    ? "A Task content projection must belong to its Task."
    : view.evidenceRefs.some((ref) => ref.taskId !== view.taskId)
      ? "Task Evidence refs must remain bound to their containing Task."
      : undefined

export const PERSON_TASK_ATTEMPTS_SHOWN = 20
export const PERSON_TASK_TURNS_SHOWN = 20
export const PERSON_TASK_OUTPUTS_SHOWN = 20
export const TASK_VIEWS_READ_MOST = 100

export const PersonTaskViewSchema = Schema.Struct({
  ...Struct.pick(TaskViewFields, PERSON_TASK_VIEW_FIELDS),
  attempts: Schema.Array(PersonTaskAttemptSchema).annotate({
    description: `The Task's newest ${PERSON_TASK_ATTEMPTS_SHOWN} Attempts in order, and before them its newest Attempt with a terminal outcome when that is older; task.attempts pages through the rest.`,
  }),
  attemptCount: TaskNonNegativeIntegerSchema.annotate({
    description: "How many Attempts the Task has had.",
  }),
  turnCount: TaskNonNegativeIntegerSchema.annotate({
    description: `How many turns the Task has had. content.turns holds its newest ${PERSON_TASK_TURNS_SHOWN}; task.transcript pages through its thread for the rest.`,
  }),
  outputCount: TaskNonNegativeIntegerSchema.annotate({
    description: `How many outputs the Task has had. content.outputs holds its newest ${PERSON_TASK_OUTPUTS_SHOWN}, and its current output when that is older; task.outputs pages through the rest.`,
  }),
  settlement: Schema.NullOr(PersonTaskSettlementSchema),
  currentRevision: Schema.optional(PersonTaskResultRevisionSchema),
  folderBindings: PersonTaskFolderBindingSetSchema,
  budgetUse: Schema.optional(Schema.Array(TaskBudgetUseSchema)).annotate({
    description:
      "Each limit set on this Task, with what the Task and every Task below it have spent against it and what is left.",
  }),
})
  .check(Schema.makeFilter(boundToTask))
  .annotate({
    identifier: "PersonTaskView",
    description:
      "A Task as a person's client reads it: what the Task list, the Task panel and the conversation show, and what a person checking a Task reads of its goal, executor, place and Folders. Its newest Attempts, turns and outputs are shown, with the Evidence refs of what is shown, so the view does not grow with them. Its records of authority, goal revisions, Attempt executions, Folder registrations and the usage each settlement was charged stay on the Gateway.",
  })
export type PersonTaskView = Schema.Codec.Encoded<typeof PersonTaskViewSchema>

export const PersonTaskListItemSchema = Schema.Struct({
  ...Struct.pick(TaskViewFields, PERSON_TASK_LIST_ITEM_FIELDS),
  attempts: Schema.Array(PersonTaskListAttemptSchema).annotate({
    description:
      "The Task's newest Attempt, with its status, phase and place, or none when it has had none; with attempts=all, every Attempt in order. A Task's newest Attempts are read with task.get, and older ones with task.attempts.",
  }),
  attemptCount: TaskNonNegativeIntegerSchema.annotate({
    description: "How many Attempts the Task has had.",
  }),
}).annotate({
  identifier: "PersonTaskListItem",
  description:
    "One Task in a list of Tasks: who it is, where it sits, its status, its declaration and triggers, and its newest Attempt's status, phase and place. A Task's conversation, settlement and Folders are read with task.get.",
})
export type PersonTaskListItem = Schema.Codec.Encoded<
  typeof PersonTaskListItemSchema
>

const personTaskSettlement = (settlement: TaskSettlement) => ({
  ...settlement,
  resourceUsage: { evidenceRefs: settlement.resourceUsage.evidenceRefs },
})

type TaskViewAttempt = TaskView["attempts"][number]
type TaskViewContent = TaskView["content"]

export const PROGRAM_FAILED_DIAGNOSTIC = "program_failed"
export const PROGRAM_REFUSED_DIAGNOSTIC = "program_refused"
export const PROGRAM_SAID_DIAGNOSTIC = "program_said"
export const PROGRAM_ERROR_DIAGNOSTIC = "program_error"

const PROGRAM_DIAGNOSTICS: ReadonlySet<string> = new Set([
  PROGRAM_FAILED_DIAGNOSTIC,
  PROGRAM_REFUSED_DIAGNOSTIC,
  PROGRAM_SAID_DIAGNOSTIC,
  PROGRAM_ERROR_DIAGNOSTIC,
])

export const DEPENDENCY_HAND_IN_COMMAND_PREFIX = "task-dependency-hand-in:"

export const RAISE_TURN_SOURCE = "raise"
export const PLACE_JOB_SOURCE = "place_job"
export const HANDLE_NOTIFY_SOURCE = "handle_notify"
export const PLACES_WAIT_SOURCE = "places.wait"
export const CARD_RAISED_SOURCE = "card"
export const CARD_SETTLED_SOURCE = "card:settled"
export const QUESTION_SETTLED_SOURCE = "question:settled"
export const UNMERGED_SOURCE = "unmerged-changes"
export const MERGE_FAILED_SOURCE = "merge-failed"
export const RULES_REFUSED_SOURCE = "rules-refused"

const AGENT_NOTE_SOURCES: ReadonlySet<string> = new Set([
  RAISE_TURN_SOURCE,
  PLACE_JOB_SOURCE,
  HANDLE_NOTIFY_SOURCE,
  PLACES_WAIT_SOURCE,
  CARD_RAISED_SOURCE,
  CARD_SETTLED_SOURCE,
  QUESTION_SETTLED_SOURCE,
  UNMERGED_SOURCE,
  MERGE_FAILED_SOURCE,
  RULES_REFUSED_SOURCE,
])

type DescribedSettlement = {
  readonly terminalOutcome: TerminalOutcome | null
  readonly diagnostics?: ReadonlyArray<SettlementDiagnostic> | undefined
}

export function programOutcomeForPerson(
  settlement: DescribedSettlement | null | undefined,
): string | undefined {
  if (settlement?.terminalOutcome?.kind !== "failed") return undefined
  const diagnostics = settlement.diagnostics ?? []
  const summaryOf = (code: string) =>
    diagnostics.find((diagnostic) => diagnostic.code === code)?.summary
  const refused = summaryOf(PROGRAM_REFUSED_DIAGNOSTIC)
  if (
    refused === undefined &&
    summaryOf(PROGRAM_FAILED_DIAGNOSTIC) === undefined
  )
    return undefined
  const said = summaryOf(PROGRAM_SAID_DIAGNOSTIC)
  const error =
    refused === undefined ? summaryOf(PROGRAM_ERROR_DIAGNOSTIC) : undefined
  return [
    refused ?? "This script stopped with an error.",
    ...(error === undefined ? [] : [error]),
    ...(said === undefined ? [] : [said]),
  ].join("\n\n")
}

export type TaskReader = "person" | "agent"

export function withoutProgramDiagnostics<S extends DescribedSettlement>(
  settlement: S,
): S {
  const diagnostics = settlement.diagnostics ?? []
  const kept = diagnostics.filter(
    (diagnostic) => !PROGRAM_DIAGNOSTICS.has(diagnostic.code),
  )
  return kept.length === diagnostics.length
    ? settlement
    : { ...settlement, diagnostics: kept.length === 0 ? undefined : kept }
}

function settlementFor<S extends DescribedSettlement>(
  settlement: S,
  reader: TaskReader,
): S {
  const summary = programOutcomeForPerson(settlement)
  if (summary === undefined || settlement.terminalOutcome === null)
    return settlement
  const shown = withoutProgramDiagnostics(settlement)
  return reader === "agent"
    ? shown
    : {
        ...shown,
        terminalOutcome: { ...settlement.terminalOutcome, summary },
      }
}

const decodeSteeredTurn = Schema.decodeUnknownOption(
  Schema.Struct({
    steering: Schema.Struct({ commandKey: Schema.String }),
  }),
)

export function turnToAgentOnly(
  turn: Pick<TaskTurn, "origin" | "metadata">,
): boolean {
  if (
    turn.origin.source !== undefined &&
    AGENT_NOTE_SOURCES.has(turn.origin.source) &&
    turn.origin.from.kind !== "person"
  )
    return true
  const steered = decodeSteeredTurn(turn.metadata)
  return (
    Option.isSome(steered) &&
    steered.value.steering.commandKey.startsWith(
      DEPENDENCY_HAND_IN_COMMAND_PREFIX,
    )
  )
}

export function taskTurnFor<
  T extends Pick<TaskTurn, "origin" | "submission" | "metadata">,
>(turn: T, reader: TaskReader): T {
  if (reader === "agent" || !turnToAgentOnly(turn)) return turn
  const { summary: _summary, ...submission } = turn.submission
  return { ...turn, submission: { ...submission, parts: [] } }
}

export function taskViewFor(view: TaskView, reader: TaskReader): TaskView {
  const shown = <S extends DescribedSettlement>(settlement: S) =>
    settlementFor(settlement, reader)
  const turns = view.content.turns.map((turn) => taskTurnFor(turn, reader))
  return {
    ...view,
    attempts: view.attempts.map((attempt) => {
      if (attempt.settlement === null) return attempt
      const settlement = shown(attempt.settlement)
      return settlement === attempt.settlement
        ? attempt
        : { ...attempt, settlement }
    }),
    settlement: view.settlement === null ? null : shown(view.settlement),
    ...(view.currentRevision === undefined
      ? {}
      : {
          currentRevision: {
            ...view.currentRevision,
            settlement: shown(view.currentRevision.settlement),
          },
        }),
    content: turns.some((turn, at) => turn !== view.content.turns[at])
      ? { ...view.content, turns }
      : view.content,
  }
}

function newestOutputs(outputs: TaskViewContent["outputs"]) {
  const newest = outputs.slice(-PERSON_TASK_OUTPUTS_SHOWN)
  if (
    newest.length === outputs.length ||
    newest.some((output) => output.status === "current")
  )
    return newest
  for (let at = outputs.length - newest.length - 1; at >= 0; at -= 1) {
    const output = outputs[at]
    if (output?.status === "current") return [output, ...newest]
  }
  return newest
}

function shownContent(content: TaskViewContent): TaskViewContent {
  const turns = content.turns.slice(-PERSON_TASK_TURNS_SHOWN)
  const outputs = newestOutputs(content.outputs)
  if (
    turns.length === content.turns.length &&
    outputs.length === content.outputs.length
  )
    return content
  const refs = content.evidenceRefs
  const turnRefs = content.turns.length
  const oneEach = refs.length === turnRefs + content.outputs.length
  const shownOutputs = new Set(outputs)
  return {
    ...content,
    turns,
    outputs,
    evidenceRefs: oneEach
      ? [
          ...refs.slice(turnRefs - turns.length, turnRefs),
          ...content.outputs.flatMap((output, at) => {
            const ref = refs[turnRefs + at]
            return shownOutputs.has(output) && ref !== undefined ? [ref] : []
          }),
        ]
      : refs.slice(-(turns.length + outputs.length)),
  }
}

function attemptEvidenceRefs(attempt: TaskViewAttempt) {
  return [
    ...attempt.evidenceRefs,
    ...(attempt.output?.evidenceRefs ?? []),
    ...(attempt.settlement?.evidenceRefs ?? []),
  ]
}

function shownEvidenceRefs(input: {
  readonly view: TaskView
  readonly attempts: ReadonlyArray<TaskViewAttempt>
  readonly content: TaskViewContent
}) {
  const shown = new Set<string>()
  const hidden = new Set<string>()
  const sort = (
    refs: ReadonlyArray<{ readonly evidenceId: string }>,
    seen: boolean,
  ) => {
    for (const ref of refs) (seen ? shown : hidden).add(ref.evidenceId)
  }
  const shownAttempts = new Set(input.attempts)
  for (const attempt of input.view.attempts)
    sort(attemptEvidenceRefs(attempt), shownAttempts.has(attempt))
  const shownTurns = new Set(input.content.turns)
  for (const turn of input.view.content.turns)
    sort(turn.evidenceRefs, shownTurns.has(turn))
  const shownOutputs = new Set(input.content.outputs)
  for (const output of input.view.content.outputs)
    sort(output.evidenceRefs, shownOutputs.has(output))
  sort(input.view.content.evidenceRefs, false)
  sort(input.content.evidenceRefs, true)
  if (hidden.size === 0) return input.view.evidenceRefs
  return input.view.evidenceRefs.filter(
    (ref) =>
      ref.kind === "receipt" ||
      shown.has(ref.evidenceId) ||
      !hidden.has(ref.evidenceId),
  )
}

export function personTaskView(view: TaskView): PersonTaskView {
  const attempts = shownPersonAttempts(view.attempts)
  const content = shownContent(view.content)
  return {
    ...Struct.pick(view, PERSON_TASK_VIEW_FIELDS),
    content,
    evidenceRefs: shownEvidenceRefs({ view, attempts, content }),
    turnCount: view.turnCount ?? view.content.turns.length,
    outputCount: view.outputCount ?? view.content.outputs.length,
    ...(view.currentRevision === undefined
      ? {}
      : {
          currentRevision: {
            ...view.currentRevision,
            settlement: personTaskSettlement(view.currentRevision.settlement),
          },
        }),
    attempts: attempts.map(personTaskAttempt),
    attemptCount: view.attemptCount ?? view.attempts.length,
    settlement:
      view.settlement === null ? null : personTaskSettlement(view.settlement),
    folderBindings: personTaskFolderBindings(view.folderBindings),
  }
}

export function personTaskAttempt(attempt: TaskViewAttempt): PersonTaskAttempt {
  return {
    ...Struct.pick(attempt, PERSON_TASK_ATTEMPT_FIELDS),
    settlement:
      attempt.settlement === null
        ? null
        : Struct.omit(attempt.settlement, ["resourceUsage"]),
  }
}

function endedAttempt(attempt: TaskView["attempts"][number]) {
  return (
    attempt.settlement !== null &&
    attempt.settlement.terminalOutcome !== null &&
    attempt.settlement.terminalOutcome !== undefined
  )
}

function shownPersonAttempts(attempts: TaskView["attempts"]) {
  const newest = attempts.slice(-PERSON_TASK_ATTEMPTS_SHOWN)
  if (newest.length === attempts.length || newest.some(endedAttempt))
    return newest
  for (let at = attempts.length - newest.length - 1; at >= 0; at -= 1) {
    const attempt = attempts[at]
    if (attempt !== undefined && endedAttempt(attempt))
      return [attempt, ...newest]
  }
  return newest
}

export type TaskListItemView = Pick<
  TaskView,
  (typeof PERSON_TASK_LIST_ITEM_FIELDS)[number] | "attempts" | "attemptCount"
>

export function personTaskListItem(
  view: TaskListItemView,
  everyAttempt = false,
): PersonTaskListItem {
  return {
    ...Struct.pick(view, PERSON_TASK_LIST_ITEM_FIELDS),
    attempts: (everyAttempt ? view.attempts : view.attempts.slice(-1)).map(
      (attempt) => Struct.pick(attempt, PERSON_TASK_LIST_ATTEMPT_FIELDS),
    ),
    attemptCount: view.attemptCount ?? view.attempts.length,
  }
}

export function appTaskView(view: TaskView): TaskView {
  const attempts = view.attempts.slice(-1)
  const content = shownContent(view.content)
  const turnIds = new Set(content.turns.map((turn) => turn.turnId))
  const outputIds = new Set(content.outputs.map((output) => output.outputId))
  return {
    ...view,
    attempts,
    attemptCount: view.attemptCount ?? view.attempts.length,
    turnRefs: view.turnRefs.filter(
      (ref) => ref.kind === "task_turn" && turnIds.has(ref.turnId),
    ),
    outputRefs: view.outputRefs.filter(
      (ref) =>
        ref.kind === "task_output" &&
        (outputIds.has(ref.outputId) || ref.outputId === view.currentOutputId),
    ),
    content,
    evidenceRefs: shownEvidenceRefs({ view, attempts, content }),
    turnCount: view.turnCount ?? view.content.turns.length,
    outputCount: view.outputCount ?? view.content.outputs.length,
  }
}

export const TASK_OUTPUTS_PAGE_MOST = 200

export const TaskOutputsPageSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  outputs: Schema.Array(TaskOutputSchema).annotate({
    description:
      "The Task's outputs in the order they were recorded: its newest, or the ones just before the output before names.",
  }),
  outputCount: TaskNonNegativeIntegerSchema.annotate({
    description: "How many outputs the Task has had.",
  }),
  earlier: Schema.optional(
    TaskNonEmptyStringSchema.annotate({
      description:
        "Present when older outputs remain: pass it back as before to read the outputs just before these.",
    }),
  ),
}).annotate({
  identifier: "TaskOutputsPage",
  description: `One page of a Task's outputs, ${PERSON_TASK_OUTPUTS_SHOWN} by default, newest first by page and in recorded order within it, for reading a Task's outputs older than the ones task.get shows.`,
})
export type TaskOutputsPage = Schema.Codec.Encoded<typeof TaskOutputsPageSchema>

export const TASK_ATTEMPTS_PAGE_MOST = 200

export const TaskAttemptsPageSchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  attempts: Schema.Array(PersonTaskAttemptSchema).annotate({
    description:
      "The Task's Attempts in the order they started: its newest, or the ones just before the Attempt before names.",
  }),
  attemptCount: TaskNonNegativeIntegerSchema.annotate({
    description: "How many Attempts the Task has had.",
  }),
  earlier: Schema.optional(
    TaskNonEmptyStringSchema.annotate({
      description:
        "Present when older Attempts remain: pass it back as before to read the Attempts just before these.",
    }),
  ),
}).annotate({
  identifier: "TaskAttemptsPage",
  description: `One page of a Task's Attempts, ${PERSON_TASK_ATTEMPTS_SHOWN} by default, newest first by page and in the order they started within it, for reading a Task's Attempts older than the ones task.get shows.`,
})
export type TaskAttemptsPage = Schema.Codec.Encoded<
  typeof TaskAttemptsPageSchema
>

export const DeferredTaskSummarySchema = Schema.Struct({
  taskId: TaskIdWireSchema,
  rootId: TaskIdWireSchema,
  spaceId: TaskNonEmptyStringSchema,
  head: TaskNonNegativeIntegerSchema,
  state: Schema.Literals(["open", "settled", "unknown"]),
  outcome: Schema.NullOr(TerminalOutcomeKindSchema),
  holder: Schema.NullOr(TaskNonEmptyStringSchema),
}).annotate({
  identifier: "DeferredTaskSummary",
  description:
    "The status known while local Task history is incomplete. The head is the latest observed Task record revision. State is unknown when newer records supersede the snapshot and are still being applied.",
})
export type DeferredTaskSummary = Schema.Codec.Encoded<
  typeof DeferredTaskSummarySchema
>

export const TaskSummarySchema = Schema.Struct({
  taskId: TaskRecordFields.taskId,
  rootRef: TaskRecordFields.rootRef,
  title: TaskRecordFields.title,
  statusLine: TaskRecordFields.statusLine,
  standing: TaskRecordFields.standing,
  lineage: TaskRecordFields.lineage,
  triggers: TaskRecordFields.triggers,
  executor: TaskRecordFields.executor,
  declaration: TaskRecordFields.declaration,
  createdAt: TaskRecordFields.createdAt,
  updatedAt: TaskRecordFields.updatedAt,
  attempts: Schema.Array(
    Schema.Struct({ attemptId: AttemptIdWireSchema }),
  ).annotate({
    description:
      "The Task's newest Attempt, or none when it has had none; a Task's every Attempt is read with task.attempts.",
  }),
  attemptCount: TaskNonNegativeIntegerSchema.annotate({
    description: "How many Attempts the Task has had.",
  }),
  shortId: TaskShortIdSchema,
  status: TaskStatusSchema,
  expired: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "true for a question or approval nobody answered before its time ran out.",
  }),
  spaceRef: SpaceRefSchema,
}).annotate({
  identifier: "TaskSummary",
  description:
    "What a list of Tasks shows of one: who it is, where it sits, its status, how many Attempts it has had and its newest. It reads no Journal, so a list of them costs what the Tasks' rows cost, whatever their history.",
})
export type TaskSummary = Schema.Codec.Encoded<typeof TaskSummarySchema>

/**
 * Task export bundles are the handoff/reference object for Task. They publish a
 * resolvable graph of addresses, evidence refs, and summaries; they never embed
 * secret material, telemetry content, provider credentials, or raw process
 * state. The forbidden fields are intentionally schema'd as Never so planted
 * legacy/export leaks fail validation instead of being silently ignored.
 */
const TaskExportBundleFieldsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  title: Schema.optional(TaskNonEmptyStringSchema),
  status: TaskStatusSchema,
  goal: TaskGoalRevisionSchema,
  goalContent: GoalContentSchema,
  exportedAt: TaskIsoTimestampSchema,
  exportedBy: Schema.optional(TaskNonEmptyStringSchema),
  selection: TaskExportSelectionSchema,
  origin: TaskOriginSchema,
  originEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  turns: Schema.Array(TaskTurnSchema),
  outputs: Schema.Array(TaskOutputSchema),
  currentOutputId: Schema.NullOr(TaskOutputIdWireSchema),
  parentLinks: Schema.Array(TaskLineageRefSchema),
  childLinks: Schema.Array(TaskChildLinkSchema),
  attempts: Schema.Array(TaskAttemptExportSummarySchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  artifactRefs: Schema.Array(TaskAddressRefSchema),
  authoritySummary: Schema.optional(TaskAuthorityStateSchema),
  resourceSummary: Schema.optional(TaskResourceStateSchema),
  metadata: Schema.optional(TaskRecordJsonSchema),
  secretMaterial: Schema.optional(Schema.Never),
  providerCredentials: Schema.optional(Schema.Never),
  telemetry: Schema.optional(Schema.Never),
  runtimeState: Schema.optional(Schema.Never),
  processState: Schema.optional(Schema.Never),
})

export const TaskExportBundleSchema = TaskExportBundleFieldsSchema.check(
  Schema.makeFilter((bundle) => {
    if (
      bundle.goal.ref.rootId !== bundle.rootRef.taskId ||
      bundle.goal.ref.taskId !== bundle.taskRef.taskId
    )
      return {
        path: ["goal"],
        issue: "An export must retain the exact root Task and Task Goal.",
      }
    if (
      !Schema.toEquivalence(GoalContentSchema)(
        bundle.goal.goal,
        bundle.goalContent,
      )
    )
      return {
        path: ["goalContent"],
        issue: "An export cannot replace its admitted Goal content.",
      }

    const mismatchedParentIndex = bundle.parentLinks.findIndex(
      (lineage) =>
        !crossRootLineage(lineage) &&
        !taskRefsEqual(lineage.rootRef, bundle.rootRef),
    )
    if (mismatchedParentIndex >= 0) {
      return {
        path: ["parentLinks", mismatchedParentIndex, "rootRef"],
        issue:
          "Exported parent lineage must remain within the owning root Task unless explicitly external.",
      }
    }
    const mismatchedChildIndex = bundle.childLinks.findIndex(
      (link) => !taskRefsEqual(link.rootRef, bundle.rootRef),
    )
    return mismatchedChildIndex >= 0
      ? {
          path: ["childLinks", mismatchedChildIndex, "rootRef"],
          issue: "Exported child Task must remain within the owning root Task.",
        }
      : undefined
  }),
).annotate({ identifier: "TaskExportBundle" })
export type TaskExportBundle = Schema.Codec.Encoded<
  typeof TaskExportBundleSchema
>

function decodeVersionedTaskSchema<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(schemaName: string, schema: S) {
  return decodeUnknownSyncWithVersionGuard({
    schema,
    schemaName,
    supportedVersion: TASK_SCHEMA_VERSION,
  })
}

export const decodeTaskRecord = decodeVersionedTaskSchema(
  "TaskRecord",
  TaskRecordSchema,
)
const decodeTaskRecordExit = Schema.decodeUnknownExit(TaskRecordSchema)

export function decodeTaskRecordRevision(
  decoded: TaskRecord,
  revision: TaskRecord,
): TaskRecord {
  const kept = new Set(decoded.attempts)
  const changed = revision.attempts.filter((attempt) => !kept.has(attempt))
  const keptRevision =
    revision.currentRevision !== undefined &&
    revision.currentRevision === decoded.currentRevision
      ? revision.currentRevision
      : undefined
  if (changed.length === revision.attempts.length && keptRevision === undefined)
    return decodeTaskRecord(revision)
  const probe = decodeTaskRecordExit(
    keptRevision === undefined
      ? { ...revision, attempts: changed }
      : { ...revision, attempts: changed, currentRevision: undefined },
    { onExcessProperty: "error" },
  )
  if (Exit.isFailure(probe)) return decodeTaskRecord(revision)
  const fresh = probe.value.attempts.values()
  const attempts: Array<TaskAttemptRef> = []
  for (const attempt of revision.attempts) {
    if (kept.has(attempt)) {
      attempts.push(attempt)
      continue
    }
    const next = fresh.next()
    if (next.done === true) return decodeTaskRecord(revision)
    attempts.push(next.value)
  }
  const task =
    keptRevision === undefined
      ? { ...probe.value, attempts }
      : { ...probe.value, attempts, currentRevision: keptRevision }
  return taskRecordFieldsIssue(task) === undefined
    ? task
    : decodeTaskRecord(revision)
}
export const decodeTaskView = decodeVersionedTaskSchema(
  "TaskView",
  TaskViewSchema,
)
const decodeUncheckedTaskViewExit = Schema.decodeUnknownExit(
  UncheckedTaskViewSchema,
)
const decodeViewAttemptExit = Schema.decodeUnknownExit(TaskAttemptRefSchema)
const decodeViewRevisionExit = Schema.decodeUnknownExit(
  TaskResultRevisionSchema,
)
const decodeViewTurnExit = Schema.decodeUnknownExit(TaskTurnSchema)
const decodeViewOutputExit = Schema.decodeUnknownExit(TaskOutputSchema)
type ViewPartDecode<V, A, E> = (
  value: V,
  options: { readonly onExcessProperty: "error" },
) => Exit.Exit<A, E>

const keptViewAttempts = new WeakMap<
  TaskAttemptRef,
  Schema.Schema.Type<typeof TaskAttemptRefSchema>
>()
const keptViewRevisions = new WeakMap<
  TaskResultRevision,
  Schema.Schema.Type<typeof TaskResultRevisionSchema>
>()
const keptViewTurns = new WeakMap<
  TaskTurn,
  Schema.Schema.Type<typeof TaskTurnSchema>
>()
const keptViewOutputs = new WeakMap<
  TaskOutput,
  Schema.Schema.Type<typeof TaskOutputSchema>
>()

function keptViewPart<
  V extends TaskAttemptRef | TaskResultRevision | TaskTurn | TaskOutput,
  A,
  E,
>(value: V, held: WeakMap<V, A>, decode: ViewPartDecode<V, A, E>) {
  const known = held.get(value)
  if (known !== undefined) return Exit.succeed(known)
  const decoded = decode(value, { onExcessProperty: "error" })
  if (Exit.isSuccess(decoded)) held.set(value, decoded.value)
  return decoded
}

function keptViewParts<V extends TaskAttemptRef | TaskTurn | TaskOutput, A, E>(
  values: ReadonlyArray<V>,
  held: WeakMap<V, A>,
  decode: ViewPartDecode<V, A, E>,
) {
  const decoded: Array<A> = []
  for (const value of values) {
    const part = keptViewPart(value, held, decode)
    if (Exit.isFailure(part)) return undefined
    decoded.push(part.value)
  }
  return decoded
}

export function decodeTaskViewKept(view: TaskView) {
  const attempts = keptViewParts(
    view.attempts,
    keptViewAttempts,
    decodeViewAttemptExit,
  )
  const turns = keptViewParts(
    view.content.turns,
    keptViewTurns,
    decodeViewTurnExit,
  )
  const outputs = keptViewParts(
    view.content.outputs,
    keptViewOutputs,
    decodeViewOutputExit,
  )
  const revision =
    view.currentRevision === undefined
      ? undefined
      : keptViewPart(
          view.currentRevision,
          keptViewRevisions,
          decodeViewRevisionExit,
        )
  if (
    view.schemaVersion !== TASK_SCHEMA_VERSION ||
    attempts === undefined ||
    turns === undefined ||
    outputs === undefined ||
    (revision !== undefined && Exit.isFailure(revision))
  )
    return decodeTaskView(view)
  const probeInput = {
    ...view,
    attempts: [],
    content: { ...view.content, turns: [], outputs: [] },
  }
  const probe = decodeUncheckedTaskViewExit(
    revision === undefined
      ? probeInput
      : { ...probeInput, currentRevision: undefined },
    { onExcessProperty: "error" },
  )
  if (Exit.isFailure(probe)) return decodeTaskView(view)
  const assembled = {
    ...probe.value,
    attempts,
    content: { ...probe.value.content, turns, outputs },
  }
  const decoded =
    revision === undefined
      ? assembled
      : { ...assembled, currentRevision: revision.value }
  return taskRecordFieldsIssue(decoded) === undefined &&
    taskViewFieldsIssue(decoded) === undefined
    ? decoded
    : decodeTaskView(view)
}
export const decodePersonTaskView = decodeVersionedTaskSchema(
  "PersonTaskView",
  PersonTaskViewSchema,
)
export const decodeTaskTurn = Schema.decodeUnknownSync(TaskTurnSchema)
export const decodeTaskOutput = Schema.decodeUnknownSync(TaskOutputSchema)
export const decodeTaskTurnInput = decodeVersionedTaskSchema(
  "TaskTurnInput",
  TaskTurnInputSchema,
)
export const decodeTaskIdentityContext = Schema.decodeUnknownSync(
  TaskIdentityContextSchema,
)
export const decodeTaskLookupInput = Schema.decodeUnknownSync(
  TaskLookupInputSchema,
)
export const decodeTaskPlacement = Schema.decodeUnknownSync(TaskPlacementSchema)
export const decodeTaskIngressEnvelope = decodeVersionedTaskSchema(
  "TaskIngressEnvelope",
  TaskIngressEnvelopeSchema,
)
export const decodeTaskDelegationEnvelope = decodeVersionedTaskSchema(
  "TaskDelegationEnvelope",
  TaskDelegationEnvelopeSchema,
)
export const decodeTaskExportBundle = decodeVersionedTaskSchema(
  "TaskExportBundle",
  TaskExportBundleSchema,
)
export const decodeTaskExportSelection = Schema.decodeUnknownSync(
  TaskExportSelectionSchema,
)
