import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import { ModelUsageSchema } from "@outer/gate/contracts/model"
import { RunnerHarnessCheckpointSchema } from "@outer/invocation-runtime-protocol"
import {
  ToolCallConsequenceClassSchema,
  ToolCallDeclarationSourceSchema,
  ToolCallDeclaredEffectsSchema,
  ToolCallDispositionSchema,
  ToolCallResultSchema,
  ToolCallTerminalStatusSchema,
} from "@outer/gate/contracts/evidence"
import { ToolCallHookPhaseSchema } from "@outer/gate/contracts/tool-call-hooks"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

const Text = Schema.String.check(Schema.isMinLength(1))
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))

export const ConversationTurnSchema = Schema.Struct({
  rootId: Text,
  taskId: Text,
  turnId: Text,
  itemId: Text,
  frame: Schema.Record(Schema.String, FleetFactJsonValueSchema),
  attached: Schema.optional(Schema.Array(Digest)),
})
export type ConversationTurn = Schema.Schema.Type<typeof ConversationTurnSchema>

export const ConversationModelCallSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  turnIndex: Count,
  requestDigest: Digest,
  requestUnits: Count,
  usage: ModelUsageSchema,
})
export type ConversationModelCall = Schema.Schema.Type<
  typeof ConversationModelCallSchema
>

export const ConversationToolCallSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  turnIndex: Count,
  toolCallId: Text,
  name: Text,
  address: Schema.NullOr(Text),
  declarationSource: ToolCallDeclarationSourceSchema,
  consequenceClass: ToolCallConsequenceClassSchema,
  declaredEffects: ToolCallDeclaredEffectsSchema,
  status: ToolCallTerminalStatusSchema,
  disposition: ToolCallDispositionSchema,
  startedAt: Text,
  durationMs: Count,
  result: ToolCallResultSchema,
  hostCrossing: Schema.Literals(["sync_kernel", "batched_runtime"]),
  consequenceGate: Schema.Record(Schema.String, FleetFactJsonValueSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
export type ConversationToolCall = Schema.Schema.Type<
  typeof ConversationToolCallSchema
>

export const ConversationToolIntentSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  toolCallId: Text,
  toolName: Text,
  phase: Schema.Literals(["intent", "database", "result"]),
  inputDigest: Schema.optional(Text),
  place: Schema.optional(Schema.Struct({ placeId: Text, computerId: Text })),
})

export const HARNESS_HEAD_SUMMARY_CHARACTERS = 131_072
export const HARNESS_HEAD_RETAINED_CONTEXT_CHARACTERS = 1_048_576

export const ConversationHarnessHeadSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  harness: Text,
  firstKeptEntryId: Schema.NullOr(Text),
  summary: Schema.String.check(
    Schema.isMaxLength(HARNESS_HEAD_SUMMARY_CHARACTERS),
  ),
  retainedContext: Schema.String.check(
    Schema.isMaxLength(HARNESS_HEAD_RETAINED_CONTEXT_CHARACTERS),
  ),
  checkpoint: Schema.optional(RunnerHarnessCheckpointSchema),
})
export type ConversationHarnessHead = typeof ConversationHarnessHeadSchema.Type

export const ConversationToolCallHookSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  toolCallId: Schema.NullOr(Text),
  toolName: Text,
  pluginId: Text,
  hook: ToolCallHookPhaseSchema,
  outcome: Schema.Literals(["changed", "refused"]),
})
