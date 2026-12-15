import {
  ProgramActivitySchema,
  type ProgramActivity,
} from "@outer/gate/contracts/program-activity"
import type { Attempt } from "@outer/gate/contracts/invocation"
import { ModelJsonObjectSchema } from "@outer/gate/contracts/model"
import {
  type TaskEvidenceRef,
  type TaskRecord,
  type TaskView,
} from "@outer/gate/contracts/task"
import type { SettlementFailureClass } from "@outer/settlement"
import { settlementDiagnostic } from "#outer/task/invocation/scheduler-internal/settlement-diagnostic"
import {
  Clock,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import {
  ConversationReader,
  journalEntryEvidenceRef,
} from "#outer/conversation/conversation-reader"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import type { ConversationToolCall } from "#outer/conversation/conversation-values"
import { sha256Hex } from "#outer/crypto/hash"
import { redactBoundaryRecord } from "#outer/redaction/shared"
import { TaskService, type TaskServiceFailure } from "#outer/roots/service"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { TaskCommandService } from "#outer/task/commands/service"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ExecutionCoreCommit } from "#outer/execution-core/ports"
import { record } from "#outer/execution-core/record"
import {
  SchedulerPersistenceError,
  type TaskShellError,
} from "#outer/task/errors"
import { toolFrameResultShapeSummary as toolFrameResultSummary } from "#outer/task/invocation/scheduler-internal/coerce"
import {
  type AdmittedAttemptProviderResult,
  admitAttemptProviderResult,
} from "#outer/task/invocation/scheduler-programs/provider-dispatch"
import * as Crypto from "@outer/utils/crypto"

const INLINE_BASE64_RUN = /[A-Za-z0-9+/]{4096,}={0,2}/gu

function withoutInlineBase64(text: string) {
  return text.replace(
    INLINE_BASE64_RUN,
    (run) => `[${run.length} characters of base64 not kept]`,
  )
}

function bodyCounts(text: string, kept: string) {
  const byteLength = new TextEncoder().encode(text).byteLength
  const lineCount = text.length === 0 ? 0 : text.split("\n").length
  return {
    byteLength,
    lineCount,
    recordedByteLength: new TextEncoder().encode(kept).byteLength,
    recordedLineCount: kept.length === 0 ? 0 : kept.split("\n").length,
    truncated: kept !== text,
  }
}

const HarnessToolTimeSchema = Schema.Struct({
  start: Schema.Finite,
  end: Schema.Finite,
})
const HarnessToolPartSchema = Schema.Struct({
  type: Schema.Literal("part.completed"),
  final: Schema.Struct({ type: Schema.Literal("tool") }),
})
const HarnessCompletedToolPartSchema = Schema.Struct({
  type: Schema.Literal("part.completed"),
  final: Schema.Struct({
    type: Schema.Literal("tool"),
    callID: Schema.NonEmptyString,
    tool: Schema.NonEmptyString,
    state: Schema.Union([
      Schema.Struct({
        status: Schema.Literal("completed"),
        input: Schema.optional(Schema.Unknown),
        output: Schema.String,
        time: Schema.optional(HarnessToolTimeSchema),
      }),
      Schema.Struct({
        status: Schema.Literal("error"),
        input: Schema.optional(Schema.Unknown),
        error: Schema.String,
        time: Schema.optional(HarnessToolTimeSchema),
      }),
    ]),
  }),
})
const decodeProgramActivity = Schema.decodeUnknownOption(ProgramActivitySchema)
const decodeProgramEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        content: Schema.Tuple([
          Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
        ]),
      }),
      Schema.Struct({
        status: Schema.Literal("success"),
        value: Schema.Struct({
          content: Schema.Tuple([
            Schema.Struct({ text: Schema.Struct({ text: Schema.String }) }),
          ]),
        }),
      }),
    ]),
  ),
)

function programResultText(output: string) {
  if (!output.startsWith("{")) return output
  const envelope = Option.getOrUndefined(decodeProgramEnvelope(output))
  if (!envelope) return undefined
  return "content" in envelope
    ? envelope.content[0].text
    : envelope.value.content[0].text.text
}

function activityForCall(
  input: AttemptConversationHarnessToolCallInput,
  name: string,
  output: string,
) {
  if (name !== "program_run" && name !== "program_resume") return undefined
  const text = programResultText(output)
  if (!text) return undefined
  const header = /^status: ([a-z_]+)\nexecution_id: ([^\r\n ]+)(?:\n|$)/u.exec(
    text,
  )
  const activity = header?.[2]
    ? input.programActivity.get(header[2] + "/" + header[1])
    : undefined
  return activity && activity.status === header?.[1] ? activity : undefined
}
const isHarnessToolPart = Schema.is(HarnessToolPartSchema)
const decodeHarnessCompletedToolPart = Schema.decodeUnknownOption(
  HarnessCompletedToolPartSchema,
)
const decodeHarnessToolInput = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown),
)

export type AttemptConversationTaskThreadInput = {
  readonly task: Pick<TaskRecord, "taskId" | "rootRef">
  readonly operation: string
}

export type AttemptConversationHarnessToolCallInput = {
  readonly programActivity: ReadonlyMap<string, ProgramActivity>
  readonly attempt: Pick<Attempt, "taskId" | "attemptId">
  readonly turnIndex: number
  readonly streamEvent: unknown
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
}

export type HarnessToolCallSeen = {
  readonly name: string
  readonly start: number
  readonly end: number
  readonly toolCallId: string
  readonly failed: boolean
  readonly hostCrossing: ConversationToolCall["hostCrossing"]
  readonly evidenceRef: Option.Option<TaskEvidenceRef>
}

function seenCall(
  call: HarnessToolCallSeen,
): Option.Option<HarnessToolCallSeen> {
  return Option.some(call)
}

export type AttemptConversationEvidenceProgramApi = {
  readonly requireTaskThreadForTask: (
    input: AttemptConversationTaskThreadInput,
  ) => Effect.Effect<
    TaskView["rootRef"]["taskId"],
    SchedulerPersistenceError | TaskServiceFailure
  >
  readonly recordHarnessToolCall: (
    input: AttemptConversationHarnessToolCallInput,
  ) => Effect.Effect<
    Option.Option<HarnessToolCallSeen>,
    SchedulerPersistenceError
  >
  readonly failedBoundaryResult: (
    attempt: Pick<Attempt, "taskId" | "attemptId">,
    summary: string,
    failureClass?: SettlementFailureClass,
  ) => Effect.Effect<AdmittedAttemptProviderResult, TaskShellError>
}

const BOUNDARY_FAILURE_CODES = {
  authority_denied: "authority_boundary_failed",
  budget_exhausted: "budget_boundary_failed",
  provider_transient: "provider_boundary_failed",
  provider_permanent: "provider_boundary_failed",
  infrastructure_failure: "infrastructure_boundary_failed",
  gate_failed: "gate_boundary_failed",
  start_failed: "start_boundary_failed",
  unsafe: "unsafe_boundary_failed",
  program_failed: "program_boundary_failed",
} as const satisfies Record<SettlementFailureClass, string>

const makeAttemptConversationEvidenceProgram: Effect.Effect<
  AttemptConversationEvidenceProgramApi,
  never,
  | Crypto.Crypto
  | ConversationJournal
  | ConversationReader
  | ExecutionCoreCommit
  | SqliteGatewayDatabase
  | TaskCommandService
  | TaskService
> = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto
  const conversation = yield* ConversationJournal
  const conversations = yield* ConversationReader
  const taskTrees = yield* TaskService
  const coreCommit = yield* ExecutionCoreCommit
  const coreDatabase = yield* SqliteGatewayDatabase
  const whileLive = <A>(
    attempt: Pick<Attempt, "taskId" | "attemptId">,
    write: Effect.Effect<A, SchedulerPersistenceError>,
    dropped: Effect.Effect<A, SchedulerPersistenceError>,
  ): Effect.Effect<A, SchedulerPersistenceError> =>
    record({
      taskId: attempt.taskId,
      attemptId: attempt.attemptId,
      append: write,
    }).pipe(
      Effect.provideService(ExecutionCoreCommit, coreCommit),
      Effect.provideService(SqliteGatewayDatabase, coreDatabase),
      Effect.mapError((cause) =>
        cause instanceof SchedulerPersistenceError
          ? cause
          : new SchedulerPersistenceError({
              message: `Attempt ${attempt.attemptId}'s record could not be committed.`,
              module: "task.scheduler",
              cause,
            }),
      ),
      Effect.flatMap((recorded) =>
        recorded.kind === "recorded" ? Effect.succeed(recorded.value) : dropped,
      ),
    )

  const requireTaskThreadForTask = (
    input: AttemptConversationTaskThreadInput,
  ) =>
    Effect.gen(function* () {
      const rootId = input.task.rootRef.taskId
      yield* taskTrees.requireRootOwnerBinding(rootId)
      const root = yield* taskTrees.getRootClosure(rootId)
      const held = yield* cachedTaskRow(coreDatabase, input.task.taskId).pipe(
        Effect.mapError(
          (cause) =>
            new SchedulerPersistenceError({
              message: `Task "${input.task.taskId}" is unreadable for ${input.operation}.`,
              module: "task.scheduler",
              cause,
            }),
        ),
      )
      if (Option.isSome(root) && held?.row.rootId === rootId) return rootId
      return yield* Effect.fail(
        new SchedulerPersistenceError({
          message: `Task "${input.task.taskId}" is not attached to a root Task for ${input.operation}.`,
          module: "task.scheduler",
          cause: {
            taskId: input.task.taskId,
            operation: input.operation,
          },
        }),
      )
    }).pipe(
      Effect.catchTag("TaskTenancyOwnerFailure", (cause) =>
        Effect.fail(
          new SchedulerPersistenceError({
            message: `Task ${input.task.taskId} has no valid immutable root Task owner for ${input.operation}.`,
            module: "task.scheduler",
            cause,
          }),
        ),
      ),
    )

  const conversationFailure = (message: string) => (cause: unknown) =>
    new SchedulerPersistenceError({
      message,
      module: "task.scheduler",
      cause,
    })

  const recordHarnessToolCall = (
    input: AttemptConversationHarnessToolCallInput,
  ) =>
    !isHarnessToolPart(input.streamEvent)
      ? Effect.succeed(Option.none<HarnessToolCallSeen>())
      : whileLive(
          input.attempt,
          recordHarnessTool(input),
          Effect.succeed(Option.none<HarnessToolCallSeen>()),
        )

  const recordHarnessTool = (input: AttemptConversationHarnessToolCallInput) =>
    Effect.gen(function* () {
      if (!isHarnessToolPart(input.streamEvent))
        return Option.none<HarnessToolCallSeen>()
      const decoded = decodeHarnessCompletedToolPart(input.streamEvent)
      if (Option.isNone(decoded)) {
        yield* Effect.logWarning(
          "A completed harness tool part has no call id, tool name, or settled status, so no tool-call entry records it.",
          {
            taskId: input.attempt.taskId,
            attemptId: input.attempt.attemptId,
          },
        )
        return Option.none<HarnessToolCallSeen>()
      }
      const part = decoded.value.final
      const failed = part.state.status === "error"
      const now = yield* Clock.currentTimeMillis
      const time = part.state.time ?? { start: now, end: now }
      const tool = { name: part.tool, toolCallId: part.callID, ...time }
      const committed = yield* conversations.toolCall({
        taskId: input.attempt.taskId,
        attemptId: input.attempt.attemptId,
        toolCallId: part.callID,
      })
      if (committed !== undefined)
        return seenCall({
          ...tool,
          failed: committed.value.status === "error",
          hostCrossing: committed.value.hostCrossing,
          evidenceRef: Option.none(),
        })
      const brokered = yield* conversations.requestingModelCall({
        taskId: input.attempt.taskId,
        attemptId: input.attempt.attemptId,
        turnIndex: input.turnIndex,
        toolCallId: part.callID,
      })
      if (brokered !== undefined)
        return seenCall({
          ...tool,
          failed,
          hostCrossing: "batched_runtime",
          evidenceRef: Option.none(),
        })
      const output =
        part.state.status === "error" ? part.state.error : part.state.output
      const redacted = yield* redactBoundaryRecord({
        value: {
          input: Option.getOrElse(
            decodeHarnessToolInput(part.state.input),
            () => ({}),
          ),
          output,
          program: activityForCall(input, part.tool, output),
        },
      })
      const recorded = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          input: ModelJsonObjectSchema,
          output: Schema.String,
          program: Schema.optional(Schema.Unknown),
        }),
      )(redacted.value)
      const startedAt = new Date(time.start).toISOString()
      const kept = withoutInlineBase64(recorded.output)
      const outputs = {
        summary: toolFrameResultSummary(recorded.output),
        result: kept,
      }
      const program = Option.getOrUndefined(
        decodeProgramActivity(recorded.program),
      )
      if (program) Object.assign(outputs, { program })
      const entry = yield* conversation.commitToolCall({
        inputs: recorded.input,
        outputs,
        value: {
          taskId: input.attempt.taskId,
          attemptId: input.attempt.attemptId,
          turnIndex: input.turnIndex,
          toolCallId: part.callID,
          name: part.tool,
          address: null,
          declarationSource: "undeclared",
          consequenceClass: "unspecified",
          declaredEffects: "unspecified",
          status: failed ? "error" : "completed",
          disposition: failed ? "failed" : "succeeded",
          startedAt,
          durationMs: Math.max(0, Math.round(time.end - time.start)),
          result: {
            digest: `sha256:${yield* sha256Hex([recorded.output])}`,
            ...bodyCounts(recorded.output, kept),
            recorded: true,
          },
          hostCrossing: "batched_runtime",
          consequenceGate: {
            source: "harness_native_tool",
            toolName: part.tool,
          },
          evidenceRefs: [...input.evidenceRefs],
        },
      })
      return seenCall({
        ...tool,
        failed,
        hostCrossing: "batched_runtime",
        evidenceRef: Option.some(
          journalEntryEvidenceRef({
            taskId: input.attempt.taskId,
            entryId: entry.entryId,
          }),
        ),
      })
    }).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.mapError(
        conversationFailure("The harness tool call could not be recorded."),
      ),
    )

  const failedBoundaryResult = (
    attempt: Pick<Attempt, "taskId" | "attemptId">,
    summary: string,
    failureClass: SettlementFailureClass = "provider_permanent",
  ): Effect.Effect<AdmittedAttemptProviderResult, TaskShellError> =>
    Effect.gen(function* () {
      const code = BOUNDARY_FAILURE_CODES[failureClass]
      yield* Effect.logWarning(summary).pipe(
        Effect.annotateLogs({
          code,
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
        }),
      )
      return yield* admitAttemptProviderResult({
        summary,
        evidenceRefs: [],
        diagnostics: [settlementDiagnostic(code, summary)],
        lifecycle: "terminal" as const,
        terminalOutcome: "failed" as const,
        continuation: null,
        failureClass,
      })
    })

  return {
    requireTaskThreadForTask,
    recordHarnessToolCall,
    failedBoundaryResult,
  }
})

export class AttemptConversationEvidenceProgram extends EffectContext.Service<
  AttemptConversationEvidenceProgram,
  AttemptConversationEvidenceProgramApi
>()("@outer/distro/AttemptConversationEvidenceProgram") {}

export const attemptConversationEvidenceProgramLayer = Layer.effect(
  AttemptConversationEvidenceProgram,
  makeAttemptConversationEvidenceProgram.pipe(
    Effect.map(AttemptConversationEvidenceProgram.of),
  ),
)
