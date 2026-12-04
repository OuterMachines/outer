import {
  AttemptCallableRosterCommitmentSchema,
  type AttemptCallableRosterCommitment,
} from "@outer/gate/contracts/callable-admission"
import {
  WorkspaceWitnessContentAddressSchema,
  WorkspaceWitnessLogicalPathSchema,
  WorkspaceWitnessManifestEntrySchema,
} from "@outer/gate/contracts/workspace-witness-content"
export {
  WORKSPACE_WITNESS_PATH_MAX_LENGTH,
  WorkspaceWitnessContentAddressSchema,
  WorkspaceWitnessLogicalPathSchema,
  WorkspaceWitnessEntryKindSchema,
  WorkspaceWitnessManifestEntrySchema,
  type WorkspaceWitnessManifestEntry,
} from "@outer/gate/contracts/workspace-witness-content"
import { EvidenceVisibilitySchema } from "#evidence-visibility.js"
export {
  EvidenceVisibilitySchema,
  type EvidenceVisibility,
} from "#evidence-visibility.js"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { outerCallableRefFromAddress } from "@outer/gate/contracts/address-refs"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import {
  EvidenceIdSchema,
  AttemptIdSchema,
  ReceiptIdSchema,
  type TaskAddressRef,
  TaskAddressRefSchema,
  TaskArtifactListingSchema,
  TaskIdSchema,
} from "@outer/gate/contracts/task"
export {
  ArtifactRoleSchema,
  type ArtifactRole,
} from "@outer/gate/contracts/task"
import { Result, Schema } from "effect"

import {
  EvidenceObjectRefSchema,
  type EvidenceObjectRef,
} from "@outer/gate/contracts/evidence-object"
export {
  EvidenceObjectRefSchema,
  type EvidenceObjectRef,
} from "@outer/gate/contracts/evidence-object"

export const EVIDENCE_SCHEMA_VERSION = "evidence.v4" as const

const EvidenceNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const EvidenceRecordJsonSchema = Schema.Record(Schema.String, Schema.Unknown)
const EvidenceIsoTimestampSchema = EvidenceNonEmptyStringSchema
const TaskIdWireSchema = Schema.toEncoded(TaskIdSchema)
const AttemptIdWireSchema = Schema.toEncoded(AttemptIdSchema)
const EvidenceIdWireSchema = Schema.toEncoded(EvidenceIdSchema)
const ReceiptIdWireSchema = Schema.toEncoded(ReceiptIdSchema)

export const EvidenceSourceSchema = Schema.Struct({
  kind: Schema.Literals([
    "user",
    "model",
    "tool",
    "system",
    "human_approval",
    "observer",
    "task",
    "attempt",
    "artifact",
    "receipt",
    "external",
    "diagnostic",
  ]),
  ref: Schema.optional(TaskAddressRefSchema),
  label: EvidenceNonEmptyStringSchema,
})
export type EvidenceSource = Schema.Codec.Encoded<typeof EvidenceSourceSchema>

export const EvidenceRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SCHEMA_VERSION),
  evidenceId: EvidenceIdWireSchema,
  taskId: TaskIdWireSchema,
  kind: Schema.Literals(["fact", "artifact", "diagnostic", "projection"]),
  source: EvidenceSourceSchema,
  summary: EvidenceNonEmptyStringSchema,
  visibility: EvidenceVisibilitySchema,
  objectRef: Schema.optional(Schema.NullOr(EvidenceObjectRefSchema)),
  subject: Schema.optional(TaskAddressRefSchema),
  createdAt: EvidenceIsoTimestampSchema,
  metadata: Schema.optional(EvidenceRecordJsonSchema),
})
export type EvidenceRecord = Schema.Codec.Encoded<typeof EvidenceRecordSchema>

export const PERMISSION_DECISION_EVIDENCE_SCHEMA_VERSION =
  "permission-decision-evidence.v1" as const
const EvidenceAuthorizerIdSchema = EvidenceNonEmptyStringSchema
const EvidenceProcessorIdSchema = EvidenceNonEmptyStringSchema
const EvidenceRequestIdSchema = EvidenceNonEmptyStringSchema

/** Durable, queryable explanation recorded before an authorized action runs. */
export const PermissionDecisionEvidenceSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PERMISSION_DECISION_EVIDENCE_SCHEMA_VERSION),
  requestId: EvidenceRequestIdSchema,
  taskId: TaskIdWireSchema,
  attemptId: AttemptIdWireSchema,
  permission: EvidenceNonEmptyStringSchema,
  patterns: Schema.Array(EvidenceNonEmptyStringSchema),
  decision: Schema.Literals(["allow", "deny"]),
  rationale: EvidenceNonEmptyStringSchema,
  riskLevel: Schema.optional(
    Schema.Literals(["low", "medium", "high", "unknown"]),
  ),
  authorizer: Schema.Struct({
    authorizerId: EvidenceAuthorizerIdSchema,
    processorId: EvidenceProcessorIdSchema,
    providerID: EvidenceNonEmptyStringSchema,
    modelID: EvidenceNonEmptyStringSchema,
  }),
  actionDigest: EvidenceNonEmptyStringSchema,
  decidedAt: EvidenceIsoTimestampSchema,
})
export type PermissionDecisionEvidence = Schema.Codec.Encoded<
  typeof PermissionDecisionEvidenceSchema
>

export const decodePermissionDecisionEvidence = Schema.decodeUnknownSync(
  PermissionDecisionEvidenceSchema,
  { onExcessProperty: "error" },
)

export const ReceiptVerificationStatusSchema = Schema.Literals([
  "unverified",
  "verified",
  "failed",
])

export type EvidenceSubjectRef = TaskAddressRef

export const WORKSPACE_WITNESS_MANIFEST_SCHEMA_VERSION =
  "workspace-witness-manifest.v1" as const
export const WORKSPACE_WITNESS_SEGMENT_MAX_ENTRIES = 256
export const WORKSPACE_WITNESS_NODE_MAX_CHILDREN = 256

const WorkspaceWitnessNonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
export const WorkspaceWitnessMerkleChildSchema = Schema.Struct({
  address: WorkspaceWitnessContentAddressSchema,
  firstPath: WorkspaceWitnessLogicalPathSchema,
  lastPath: WorkspaceWitnessLogicalPathSchema,
  entryCount: WorkspaceWitnessNonNegativeIntegerSchema,
})
export const WorkspaceWitnessManifestNodeSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(WORKSPACE_WITNESS_MANIFEST_SCHEMA_VERSION),
    nodeKind: Schema.Literal("leaf"),
    entries: Schema.Array(WorkspaceWitnessManifestEntrySchema).check(
      Schema.isMaxLength(WORKSPACE_WITNESS_SEGMENT_MAX_ENTRIES),
    ),
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(WORKSPACE_WITNESS_MANIFEST_SCHEMA_VERSION),
    nodeKind: Schema.Literal("branch"),
    children: Schema.Array(WorkspaceWitnessMerkleChildSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(WORKSPACE_WITNESS_NODE_MAX_CHILDREN),
    ),
  }),
])
export type WorkspaceWitnessManifestNode = Schema.Schema.Type<
  typeof WorkspaceWitnessManifestNodeSchema
>
export const WorkspaceWitnessManifestRootSchema = Schema.Struct({
  schemaVersion: Schema.Literal(WORKSPACE_WITNESS_MANIFEST_SCHEMA_VERSION),
  rootAddress: WorkspaceWitnessContentAddressSchema,
  entryCount: WorkspaceWitnessNonNegativeIntegerSchema,
  fileCount: WorkspaceWitnessNonNegativeIntegerSchema,
  directoryCount: WorkspaceWitnessNonNegativeIntegerSchema,
  symlinkCount: WorkspaceWitnessNonNegativeIntegerSchema,
})
export type WorkspaceWitnessManifestRoot = Schema.Schema.Type<
  typeof WorkspaceWitnessManifestRootSchema
>

export const TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH = 200
export const TOOL_CALL_SUMMARY_MAX_LENGTH = 400
export const TASK_TOOL_CALL_READ_MAX_RECORDS = 500

const EvidenceCountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ToolCallIdWireSchema = EvidenceNonEmptyStringSchema

/**
 * A tool call's callable address in the §17 vocabulary: the published callable's
 * own `outer://…/callables/…` address, parsed here rather than copied on trust,
 * so a record can never name a callable the address space does not describe.
 */
const ToolCallCallableAddressSchema = EvidenceNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    Result.match(outerCallableRefFromAddress(value), {
      onFailure: (error) => error.message,
      onSuccess: () => undefined,
    }),
  ),
)

/**
 * Whether the recorded classification came from a published callable the
 * invocation declared, or from nothing at all. `undeclared` is a real state: a
 * tool executed by a runtime that published no callable declaration has no
 * address and no consequence class, and saying so is honest where defaulting to
 * `read_only` would be a claim nobody made.
 */
export const ToolCallDeclarationSourceSchema = Schema.Literals([
  "published_callable",
  "undeclared",
])
export type ToolCallDeclarationSource = Schema.Schema.Type<
  typeof ToolCallDeclarationSourceSchema
>

/**
 * The published callable's own consequence vocabulary — `CallableConsequence` —
 * plus `unspecified`. It is verbatim on purpose: the Callables table prints
 * what the callable declared, and a record that translated `inconsequential` into a
 * finer-grained class would be stating a claim the declaration never made.
 * `unspecified` is the absence of a declaration, never a third class.
 */
export const ToolCallConsequenceClassSchema = Schema.Literals([
  "inconsequential",
  "consequential",
  "unspecified",
])
export type ToolCallConsequenceClass = Schema.Schema.Type<
  typeof ToolCallConsequenceClassSchema
>

export const ToolCallDeclaredEffectsSchema = Schema.Literals([
  "read_only",
  "mutating",
  "unspecified",
])
export type ToolCallDeclaredEffects = Schema.Schema.Type<
  typeof ToolCallDeclaredEffectsSchema
>

/**
 * The terminal states the implementation leaves on a settled `tool_call` part, and no
 * others: the record agrees with the part it was written beside, so a duration
 * or a status read off one is the duration or status of the other.
 */
export const ToolCallTerminalStatusSchema = Schema.Literals([
  "completed",
  "error",
])
export type ToolCallTerminalStatus = Schema.Schema.Type<
  typeof ToolCallTerminalStatusSchema
>

export const ToolCallDispositionSchema = Schema.Literals([
  "succeeded",
  "failed",
  "waiting",
  "blocked",
  "canceled",
])
export type ToolCallDisposition = Schema.Schema.Type<
  typeof ToolCallDispositionSchema
>

const TOOL_CALL_RESULT_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/

/**
 * A result digest is a hash and nothing else. The check is what enforces "no
 * result body on the record": a producer that put an excerpt here is refused at
 * the contract rather than trusted to have kept it short.
 */
export const ToolCallResultDigestSchema = EvidenceNonEmptyStringSchema.check(
  Schema.makeFilter((digest) =>
    TOOL_CALL_RESULT_DIGEST_PATTERN.test(digest)
      ? undefined
      : "A tool-call result digest must be `sha256:` followed by 64 lowercase hex characters.",
  ),
)

/**
 * The result, stated as counts and a digest. `recorded: false` means no tool
 * result ever reached the broker — a cancelled or crashed invocation — which is
 * a different fact from an empty result and is not conflated with one.
 */
export const ToolCallResultSchema = Schema.Struct({
  digest: ToolCallResultDigestSchema,
  byteLength: EvidenceCountSchema,
  lineCount: EvidenceCountSchema,
  recordedByteLength: EvidenceCountSchema,
  recordedLineCount: EvidenceCountSchema,
  truncated: Schema.Boolean,
  recorded: Schema.Boolean,
}).check(
  Schema.makeFilter((result) => {
    if (result.recordedByteLength > result.byteLength) {
      return {
        path: ["recordedByteLength"],
        issue: "A tool-call result cannot record more bytes than it observed.",
      }
    }
    if (result.recordedLineCount > result.lineCount) {
      return {
        path: ["recordedLineCount"],
        issue: "A tool-call result cannot record more lines than it observed.",
      }
    }
    const cut =
      result.recordedByteLength < result.byteLength ||
      result.recordedLineCount < result.lineCount
    return cut === result.truncated
      ? undefined
      : {
          path: ["truncated"],
          issue:
            "A tool-call result is truncated exactly when it recorded fewer lines or bytes than it observed.",
        }
  }),
)
export type ToolCallResult = Schema.Codec.Encoded<typeof ToolCallResultSchema>

export const ToolCallRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SCHEMA_VERSION),
  toolCallId: ToolCallIdWireSchema,
  taskId: TaskIdWireSchema,
  attemptId: AttemptIdWireSchema,
  turnIndex: EvidenceCountSchema,
  receiptId: ReceiptIdWireSchema,
  name: EvidenceNonEmptyStringSchema,
  address: Schema.NullOr(ToolCallCallableAddressSchema),
  declarationSource: ToolCallDeclarationSourceSchema,
  consequenceClass: ToolCallConsequenceClassSchema,
  declaredEffects: ToolCallDeclaredEffectsSchema,
  targetSummary: EvidenceNonEmptyStringSchema.check(
    Schema.isMaxLength(TOOL_CALL_TARGET_SUMMARY_MAX_LENGTH),
  ),
  status: ToolCallTerminalStatusSchema,
  startedAt: EvidenceIsoTimestampSchema,
  durationMs: EvidenceCountSchema,
  // The broker observes a tool result when the next model turn carries it, or
  // when the invocation settles. That observation is the only end time on the
  // Task path, so the source is named rather than passed off as the tool's own
  // clock — the same statement the implementation makes on the transcript part.
  durationSource: Schema.Literal("broker_observed"),
  result: ToolCallResultSchema,
  summary: EvidenceNonEmptyStringSchema.check(
    Schema.isMaxLength(TOOL_CALL_SUMMARY_MAX_LENGTH),
  ),
  issuer: EvidenceNonEmptyStringSchema,
  issuedAt: EvidenceIsoTimestampSchema,
  verificationStatus: ReceiptVerificationStatusSchema,
}).check(
  Schema.makeFilter((record) => {
    if (record.declarationSource === "published_callable") {
      return record.address === null
        ? {
            path: ["address"],
            issue:
              "A tool call recorded from a published callable must carry that callable's address.",
          }
        : undefined
    }
    if (record.address !== null) {
      return {
        path: ["address"],
        issue: "An undeclared tool call cannot carry a callable address.",
      }
    }
    if (record.consequenceClass !== "unspecified") {
      return {
        path: ["consequenceClass"],
        issue:
          "An undeclared tool call cannot claim a consequence class nobody declared.",
      }
    }
    if (record.declaredEffects !== "unspecified") {
      return {
        path: ["declaredEffects"],
        issue: "An undeclared tool call cannot claim declared effects.",
      }
    }
    return undefined
  }),
)
export type ToolCallRecord = Schema.Codec.Encoded<typeof ToolCallRecordSchema>

/** The Tools projection of one tool call: the facet's own columns. */
export const TaskToolCallExecutionSchema = Schema.Struct({
  inputCommitRef: Schema.Struct({
    commitId: EvidenceNonEmptyStringSchema,
    commitHash: EvidenceNonEmptyStringSchema,
  }),
  processorId: AttemptCallableRosterCommitmentSchema.fields.processorId,
  processorRevision:
    AttemptCallableRosterCommitmentSchema.fields.processorRevision,
  nativeManifestDigest:
    AttemptCallableRosterCommitmentSchema.fields.nativeManifestDigest,
  admissionRevision:
    AttemptCallableRosterCommitmentSchema.fields.admissionRevision,
  callable: Schema.NullOr(
    AttemptCallableRosterCommitmentSchema.fields.callables.value,
  ),
})
export type TaskToolCallExecution = Schema.Schema.Type<
  typeof TaskToolCallExecutionSchema
>

export const TaskToolCallToolRowSchema = Schema.Struct({
  execution: Schema.NullOr(TaskToolCallExecutionSchema),
  toolCallId: ToolCallIdWireSchema,
  receiptId: ReceiptIdWireSchema,
  attemptId: AttemptIdWireSchema,
  turnIndex: EvidenceCountSchema,
  name: EvidenceNonEmptyStringSchema,
  address: Schema.NullOr(ToolCallCallableAddressSchema),
  declarationSource: ToolCallDeclarationSourceSchema,
  consequenceClass: ToolCallConsequenceClassSchema,
  declaredEffects: ToolCallDeclaredEffectsSchema,
  targetSummary: EvidenceNonEmptyStringSchema,
  status: ToolCallTerminalStatusSchema,
  startedAt: EvidenceIsoTimestampSchema,
  durationMs: EvidenceCountSchema,
  resultDigest: ToolCallResultDigestSchema,
  resultTruncated: Schema.Boolean,
  resultRecorded: Schema.Boolean,
})
export type TaskToolCallToolRow = Schema.Codec.Encoded<
  typeof TaskToolCallToolRowSchema
>

export const TaskToolCallReadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EVIDENCE_SCHEMA_VERSION),
  taskId: TaskIdWireSchema,
  attemptId: Schema.NullOr(AttemptIdWireSchema),
  records: Schema.Array(ToolCallRecordSchema).check(
    Schema.isMaxLength(TASK_TOOL_CALL_READ_MAX_RECORDS),
  ),
  tools: Schema.Array(TaskToolCallToolRowSchema),
  omittedRecordCount: EvidenceCountSchema,
}).check(
  Schema.makeFilter((read) => {
    if (read.tools.length !== read.records.length) {
      return {
        path: ["tools"],
        issue:
          "A Task tool-call read must project one Tools row per tool-call record.",
      }
    }
    const seen = new Set<string>()
    for (const [index, record] of read.records.entries()) {
      if (seen.has(record.toolCallId)) {
        return {
          path: ["records", index, "toolCallId"],
          issue: "A Task tool-call read must carry each tool call once.",
        }
      }
      seen.add(record.toolCallId)
      if (record.taskId !== read.taskId) {
        return {
          path: ["records", index, "taskId"],
          issue: "A Task tool-call read must only carry its own Task's calls.",
        }
      }
      if (read.attemptId !== null && record.attemptId !== read.attemptId) {
        return {
          path: ["records", index, "attemptId"],
          issue:
            "A Task tool-call read filtered by invocation must only carry that invocation's calls.",
        }
      }
      const tool = read.tools[index]
      if (tool?.toolCallId !== record.toolCallId) {
        return {
          path: ["tools", index, "toolCallId"],
          issue:
            "A Task tool-call read must project its rows in record order, so a row names the same call as its record.",
        }
      }
      if (tool.receiptId !== record.receiptId) {
        return {
          path: ["tools", index, "receiptId"],
          issue:
            "A Task tool-call read must give a tool call one identity in its record and its row.",
        }
      }
    }
    return undefined
  }),
)
export type TaskToolCallRead = Schema.Codec.Encoded<
  typeof TaskToolCallReadSchema
>

const decodeTaskToolCallReadSchema = decodeUnknownSyncWithVersionGuard({
  schemaName: "TaskToolCallRead",
  supportedVersion: EVIDENCE_SCHEMA_VERSION,
  schema: TaskToolCallReadSchema,
})

/**
 * Derive both projections from one record array. Every producer of the read goes
 * through here — the projections are not two independent maps a caller could
 * build separately and get wrong — and the result is decoded before it is
 * returned, so a drifted read fails here rather than reaching a surface.
 *
 * Order is `startedAt` then `toolCallId`: a total order, so two reads of the
 * same Task agree, and so paging has a stable key to cut on.
 */
function committedToolCallExecution(
  record: ToolCallRecord,
  attempts: ReadonlyArray<{
    readonly execution: {
      readonly attemptRef: { readonly attemptId: string }
    }
    readonly inputCommitRef?: {
      readonly commitId: string
      readonly commitHash: string
    }
    readonly callableRoster?: AttemptCallableRosterCommitment
  }>,
): TaskToolCallExecution | null {
  const attempt = attempts.find(
    (candidate) =>
      candidate.execution.attemptRef.attemptId === record.attemptId,
  )
  if (!attempt?.inputCommitRef || !attempt.callableRoster) return null
  const { callables, ...commitment } = attempt.callableRoster
  return {
    inputCommitRef: attempt.inputCommitRef,
    ...commitment,
    callable:
      callables.find((callable) => callable.address === record.address) ?? null,
  }
}

export function projectTaskToolCalls(input: {
  readonly attempts?: Parameters<typeof committedToolCallExecution>[1]
  readonly attemptId?: string | null
  readonly omittedRecordCount?: number
  readonly records: ReadonlyArray<ToolCallRecord>
  readonly taskId: string
}): TaskToolCallRead {
  const byToolCallId = new Map<string, ToolCallRecord>()
  for (const record of input.records) {
    if (byToolCallId.has(record.toolCallId)) continue
    byToolCallId.set(record.toolCallId, record)
  }
  const records = [...byToolCallId.values()].sort((left, right) =>
    left.startedAt === right.startedAt
      ? left.toolCallId.localeCompare(right.toolCallId)
      : left.startedAt.localeCompare(right.startedAt),
  )
  return decodeTaskToolCallReadSchema({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    taskId: input.taskId,
    attemptId: input.attemptId ?? null,
    records,
    tools: records.map((record) => ({
      execution: committedToolCallExecution(record, input.attempts ?? []),
      toolCallId: record.toolCallId,
      receiptId: record.receiptId,
      attemptId: record.attemptId,
      turnIndex: record.turnIndex,
      name: record.name,
      address: record.address,
      declarationSource: record.declarationSource,
      consequenceClass: record.consequenceClass,
      declaredEffects: record.declaredEffects,
      targetSummary: record.targetSummary,
      status: record.status,
      startedAt: record.startedAt,
      durationMs: record.durationMs,
      resultDigest: record.result.digest,
      resultTruncated: record.result.truncated,
      resultRecorded: record.result.recorded,
    })),
    omittedRecordCount: input.omittedRecordCount ?? 0,
  })
}

/**
 * Gateway result for Task-scoped evidence inspection. The gateway returns this
 * from the Evidence route after resolving Task authority, so callers can render
 * source records and artifacts without consulting runtime event streams as a
 * second truth store.
 */
export const GatewayEvidenceBundleResultSchema = Schema.Struct({
  evidence: Schema.Array(EvidenceRecordSchema),
  artifacts: Schema.Array(TaskArtifactListingSchema),
})
export type GatewayEvidenceBundleResult = Schema.Codec.Encoded<
  typeof GatewayEvidenceBundleResultSchema
>

/**
 * Gateway result for a single evidence record read. Reads are intentionally
 * scoped by the record's Task owner instead of by bare evidence identity.
 */
export const GatewayEvidenceRecordResultSchema = Schema.Struct({
  evidence: EvidenceRecordSchema,
})
export type GatewayEvidenceRecordResult = Schema.Codec.Encoded<
  typeof GatewayEvidenceRecordResultSchema
>

/**
 * Gateway result for artifact inspection. The optional evidence record is the
 * decision-grade source pointer for the artifact object.
 */
export const GatewayEvidenceArtifactResultSchema = Schema.Struct({
  artifact: TaskArtifactListingSchema,
})
export type GatewayEvidenceArtifactResult = Schema.Codec.Encoded<
  typeof GatewayEvidenceArtifactResultSchema
>

function decodeVersionedEvidenceSchema<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(schemaName: string, schema: S) {
  return decodeUnknownSyncWithVersionGuard({
    schema,
    schemaName,
    supportedVersion: EVIDENCE_SCHEMA_VERSION,
  })
}

export const decodeEvidenceRecord = decodeVersionedEvidenceSchema(
  "EvidenceRecord",
  EvidenceRecordSchema,
)
export const decodeToolCallRecord = decodeVersionedEvidenceSchema(
  "ToolCallRecord",
  ToolCallRecordSchema,
)
/**
 * Fail-closed reader for a tool-call record carried on a receipt whose
 * own schema types its metadata as free-form JSON. A record that does not decode
 * is omitted and counted, never partially trusted.
 */
export const decodeToolCallRecordOption =
  Schema.decodeUnknownOption(ToolCallRecordSchema)
export const decodeTaskToolCallRead = decodeTaskToolCallReadSchema
