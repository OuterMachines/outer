import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { TurnSenderSchema } from "@outer/gate/contracts/turn-from"
import { TaskBudgetsSchema } from "@outer/gate/contracts/task-execution"
import {
  TaskCwdSchema,
  TaskCreateExecutorSchema,
  TaskForkedTurnsSchema,
  TaskPersonExecutorSchema,
  TaskInstructionsSchema,
  TaskToolsSchema,
  TaskWakeSchema,
} from "@outer/gate/contracts/task-execution"
import { TaskPlacePinSchema } from "@outer/gate/contracts/place"
import { GoalContentSchema } from "@outer/gate/contracts/root-goal"
import {
  TaskEffectsSchema,
  TaskReachSchema,
} from "@outer/gate/contracts/task-effects"
import { ExternalTaskSchema } from "@outer/gate/contracts/task-external"
import {
  TaskTriggerInputsSchema,
  taskTriggersWaitIssue,
} from "@outer/gate/contracts/task-trigger"
import {
  ExecutionSelectionTupleSchema,
  ExecutionSelectionSourceSchema,
} from "@outer/gate/contracts/execution-selection"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  EvidenceObjectRefSchema,
  EvidenceSourceSchema,
  EvidenceVisibilitySchema,
} from "@outer/gate/contracts/evidence"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import {
  SPACE_WIDE_TASK_FOLDER_SCOPE,
  TaskFolderScopeSchema,
} from "@outer/gate/contracts/space-folders"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { TaskDependencyTargetSchema } from "@outer/gate/contracts/task-tree"
import {
  TaskConsequenceClassSchema,
  TaskDependencySchema,
  TaskEvidenceRefSchema,
  TaskIdentityContextSchema,
  AuthoredSubmissionSchema,
  crossRootLineage,
  TaskLineageRefSchema,
  TaskOriginSchema,
  TaskResourceStateSchema,
  TaskReturnToSchema,
} from "@outer/gate/contracts/task"
import { TaskRefSchema as RecordTaskRefSchema } from "@outer/gate/contracts/record-refs"
import { TaskDeclarationSchema } from "@outer/gate/contracts/space-declaration"
import { Effect, Schema } from "effect"

export const ADMIT_SUBMISSION_SCHEMA_VERSION = "admit-submission.v2" as const
export const ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION =
  "admit-submission-command-state.v2" as const
export const ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION =
  "admit-submission-outbox.v2" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const TimestampSchema = NonEmptyStringSchema
const AdmitSubmissionOutboxIdSchema = NonEmptyStringSchema

export const AdmitSubmissionCreateTaskTargetSchema = Schema.Struct({
  kind: Schema.Literal("create_task"),
  title: Schema.optional(NonEmptyStringSchema),
  dependsOn: Schema.optional(Schema.Array(TaskDependencyTargetSchema)),
  metadata: Schema.optional(JsonRecordSchema),
})
export type AdmitSubmissionCreateTaskTarget = Schema.Codec.Encoded<
  typeof AdmitSubmissionCreateTaskTargetSchema
>

export const AdmitSubmissionTaskTargetSchema = Schema.Struct({
  kind: Schema.Literal("root"),
  rootRef: TaskRefSchema,
})
export type AdmitSubmissionTaskTarget = Schema.Codec.Encoded<
  typeof AdmitSubmissionTaskTargetSchema
>

export const AdmitSubmissionTargetSchema = Schema.Union([
  AdmitSubmissionCreateTaskTargetSchema,
  AdmitSubmissionTaskTargetSchema,
])
export type AdmitSubmissionTarget = Schema.Codec.Encoded<
  typeof AdmitSubmissionTargetSchema
>

export const AdmitSubmissionTaskPlanSchema = Schema.Struct({
  title: Schema.optional(NonEmptyStringSchema),
  statusLine: Schema.optional(NonEmptyStringSchema),
  goal: GoalContentSchema,
  instructions: Schema.optional(TaskInstructionsSchema),
  budgets: Schema.optional(TaskBudgetsSchema),
  detached: Schema.optional(Schema.Boolean),
  wake: Schema.optional(TaskWakeSchema),
  executionSelection: Schema.optional(
    Schema.Struct({
      selection: Schema.optional(ExecutionSelectionTupleSchema),
      source: ExecutionSelectionSourceSchema,
    }),
  ),
  tools: Schema.optional(TaskToolsSchema),
  executor: Schema.optional(
    Schema.Union([TaskCreateExecutorSchema, TaskPersonExecutorSchema]),
  ),
  standing: Schema.optional(Schema.Boolean),
  startFolderId: Schema.optional(Schema.NonEmptyString),
  cwd: Schema.optional(TaskCwdSchema),
  outwardEffects: Schema.optional(TaskEffectsSchema),
  reach: Schema.optional(TaskReachSchema),
  forkTurns: Schema.optional(TaskForkedTurnsSchema),
  external: Schema.optional(ExternalTaskSchema),
  triggers: Schema.optional(TaskTriggerInputsSchema),
  dependsOn: Schema.optional(Schema.Array(TaskDependencySchema)),
  returnTo: Schema.optional(TaskReturnToSchema),
  consequenceClass: Schema.optional(TaskConsequenceClassSchema),
  lineage: Schema.optional(Schema.Array(TaskLineageRefSchema)),
  resources: Schema.optional(TaskResourceStateSchema),
  place: Schema.optional(TaskPlacePinSchema),
  metadata: Schema.optional(JsonRecordSchema),
}).check(
  Schema.makeFilter(
    (task) =>
      (task.executor?.kind === "person") ===
        (task.external?.kind === "request") ||
      "A person is addressed through a request Task, which names its person as its executor.",
  ),
  Schema.makeFilter((task) => {
    const issue = taskTriggersWaitIssue(task)
    return issue === undefined ? undefined : { path: ["triggers"], issue }
  }),
)
export type AdmitSubmissionTaskPlan = Schema.Codec.Encoded<
  typeof AdmitSubmissionTaskPlanSchema
>

/**
 * Evidence is proposed without identity or ownership fields. The host allocates
 * its Evidence ID and binds it to the newly-created Task inside the command
 * transaction, so ingress cannot manufacture an authoritative Evidence edge.
 */
export const AdmitSubmissionOriginEvidenceProposalSchema = Schema.Struct({
  kind: Schema.Literals(["fact", "diagnostic"]),
  source: EvidenceSourceSchema,
  summary: NonEmptyStringSchema,
  visibility: EvidenceVisibilitySchema,
  objectRef: Schema.optional(Schema.NullOr(EvidenceObjectRefSchema)),
  metadata: Schema.optional(JsonRecordSchema),
}).check(
  Schema.makeFilter((proposal) =>
    proposal.metadata && "conversation" in proposal.metadata
      ? {
          path: ["metadata", "conversation"],
          issue:
            "Origin Evidence cannot bypass the sequenced conversation Evidence admission path.",
        }
      : undefined,
  ),
)
export type AdmitSubmissionOriginEvidenceProposal = Schema.Codec.Encoded<
  typeof AdmitSubmissionOriginEvidenceProposalSchema
>

const AdmitSubmissionCommandFieldsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ADMIT_SUBMISSION_SCHEMA_VERSION),
  idempotencyKey: NonEmptyStringSchema,
  identity: TaskIdentityContextSchema,
  target: AdmitSubmissionTargetSchema,
  origin: TaskOriginSchema,
  sender: TurnSenderSchema,
  submission: AuthoredSubmissionSchema,
  resourceScope: TaskFolderScopeSchema.pipe(
    Schema.withDecodingDefaultTypeKey(
      Effect.succeed(SPACE_WIDE_TASK_FOLDER_SCOPE),
    ),
  ),
  task: AdmitSubmissionTaskPlanSchema,
  originEvidence: AdmitSubmissionOriginEvidenceProposalSchema,
  requestedAt: TimestampSchema,
  metadata: Schema.optional(JsonRecordSchema),
}).annotate(KEPT_EXACT_CONTRACT_BODY)

export const AdmitSubmissionCommandSchema =
  AdmitSubmissionCommandFieldsSchema.check(
    Schema.makeFilter((command) => {
      if (
        command.origin.personId !== undefined &&
        command.origin.personId !== command.identity.personId
      ) {
        return {
          path: ["origin", "personId"],
          issue: "Intent origin person must match the command identity.",
        }
      }
      if (
        command.origin.spaceId !== undefined &&
        command.origin.spaceId !== command.identity.spaceId
      ) {
        return {
          path: ["origin", "spaceId"],
          issue: "Intent origin Space must match the command identity.",
        }
      }

      const lineage = command.task.lineage ?? []
      const nonTaskLineageIndex = lineage.findIndex(
        (edge) => !crossRootLineage(edge) && edge.taskRef.kind !== "task",
      )
      if (nonTaskLineageIndex >= 0) {
        return {
          path: ["task", "lineage", nonTaskLineageIndex, "taskRef"],
          issue:
            "root Task-local parent/child lineage must point at a real Task address.",
        }
      }
      const localLineageIndex = lineage.findIndex(
        (edge) => !crossRootLineage(edge),
      )
      if (command.target.kind === "create_task" && localLineageIndex >= 0) {
        return {
          path: ["task", "lineage", localLineageIndex, "rootRef"],
          issue:
            "New-root Task intent cannot claim pre-existing same-root Task lineage; only explicit external references are admissible.",
        }
      }
      if (command.target.kind === "root") {
        const selectedRootId = command.target.rootRef.taskId
        const crossOwnerLineageIndex = lineage.findIndex(
          (edge) =>
            !crossRootLineage(edge) && edge.rootRef.taskId !== selectedRootId,
        )
        if (crossOwnerLineageIndex >= 0) {
          return {
            path: ["task", "lineage", crossOwnerLineageIndex, "rootRef"],
            issue:
              "Non-external Task lineage must remain inside the selected root Task.",
          }
        }
      }
      return undefined
    }),
  )
export type AdmitSubmissionCommand = Schema.Codec.Encoded<
  typeof AdmitSubmissionCommandSchema
>

export const AdmitSubmissionResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ADMIT_SUBMISSION_SCHEMA_VERSION),
  idempotencyKey: NonEmptyStringSchema,
  rootRef: TaskRefSchema,
  taskRef: RecordTaskRefSchema,
  originEvidenceRef: TaskEvidenceRefSchema,
  outboxId: AdmitSubmissionOutboxIdSchema,
  acceptedAt: TimestampSchema,
}).check(
  Schema.makeFilter((result) => {
    if (result.originEvidenceRef.taskId !== result.taskRef.taskId) {
      return {
        path: ["originEvidenceRef", "taskId"],
        issue:
          "Accepted-intent origin Evidence must belong to the returned Task identity.",
      }
    }
    return undefined
  }),
)
export type AdmitSubmissionResult = Schema.Codec.Encoded<
  typeof AdmitSubmissionResultSchema
>

export const AdmitSubmissionCommandStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION),
  commandKey: NonEmptyStringSchema,
  idempotencyKey: NonEmptyStringSchema,
  /** Stable host-selected root Task owner; never copied from the intent payload. */
  ownerPrincipal: OwnerPrincipalRefSchema,
  /** Stable principal that caused admission; attribution is not ownership. */
  actingPrincipal: OwnerPrincipalRefSchema,
  authority: Schema.Struct({
    source: NonEmptyStringSchema,
    authorityRef: NonEmptyStringSchema,
  }),
  identity: TaskIdentityContextSchema,
  commandFingerprint: NonEmptyStringSchema,
  status: Schema.Literal("committed"),
  result: AdmitSubmissionResultSchema,
  createdAt: TimestampSchema,
  committedAt: TimestampSchema,
}).check(
  Schema.makeFilter((state) =>
    state.result.idempotencyKey === state.idempotencyKey
      ? undefined
      : {
          path: ["result", "idempotencyKey"],
          issue:
            "Committed admit-submission result must retain the command idempotency key.",
        },
  ),
)
export type AdmitSubmissionCommandState = Schema.Codec.Encoded<
  typeof AdmitSubmissionCommandStateSchema
>

export const AdmitSubmissionOutboxRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION),
  outboxId: AdmitSubmissionOutboxIdSchema,
  commandKey: NonEmptyStringSchema,
  eventType: Schema.Literal("task.submission.admitted"),
  result: AdmitSubmissionResultSchema,
  createdAt: TimestampSchema,
}).check(
  Schema.makeFilter((record) =>
    record.result.outboxId === record.outboxId
      ? undefined
      : {
          path: ["result", "outboxId"],
          issue:
            "Accepted-intent outbox record and result must share one stable outbox identity.",
        },
  ),
)
export type AdmitSubmissionOutboxRecord = Schema.Codec.Encoded<
  typeof AdmitSubmissionOutboxRecordSchema
>

function versionedDecoder<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(input: {
  readonly schema: S
  readonly schemaName: string
  readonly supportedVersion: string
}) {
  return decodeUnknownSyncWithVersionGuard(input)
}

export const decodeAdmitSubmissionCommand = versionedDecoder({
  schema: AdmitSubmissionCommandSchema,
  schemaName: "AdmitSubmissionCommand",
  supportedVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
})
export const decodeAdmitSubmissionResult = versionedDecoder({
  schema: AdmitSubmissionResultSchema,
  schemaName: "AdmitSubmissionResult",
  supportedVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
})
export const decodeAdmitSubmissionCommandState = versionedDecoder({
  schema: AdmitSubmissionCommandStateSchema,
  schemaName: "AdmitSubmissionCommandState",
  supportedVersion: ADMIT_SUBMISSION_COMMAND_STATE_SCHEMA_VERSION,
})
export const decodeAdmitSubmissionOutboxRecord = versionedDecoder({
  schema: AdmitSubmissionOutboxRecordSchema,
  schemaName: "AdmitSubmissionOutboxRecord",
  supportedVersion: ADMIT_SUBMISSION_OUTBOX_SCHEMA_VERSION,
})

export const DECLARED_ROOT_PEER_PATH = "/gateway/v1/computers/declared-root"
export const DECLARED_ROOT_PEER_SCHEMA_VERSION = "declared-root-peer.v1"

export const DeclaredRootPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(DECLARED_ROOT_PEER_SCHEMA_VERSION),
  spaceId: NonEmptyStringSchema,
  actor: NonEmptyStringSchema,
  command: AdmitSubmissionCommandSchema,
  declaration: TaskDeclarationSchema,
}).annotate({
  identifier: "DeclaredRootPeerRequest",
  description:
    "A root a Space declares, decided by the computer that holds the Space's folder and sent to the Space's manager computer to be admitted there: the admission command, the declaration it carries and the person it acts for.",
})
export type DeclaredRootPeerRequest = Schema.Codec.Encoded<
  typeof DeclaredRootPeerRequestSchema
>

export const DeclaredRootPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("admitted"),
    taskId: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: NonEmptyStringSchema,
    message: Schema.String,
  }),
]).annotate({ identifier: "DeclaredRootPeerReply" })
export type DeclaredRootPeerReply = Schema.Schema.Type<
  typeof DeclaredRootPeerReplySchema
>
