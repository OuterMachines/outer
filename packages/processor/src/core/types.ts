import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import type { RunnerHarnessCheckpoint } from "@outer/invocation-runtime-protocol"
import type { AttemptOutputDeliverable } from "@outer/gate/contracts/invocation"
import type { CallableConsequence } from "@outer/gate/contracts/routing"
import type {
  CompletedBlockBuffer,
  ItemID,
  ItemRole,
  ItemType,
  PartID,
  PartRole,
  PartType,
  TranscriptEventDraft,
  TranscriptPartFieldName,
} from "@outer/transcript"
import type {
  ToolChromeMetadata,
  ToolUiDescriptorMetadata,
  ToolUiPartMetadata,
} from "@outer/utils"
import { Schema } from "effect"
import type { Schema as EffectSchema } from "effect"
import type {
  ProcessorAttachmentRef,
  ProcessorModelInputImageContent,
  ProcessorModelInputTextContent,
} from "@outer/processor"
import type { PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION } from "@outer/gate/contracts/invocation"

const ProcessorPlainValueSchema = Schema.Unknown
export type ProcessorPlainValue = Schema.Schema.Type<
  typeof ProcessorPlainValueSchema
>

export const ProcessorUnknownRecordSchema = Schema.Record(
  Schema.String,
  ProcessorPlainValueSchema,
)
export type ProcessorUnknownRecord = Schema.Schema.Type<
  typeof ProcessorUnknownRecordSchema
>

interface ProcessorModelRef {
  providerId: string
  modelId: string
}

export interface ProcessorToolDescriptor {
  name: string
  description: string
  displayName?: string
  source: "service" | "tool" | "processor" | "mcp"
  enabled: boolean
  pluginId?: string
  serviceId?: string
  toolPackageId?: string
  toolPackageDisplayName?: string
  toolName?: string
  callableAddress?: string
  exposure?: "direct" | "code_mode" | "search"
  chrome?: ToolChromeMetadata
  toolUi?: ToolUiDescriptorMetadata
}

export interface ProcessorToolPartMetadata {
  title?: string
  subtitle?: string
  icon?: string
  chrome?: ToolChromeMetadata
  toolUi?: ToolUiPartMetadata
}

export interface ProcessorToolConfiguration {
  tools?: Record<string, boolean>
}

interface ProcessorThreadPromptProvenance {
  kind: "app_event"
  label?: string
  connectionId?: string
  ingressEventId?: string
  externalEventId?: string
  serviceId?: string
  ruleKey?: string
}

export interface ProcessorThreadPrompt {
  itemId?: string
  createdAt?: number
  model?: ProcessorModelRef
  variant?: string
  serviceTier?: string
  crawl?: boolean
  noReply?: boolean
  tools?: Record<string, boolean>
  provenance?: ProcessorThreadPromptProvenance
  format?:
    | {
        type: "text"
      }
    | {
        type: "schema"
        schema: EffectSchema.Decoder<unknown>
        retryCount?: number
      }
}

interface ProcessorUserMessageTextPart {
  type: "text"
  text: string
}

type ProcessorUserMessageInputTextPart = ProcessorModelInputTextContent

interface ProcessorUserMessageFilePart {
  type: "file"
  mime: string
  url: string
  hostUrl?: string
  filename?: string
}

type ProcessorUserMessageImagePart = ProcessorModelInputImageContent

interface ProcessorUserMessageReferenceSource {
  value: string
  start: number
  end: number
}

interface ProcessorUserMessageProcessorPart {
  type: "processor"
  name: string
  path?: string
  resolverId?: string
  source?: ProcessorUserMessageReferenceSource
}

interface ProcessorUserMessageMentionPart {
  type: "mention"
  name: string
  path: string
  resolverId?: string
  source?: ProcessorUserMessageReferenceSource
}

export type ProcessorUserMessagePart =
  | ProcessorUserMessageTextPart
  | ProcessorUserMessageInputTextPart
  | ProcessorUserMessageFilePart
  | ProcessorAttachmentRef
  | ProcessorUserMessageImagePart
  | ProcessorUserMessageProcessorPart
  | ProcessorUserMessageMentionPart

interface ProcessorTaskRef {
  readonly kind: "task"
  readonly taskId: string
}

type ProcessorEvidenceKind =
  | "fact"
  | "artifact"
  | "receipt"
  | "diagnostic"
  | "projection"

interface ProcessorEvidenceRef {
  readonly kind: ProcessorEvidenceKind
  readonly taskId: string
  readonly evidenceId: string
  readonly contentAddress?: string
}

type ProcessorContinuationDirective = {
  readonly kind: "await_event"
  readonly correlationRef: string
}

interface ProcessorSettlementClaim {
  readonly lifecycle: "waiting" | "blocked" | "terminal"
  readonly terminalOutcome: "succeeded" | "failed" | "canceled" | null
  readonly continuation: ProcessorContinuationDirective | null
}

export interface ProcessorRunResult {
  readonly schemaVersion: typeof PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION
  readonly summary: string
  readonly body?: string
  readonly settlement: ProcessorSettlementClaim
  readonly deliverables?: ReadonlyArray<AttemptOutputDeliverable>
  readonly evidenceRefs: ReadonlyArray<ProcessorEvidenceRef>
  readonly childTaskRefs?: ReadonlyArray<ProcessorTaskRef>
  readonly metadata?: ProcessorUnknownRecord
}

export interface ProcessorStreamAssistantMessage {
  id: string
  kind: "model_response"
  role: "assistant"
  time: {
    created: number
    completed?: number
  }
  parentID: string
  modelID: string
  providerID: string
  path: {
    cwd: string
    root: string
  }
  cost: number
  tokens: {
    total?: number
    input: number
    output: number
    reasoning: number
    cache: {
      read: number
      write: number
    }
  }
  finish?: string | undefined
  variant?: string
  error?: {
    name: string
    data: ProcessorUnknownRecord & { readonly message?: string }
  }
}

export interface ProcessorStreamUserItem {
  id: string
  role: "user"
  time: {
    created: number
  }
  model: {
    providerID: string
    modelID: string
  }
  system?: string
  variant?: string
  serviceTier?: string
  crawl?: boolean
}

export interface ProcessorStreamTextPart {
  id: string
  itemID: string
  type: "text"
  contentIndex: number
  text: string
  synthetic?: boolean
  role?: Extract<PartRole, "answer" | "step">
  metadata?: ProcessorUnknownRecord
}

export interface ProcessorStreamReasoningPart {
  id: string
  itemID: string
  type: "reasoning"
  contentIndex: number
  text: string
  metadata?: ProcessorUnknownRecord
  time: {
    start: number
    end?: number
  }
}

interface ProcessorStreamFilePart {
  id: string
  itemID: string
  type: "file"
  contentIndex: number
  mime: string
  filename?: string
  url: string
}

interface ProcessorStreamProcessorPart {
  id: string
  itemID: string
  type: "processor"
  contentIndex: number
  name: string
  path?: string
  resolverId?: string
  source?: ProcessorUserMessageReferenceSource
}

interface ProcessorStreamMentionPart {
  id: string
  itemID: string
  type: "mention"
  contentIndex: number
  name: string
  path: string
  resolverId?: string
  source?: ProcessorUserMessageReferenceSource
}

type ProcessorStreamToolState =
  | {
      status: "pending"
      input: ProcessorUnknownRecord
      raw: string
      title?: string
    }
  | {
      status: "completed"
      input: ProcessorUnknownRecord
      output: string
      title: string
      metadata: ProcessorUnknownRecord
      time: {
        start: number
        end: number
      }
    }
  | {
      status: "error"
      input: ProcessorUnknownRecord
      error: string
      title?: string
      metadata?: ProcessorUnknownRecord
      time: {
        start: number
        end: number
      }
    }

export interface ProcessorStreamToolPart {
  id: string
  itemID: string
  type: "tool"
  contentIndex: number
  callID: string
  tool: string
  state: ProcessorStreamToolState
  metadata?: ProcessorUnknownRecord
}

export type ProcessorStreamSessionPart =
  | ProcessorStreamTextPart
  | ProcessorStreamReasoningPart
  | ProcessorStreamFilePart
  | ProcessorStreamProcessorPart
  | ProcessorStreamMentionPart
  | ProcessorStreamToolPart

export type ProcessorStreamEvent =
  | TranscriptEventDraft
  | {
      type: "executor.compacted"
      harness: string
      firstKeptEntryId: string | null
      summary: string
      retainedContext: string
      checkpoint?: RunnerHarnessCheckpoint
      beforeTurn?: true
    }
  | {
      type: "executor.compaction_failed"
      harness: string
      reason: string
      beforeTurn: true
    }
  | {
      type: "processor_response.finished"
      completedAt: number
    }

interface ProcessorPendingToolPart {
  part: ProcessorStreamToolPart
  startedAt: number
}

interface ProcessorPendingBufferedAssistantText {
  text: string
  mode: "probing"
  role?: Extract<PartRole, "answer" | "step">
  metadata?: ProcessorUnknownRecord
}

export interface ProcessorTranscriptItemState {
  itemID: ItemID
  itemType: ItemType
  itemIndex: number
  role: ItemRole
  nextPartOrder: number
}

export interface ProcessorTranscriptPartState {
  partID: PartID
  partType: PartType
  role: PartRole
  contentIndex: number
  started: boolean
  completed: boolean
  fields: Map<TranscriptPartFieldName, string>
  blocks: CompletedBlockBuffer
  blockCount: number
}

export interface ProcessorActiveAssistantItem {
  itemID: string
  parentID: string
  createdAt: number
  partsByIndex: Map<number, ProcessorStreamSessionPart>
  contentIndexAliases: Map<string, number>
  pendingBufferedAssistantText: Map<
    number,
    ProcessorPendingBufferedAssistantText
  >
  latestMessagePayload?: ProcessorUnknownRecord | undefined
  finalInfoEmitted: boolean
}

export interface ProcessorTurnStreamState {
  turnID: string
  messageCount: number
  partCount: number
  transcriptTurnStarted: boolean
  transcriptTurnCompleted: boolean
  transcriptNextItemIndex: number
  transcriptItemsByItemID: Map<string, ProcessorTranscriptItemState>
  transcriptPartsByPartID: Map<string, ProcessorTranscriptPartState>
  currentTurnThreadPrompt?: ProcessorThreadPrompt | undefined
  currentTurnPromptParts?: readonly ProcessorUserMessagePart[] | undefined
  lastItemID?: string | undefined
  lastUserItemID?: string | undefined
  pendingThreadPrompt?: ProcessorThreadPrompt | undefined
  pendingPromptParts?: readonly ProcessorUserMessagePart[] | undefined
  currentAssistant?: ProcessorActiveAssistantItem | undefined
  pendingToolParts: Map<string, ProcessorPendingToolPart>
  toolPartMetadataByToolName: Map<string, ProcessorToolPartMetadata>
}

export interface ProcessorHarnessModelDescriptor {
  readonly processorExecutionCommit?: ProcessorExecutionCommit
  readonly provider: string
  readonly id: string
  readonly reasoning: boolean
  readonly contextWindow: number
  readonly maxTokens?: number
}

export interface ProcessorHarnessToolDefinition {
  readonly name: string
  readonly label?: string
  readonly description?: string
  readonly parameters?: ProcessorUnknownRecord
  readonly exposure?: ProcessorToolDescriptor["exposure"]
  readonly execute?: (...input: any[]) => ProcessorPlainValue
}

export type ProcessorSettlementOptions = Omit<
  ProcessorRunResult,
  "summary" | "settlement" | "schemaVersion" | "evidenceRefs"
> & {
  readonly evidenceRefs?: ReadonlyArray<ProcessorEvidenceRef>
}

interface ProcessorToolPlaceExecResult {
  exitCode: number | null
  stdout: string
  stderr: string
  sessionId?: number
  running?: boolean
}

interface ProcessorToolPlaceStatResult {
  type: "file" | "directory" | "symlink" | "other"
  size?: number
  mtimeMs?: number
}

export interface ProcessorToolPlace {
  exec(input: {
    command: string
    cwd?: string
    shell?: string
    login?: boolean
    env?: Record<string, string>
    timeoutMs?: number
    yieldTimeMs?: number
    maxOutputTokens?: number
  }): Promise<ProcessorToolPlaceExecResult>
  writeStdin(input: {
    sessionId: number
    chars?: string
    yieldTimeMs?: number
    maxOutputTokens?: number
  }): Promise<ProcessorToolPlaceExecResult>
  readFile(input: { path: string; encoding?: "utf8" }): Promise<string>
  writeFile(input: {
    path: string
    content: string
    encoding?: "utf8"
  }): Promise<void>
  stat(input: { path: string }): Promise<ProcessorToolPlaceStatResult>
  readdir(input: { path: string }): Promise<string[]>
  mkdir(input: { path: string; recursive?: boolean }): Promise<void>
  rm(input: {
    path: string
    recursive?: boolean
    force?: boolean
  }): Promise<void>
  exists(input: { path: string }): Promise<boolean>
}

export interface ProcessorToolInvocationContext {
  parentToolCallId?: string
  abort: AbortSignal
  toolCallId: string
  withToolCallId?: (toolCallId: string) => ProcessorToolInvocationContext
  runId?: string
  taskId?: string
  attemptId?: string
  threadId?: string
  processorSessionId?: string
  spaceSlug?: string
  chatJid?: string
  workspacePrimaryDir?: string
  mountedPaths?: ProcessorToolMountedPath[]
  hostHomeDirectory?: string
  sandboxHomeDirectory?: string
  place?: ProcessorToolPlace
}

interface ProcessorToolMountedPath {
  hostPath: string
  targetPath: string
  readonly: boolean
  source?: string
}

export interface ProcessorToolPermissionRequest {
  permission: string
  patterns: string[]
  scope?: string | undefined
  metadata?: ProcessorUnknownRecord | undefined
}

export interface ProcessorToolPreflightContext {
  runId?: string
  threadId?: string
  processorSessionId?: string
  spaceSlug: string
  chatJid: string
  mountedPaths?: ProcessorToolMountedPath[] | undefined
  hostHomeDirectory?: string | undefined
  sandboxHomeDirectory?: string | undefined
}

export type ProcessorToolPreflightResult<Args = ProcessorUnknownRecord> =
  | {
      action: "continue"
      args: Args
      permissionRequests: ProcessorToolPermissionRequest[]
    }
  | {
      action: "deny"
      message: string
    }

export type ProcessorToolParseSuccess<TArgs> = {
  success: true
  data: TArgs
}

export type ProcessorToolParseFailure = {
  success: false
  issues: string[]
}

export type ProcessorToolParseResult<TArgs> =
  | ProcessorToolParseSuccess<TArgs>
  | ProcessorToolParseFailure

export interface ProcessorToolInputSchema<TArgs = ProcessorUnknownRecord> {
  jsonSchema: ProcessorUnknownRecord
  parse(input: ProcessorPlainValue): ProcessorToolParseResult<TArgs>
}

export interface ProcessorToolOutputSchema<TResult = ProcessorPlainValue> {
  jsonSchema: ProcessorUnknownRecord
  parse(input: ProcessorPlainValue): ProcessorToolParseResult<TResult>
}

export type ProcessorToolEffects = "read_only" | "mutating"

type ProcessorToolFilesystemAccessHint = {
  kind: "fs"
  mode: "read" | "write"
  arg: string
  pathKind?: "file" | "directory"
}

type ProcessorToolShellAccessHint = {
  kind: "shell"
  arg: string
}

export type ProcessorToolAccessHint =
  | ProcessorToolFilesystemAccessHint
  | ProcessorToolShellAccessHint

export interface ProcessorToolDefinition<
  Args = ProcessorUnknownRecord,
  Result = unknown,
  SchemaDefinition extends EffectSchema.Top | undefined = EffectSchema.Top,
> {
  kind: "outer_processor_tool"
  name: string
  description: string
  displayName?: string
  toolUi?: ToolUiDescriptorMetadata
  schema?: SchemaDefinition | undefined
  inputSchema: ProcessorToolInputSchema<Args>
  outputSchema?: ProcessorToolOutputSchema<Result> | undefined
  effects?: ProcessorToolEffects | undefined
  internal?: true | undefined
  web?: true | undefined
  consequence?: CallableConsequence | undefined
  accessHints?: ProcessorToolAccessHint[] | undefined
  preflight?(
    args: Args,
    context: ProcessorToolPreflightContext,
  ):
    | ProcessorToolPreflightResult<Args>
    | Promise<ProcessorToolPreflightResult<Args>>
  execute(args: Args, context: ProcessorToolInvocationContext): Promise<Result>
}

export interface ProcessorLlmSessionInput {
  readonly workspace: {
    readonly primaryDir: string
    readonly processorDir: string
  }
  readonly system: string
  readonly model: string
  readonly thinking: string | null
  readonly speed: string | null
  readonly maxTokens?: number
  readonly log: (message: string) => void
}

export interface ProcessorLlmTurnInput {
  readonly prompt: string
  readonly maxTokens?: number
  readonly signal: AbortSignal
}

export interface ProcessorLlmSession {
  turn(input: ProcessorLlmTurnInput): Promise<string>
  ended(): boolean
  close(): Promise<void>
}

export interface ProcessorMessageFile {
  readonly path: string
  readonly mediaType: string
  readonly name: string
  readonly sourcePath?: string
}
