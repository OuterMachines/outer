import type { ProgramActivity } from "@outer/gate/contracts/program-activity"
import type { ConversationHarnessHead } from "#outer/conversation/conversation-values"
import type { HarnessApproval } from "@outer/gate/contracts/space-place-permission"
import { ExecutionCoreCommit } from "#outer/execution-core/ports"
import {
  failedToStart,
  START_FAILED,
  startFailureSummary,
} from "#outer/execution-host/place-start"
import { RESUME_REFUSED } from "#outer/place/resumed-turn"
import { agentCalls, traceAgentTurn } from "#outer/telemetry/agent-trace"
import { RunningToolCalls } from "#outer/conversation/running-tool-calls"
import {
  makeReplyTypingObserver,
  makeReplyTypingPublisher,
} from "#outer/conversation/reply-typing"
import type { HostStopping } from "@outer/invocation-kernel/scheduler/programs/runtime-supervision"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { AttemptProviderResultSchema } from "@outer/invocation-kernel/scheduler/ports/admission"
import { ProcessorAttemptOutputSchema } from "@outer/gate/contracts/invocation"
import {
  PROGRAM_FAILED_DIAGNOSTIC,
  type TaskAttemptMetrics,
  type TaskEvidenceRef,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  CUT_OFF_REPLY_ANSWERED_INPUTS,
  type RunnerAttemptResourceCounters,
  type RunnerError,
  type RunnerEvent,
  type RunnerToolProgramLifecycleFrame,
  runnerStreamEventCrossesToHost,
} from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  ModelEgressSettlementSchema,
  type ModelEgressSettlement,
} from "@outer/services/model"
import {
  Cause,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import { diskIsFull } from "#outer/database/disk-full"
import { holdSettlementOnExternalDependency } from "#outer/task/core/request-wait"
import { turnEndRequestOf } from "#outer/execution-core/turn-end-requests"
import { TaskCommandService } from "#outer/task/commands/service"
import { addTaskTriggers } from "#outer/task/triggers/task-trigger-changes"
import { holdSettlementOnOpenWait } from "#outer/task/triggers/task-wait"
import { RequestTaskService } from "#outer/task/core/request-task"
import {
  usageLimitResetsAfter,
  usageLimitWaitSummary,
  waitForUsageLimitReset,
} from "#outer/task/core/usage-limit-wait"
import type { TaskShellError } from "#outer/task/errors"
import { TaskAttemptRunProfileService } from "#outer/task/invocation/run-profile"
import type { RunnerSpaceProjectionServices } from "#outer/task/invocation/runtime/runner-rpc-context"
import {
  runnerErrorFromUnknown,
  type HarnessSession,
  type HarnessTurnContent,
} from "#outer/task/invocation/harness-sessions"
import type { LiveAttempt } from "#outer/execution-core/live-attempt"
import {
  mergeEvidenceRefs,
  normalizeModelOutputEvidenceRefs,
} from "#outer/task/invocation/scheduler-internal/evidence-refs"
import {
  AttemptConversationEvidenceProgram,
  type HarnessToolCallSeen,
} from "#outer/task/invocation/scheduler-programs/conversation-evidence"
import { runtimeBoundaryFailure } from "#outer/task/invocation/scheduler-internal/runtime-boundary-failure"
import type { AttemptProviderResult } from "#outer/task/invocation/scheduler-programs/provider-dispatch"
import {
  credentialLostMidTurnSummary,
  SIGN_IN_UNREADABLE,
} from "#outer/model-egress/credential-unreadable"
import { BUDGET_USED_UP } from "#outer/model-egress/budget-refusal"
import {
  EXECUTOR_MCP_TOOLS_LEARNED,
  failedTransiently,
} from "@outer/processor/executor"
import { classifySchedulerFailure } from "@outer/settlement"
import { failedProgramDiagnostics } from "#outer/task/core/program-words"
import { settlementDiagnostic } from "#outer/task/invocation/scheduler-internal/settlement-diagnostic"
import {
  attemptTextRepairs,
  type AttemptTextRepairs,
  forgetAttemptTextRepairs,
  noteAttemptTextRepaired,
} from "#outer/task/invocation/attempt-text-repairs"
import { ToolProgramLifecycleRepository } from "#outer/task/invocation/tool-program-lifecycle-repository"
import { ToolProgramLifecycleMaintenanceService } from "#outer/task/invocation/tool-program-lifecycle-maintenance"
import { reconcileToolProgramsAfterRunnerExit } from "#outer/task/invocation/tool-program-runner-exit-reconciliation"
import { ToolProgramLiveHostControlService } from "#outer/task/invocation/tool-program-host-control"
import { ToolProgramRunnerLifecycleService } from "#outer/task/invocation/tool-program-runner-lifecycle"
import { type RunnerToolProgramHostControl } from "#outer/task/invocation/runtime/place-runner-service"
import { TaskQueryService } from "#outer/task/queries/service"
import { withPromotedStoredValues } from "#outer/task/core/stored-value-references"
import { Journal } from "#outer/journal/journal-service"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import {
  decodeHarnessCompaction,
  recordHarnessHead,
} from "#outer/execution-core/harness-context"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import * as Crypto from "@outer/utils/crypto"

const GAVE_UP_TRANSIENTLY = classifySchedulerFailure({
  kind: "provider_failure",
  retryable: true,
})

const PROGRAM_FAILED = classifySchedulerFailure({ kind: "program_failure" })

type HarnessTurnInput = {
  readonly task: TaskView
  readonly session: HarnessSession
  readonly approval: Effect.Effect<HarnessApproval | undefined> | undefined
  readonly live: LiveAttempt
  readonly deadlineAt: string | null
  readonly cancellationRef: string
  readonly prepare: Effect.Effect<HarnessTurnContent, TaskShellError>
  readonly unshown: Effect.Effect<void>
  readonly replyHandedOn: (
    answered: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  readonly resume: boolean
  readonly compactFirst: CompactionOnReturn | undefined
  readonly program?: import("@outer/invocation-runtime-protocol").RunnerExecutorProgram
  readonly opened: Effect.Effect<void>
}

type CompactionOnReturn = {
  readonly attemptId: string
  readonly inputTokens: number
  readonly threshold: number
  readonly cacheRanOutAt: string
}

const CompactionBeforeTurnFailedSchema = Schema.Struct({
  type: Schema.Literal("executor.compaction_failed"),
  harness: Schema.String,
  reason: Schema.String,
  beforeTurn: Schema.Literal(true),
})
const decodeCompactionBeforeTurnFailed = Schema.decodeUnknownOption(
  CompactionBeforeTurnFailedSchema,
)

function beforeTurn(event: unknown) {
  return Predicate.hasProperty(event, "beforeTurn") && event.beforeTurn === true
}

type HarnessTurnsApi = {
  readonly run: (
    input: HarnessTurnInput,
  ) => Effect.Effect<AttemptProviderResult, TaskShellError, HostStopping>
}

export class HarnessTurns extends Context.Service<
  HarnessTurns,
  HarnessTurnsApi
>()("@outer/distro/HarnessTurns") {}

function observedTokens(
  settlement: Option.Option<ModelEgressSettlement>,
  count: "cacheReadTokens" | "cacheWriteTokens" | "reasoningTokens",
) {
  return Option.isNone(settlement)
    ? 0
    : settlement.value.calls.reduce(
        (total, call) => total + (call.usage?.[count] ?? 0),
        0,
      )
}

function toolMetrics(input: {
  readonly seen: ReadonlyMap<string, HarnessToolCallSeen>
  readonly unfinished: ReadonlyArray<string>
}): TaskAttemptMetrics["tools"] {
  const finished = [...input.seen.values()]
  const count = (matches: (call: HarnessToolCallSeen) => boolean) =>
    finished.filter(matches).length
  return {
    requested: new Set([...input.seen.keys(), ...input.unfinished]).size,
    completed: count((call) => !call.failed),
    failed: count((call) => call.failed),
    syncKernel: count((call) => call.hostCrossing === "sync_kernel"),
    batchedRuntime: count((call) => call.hostCrossing === "batched_runtime"),
  }
}

function metricsWithUsage(input: {
  readonly metrics: TaskAttemptMetrics
  readonly usage: RunnerAttemptResourceCounters | undefined
  readonly egress: Option.Option<ModelEgressSettlement>
  readonly tools: TaskAttemptMetrics["tools"]
}): TaskAttemptMetrics {
  if (!input.usage) return { ...input.metrics, tools: input.tools }
  return {
    ...input.metrics,
    model: {
      ...input.metrics.model,
      cacheReadTokens: Math.max(
        input.metrics.model.cacheReadTokens,
        observedTokens(input.egress, "cacheReadTokens"),
      ),
      cacheWriteTokens: Math.max(
        input.metrics.model.cacheWriteTokens,
        observedTokens(input.egress, "cacheWriteTokens"),
      ),
      reasoningTokens: Math.max(
        input.metrics.model.reasoningTokens,
        observedTokens(input.egress, "reasoningTokens"),
      ),
      turns: Math.max(input.metrics.model.turns, input.usage.modelTurns),
      providerAttempts: Math.max(
        input.metrics.model.providerAttempts ?? 0,
        input.usage.modelProviderAttempts ?? 0,
      ),
      inputTokens: Math.max(
        input.metrics.model.inputTokens,
        input.usage.inputTokens,
      ),
      outputTokens: Math.max(
        input.metrics.model.outputTokens,
        input.usage.outputTokens,
      ),
      totalTokens: Math.max(
        input.metrics.model.totalTokens,
        input.usage.modelTokens,
      ),
    },
    tools: input.tools,
    time: {
      ...input.metrics.time,
      durationMs: Math.max(
        input.metrics.time.durationMs ?? 0,
        input.usage.wallClockMs,
      ),
    },
  }
}

const TEXT_REPAIR_SENTENCES = {
  harness: {
    one: "A broken character in what the harness sent was replaced with U+FFFD: it was half of a UTF-16 surrogate pair, which is not valid Unicode.",
    many: (characters: number) =>
      `Broken characters in what the harness sent were replaced with U+FFFD ${characters} times, counted each time the harness sent the text: each was half of a UTF-16 surrogate pair, which is not valid Unicode.`,
  },
  api: {
    one: "A broken character in an Outer API call the agent made was replaced with U+FFFD: it was half of a UTF-16 surrogate pair, which is not valid Unicode.",
    many: (characters: number) =>
      `Broken characters in Outer API calls the agent made were replaced with U+FFFD ${characters} times: each was half of a UTF-16 surrogate pair, which is not valid Unicode.`,
  },
  plugin: {
    one: "A broken character in what a plugin answered was replaced with U+FFFD: it was half of a UTF-16 surrogate pair, which is not valid Unicode.",
    many: (characters: number) =>
      `Broken characters in what plugins answered were replaced with U+FFFD ${characters} times: each was half of a UTF-16 surrogate pair, which is not valid Unicode.`,
  },
} as const

function textRepairDiagnostics(repairs: AttemptTextRepairs) {
  return (["harness", "api", "plugin"] as const).flatMap((origin) => {
    const characters = repairs[origin]
    if (characters === 0) return []
    const sentences = TEXT_REPAIR_SENTENCES[origin]
    return [
      settlementDiagnostic(
        "text_repaired",
        characters === 1 ? sentences.one : sentences.many(characters),
      ),
    ]
  })
}

export const harnessTurnsLayer = Layer.effect(
  HarnessTurns,
  Effect.gen(function* () {
    const publishTyping = yield* makeReplyTypingPublisher
    const runningToolCalls = yield* RunningToolCalls
    const runnerPlace = yield* Effect.context<
      Crypto.Crypto | RunnerSpaceProjectionServices
    >()
    const database = yield* SqliteGatewayDatabase
    const coreCommit = yield* ExecutionCoreCommit
    const journal = yield* Journal
    const crypto = yield* Crypto.Crypto
    const promotionContext =
      yield* Effect.context<
        Exclude<
          Effect.Services<ReturnType<typeof withPromotedStoredValues>>,
          Journal | SqliteGatewayDatabase
        >
      >()
    const storedValues = (yield* Effect.serviceOption(
      SpaceFolderRuntimeService,
    )).pipe(Option.map((folders) => folders.taskValues))
    const taskQueries = yield* TaskQueryService
    const conversationEvidence = yield* AttemptConversationEvidenceProgram
    const conversation = yield* ConversationJournal
    const requestTasks = yield* Effect.serviceOption(RequestTaskService)
    const taskCommands = yield* Effect.serviceOption(TaskCommandService)
    const runProfile = yield* TaskAttemptRunProfileService
    const toolProgramLifecycle = yield* ToolProgramRunnerLifecycleService
    const toolProgramLifecycleRepository = yield* ToolProgramLifecycleRepository
    const toolProgramLifecycleMaintenance =
      yield* ToolProgramLifecycleMaintenanceService
    const toolProgramLiveHostControl = yield* ToolProgramLiveHostControlService
    const nowIso = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )

    const run = (input: HarnessTurnInput) =>
      Effect.gen(function* () {
        const attempt = input.live.attempt
        const trace = yield* agentCalls
        const typing = makeReplyTypingObserver({
          taskId: input.task.taskId,
          attemptId: attempt.attemptId,
          publish: publishTyping,
        })
        let hostControl: RunnerToolProgramHostControl | undefined
        let collectedEvidenceRefs: ReadonlyArray<TaskEvidenceRef> = []
        const toolCallsSeen = new Map<string, HarnessToolCallSeen>()
        let toolCallsUnfinished: ReadonlyArray<string> = []
        const programActivity = new Map<string, ProgramActivity>()
        const lifecycleFrame = (
          frame: RunnerToolProgramLifecycleFrame,
        ): RunnerToolProgramLifecycleFrame => {
          if (
            frame.kind !== "opened" &&
            frame.kind !== "paused" &&
            frame.kind !== "terminal"
          )
            return frame
          const { activity, ...update } = frame
          if (
            activity &&
            activity.executionId === frame.executionId &&
            frame.owner.taskId === attempt.taskId &&
            frame.owner.attemptId === attempt.attemptId &&
            activity.status ===
              (frame.kind === "opened"
                ? "running"
                : frame.kind === "paused"
                  ? "paused"
                  : frame.status)
          ) {
            const key = frame.executionId + "/" + activity.status
            if (programActivity.size >= 64 && !programActivity.has(key)) {
              const first = programActivity.keys().next()
              if (!first.done) programActivity.delete(first.value)
            }
            programActivity.set(key, activity)
          }
          return update
        }
        const onEvent = (
          event: RunnerEvent,
        ): Effect.Effect<void, RunnerError> => {
          if (event.type === "runner.tool_program.lifecycle") {
            const frame = lifecycleFrame(event.frame)
            const applyLifecycle =
              (event.frame.kind === "paused" ||
                event.frame.kind === "terminal") &&
              event.frame.publicTraceRef
                ? toolProgramLifecycleMaintenance
                    .deliverPublicTraceFrame(frame)
                    .pipe(Effect.mapError(runnerErrorFromUnknown))
                : toolProgramLifecycle
                    .apply(frame)
                    .pipe(Effect.mapError(runnerErrorFromUnknown))
            return applyLifecycle.pipe(
              Effect.flatMap(() =>
                event.frame.kind === "host_resolution_requested" &&
                hostControl !== undefined &&
                toolProgramLiveHostControl.register
                  ? toolProgramLiveHostControl.register({
                      owner: event.frame.owner,
                      control: hostControl,
                    })
                  : Effect.void,
              ),
              Effect.mapError((error) =>
                runnerProtocolError({
                  code: "invalid_envelope",
                  message: error.message,
                  fatal: true,
                  retryable: false,
                }),
              ),
              Effect.provideService(Crypto.Crypto, crypto),
            )
          }
          if (
            event.type !== "runner.stream" ||
            !runnerStreamEventCrossesToHost(event.event)
          )
            return Effect.void
          const compactionFailed = decodeCompactionBeforeTurnFailed(event.event)
          if (Option.isSome(compactionFailed))
            return Effect.logWarning(
              "A long conversation's harness could not compact its session before a turn that arrived after its prompt cache ran out; the turn went on in the session as it was.",
              {
                code: "conversation_compaction_failed",
                on: "return",
                taskId: attempt.taskId,
                attemptId: attempt.attemptId,
                harness: compactionFailed.value.harness,
                reason: compactionFailed.value.reason,
                inputTokens: input.compactFirst?.inputTokens,
                threshold: input.compactFirst?.threshold,
                cacheRanOutAt: input.compactFirst?.cacheRanOutAt,
                compactedAfter: input.compactFirst?.attemptId,
              },
            )
          const compacted = decodeHarnessCompaction(event.event)
          if (Option.isSome(compacted)) {
            const head: ConversationHarnessHead = {
              taskId: attempt.taskId,
              attemptId: attempt.attemptId,
              harness: compacted.value.harness,
              summary: compacted.value.summary,
              firstKeptEntryId: compacted.value.firstKeptEntryId,
              retainedContext: compacted.value.retainedContext,
            }
            if (compacted.value.checkpoint !== undefined)
              Object.assign(head, { checkpoint: compacted.value.checkpoint })
            return recordHarnessHead(head).pipe(
              Effect.tap(() =>
                beforeTurn(event.event) && input.compactFirst !== undefined
                  ? Effect.logInfo(
                      "A long conversation's turn arrived after its prompt cache ran out, so its harness compacted its own session first and the turn went on in the shorter session.",
                      {
                        code: "conversation_compacted_between_turns",
                        on: "return",
                        taskId: attempt.taskId,
                        attemptId: attempt.attemptId,
                        harness: compacted.value.harness,
                        inputTokens: input.compactFirst.inputTokens,
                        threshold: input.compactFirst.threshold,
                        cacheRanOutAt: input.compactFirst.cacheRanOutAt,
                        compactedAfter: input.compactFirst.attemptId,
                      },
                    )
                  : Effect.void,
              ),
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(ExecutionCoreCommit, coreCommit),
              Effect.provideService(ConversationJournal, conversation),
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.asVoid,
              Effect.mapError(runnerErrorFromUnknown),
            )
          }
          return conversationEvidence
            .recordHarnessToolCall({
              programActivity,
              attempt,
              turnIndex: 0,
              streamEvent: event.event,
              evidenceRefs: [],
            })
            .pipe(
              Effect.tap(() => typing.harness(event.event)),
              Effect.tap(() =>
                runningToolCalls.observe({
                  taskId: input.task.taskId,
                  attemptId: attempt.attemptId,
                  event: event.event,
                }),
              ),
              Effect.tap((seen) =>
                Effect.sync(() => {
                  if (Option.isNone(seen)) return
                  if (!toolCallsSeen.has(seen.value.toolCallId))
                    trace?.tool(seen.value)
                  toolCallsSeen.set(seen.value.toolCallId, seen.value)
                  if (Option.isSome(seen.value.evidenceRef))
                    collectedEvidenceRefs = mergeEvidenceRefs(
                      collectedEvidenceRefs,
                      [seen.value.evidenceRef.value],
                    )
                }),
              ),
              Effect.asVoid,
              Effect.mapError(runnerErrorFromUnknown),
            )
        }
        const metrics = yield* runProfile.emptyMetrics({
          startedAt: input.live.attempt.startedAt,
        })
        const ran = yield* input.session
          .turn({
            live: input.live,
            deadlineAt: input.deadlineAt,
            cancellationRef: input.cancellationRef,
            task: input.task,
            prepare: input.prepare.pipe(
              Effect.mapError(runnerErrorFromUnknown),
            ),
            unshown: input.unshown,
            resume: input.resume,
            compactFirst: input.compactFirst !== undefined,
            program: input.program,
            approval: input.approval,
            opened: input.opened,
            onEvent,
            onToolProgramHostControl: (control) =>
              Effect.sync(() => {
                hostControl = control
              }),
            onTextRepaired: (characters) =>
              noteAttemptTextRepaired(attempt.attemptId, "harness", characters),
          })
          .pipe(
            Effect.tapCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning(
                    "A harness session could not complete its turn.",
                    {
                      taskId: input.task.taskId,
                      attemptId: attempt.attemptId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
            Effect.onExit(() =>
              Effect.gen(function* () {
                yield* reconcileToolProgramsAfterRunnerExit({
                  repository: toolProgramLifecycleRepository,
                  ownerAddress: [
                    "runner",
                    input.task.taskId,
                    attempt.attemptId,
                  ].join(":"),
                  nowMs: yield* Clock.currentTimeMillis,
                })
              }).pipe(Effect.ignore),
            ),
            Effect.ensuring(
              runningToolCalls
                .endAttempt({
                  taskId: input.task.taskId,
                  attemptId: attempt.attemptId,
                })
                .pipe(
                  Effect.tap((left) =>
                    Effect.sync(() => {
                      toolCallsUnfinished = left.map((call) => call.toolCallId)
                    }),
                  ),
                ),
            ),
            Effect.ensuring(
              toolProgramLiveHostControl.unregister
                ? toolProgramLiveHostControl.unregister({
                    taskId: input.task.taskId,
                    attemptId: attempt.attemptId,
                  })
                : Effect.void,
            ),
            Effect.result,
          )
        if (ran._tag === "Failure") {
          if (!failedToStart(ran.failure) || diskIsFull(ran.failure))
            return yield* Effect.fail(ran.failure)
          const summary = startFailureSummary(ran.failure)
          const failed: AttemptProviderResult = {
            summary,
            evidenceRefs: collectedEvidenceRefs,
            diagnostics: [
              settlementDiagnostic("runtime_start_failed", summary),
            ],
            metrics,
            lifecycle: "terminal",
            terminalOutcome: "failed",
            failureClass: START_FAILED,
            continuation: null,
          }
          return failed
        }
        const output = ran.success
        const answered = Schema.decodeUnknownOption(
          Schema.Array(Schema.String),
        )(output.metadata?.[CUT_OFF_REPLY_ANSWERED_INPUTS])
        if (Option.isSome(answered)) yield* input.replyHandedOn(answered.value)
        const egress = Schema.decodeUnknownOption(ModelEgressSettlementSchema)(
          output.metadata?.modelEgressSettlement,
        )
        if (trace && Option.isSome(egress))
          for (const call of egress.value.calls)
            trace.model(call, input.session.modelId)
        if (Option.isSome(egress))
          collectedEvidenceRefs = mergeEvidenceRefs(
            collectedEvidenceRefs,
            egress.value.evidenceRefs,
          )
        const {
          modelEgressSettlement: _modelEgressSettlement,
          [CUT_OFF_REPLY_ANSWERED_INPUTS]: _cutOffReplyAnsweredInputs,
          ...publicMetadata
        } = output.metadata ?? {}
        const turnMetrics = metricsWithUsage({
          metrics,
          usage: output.resourceUsage,
          egress,
          tools: toolMetrics({
            seen: toolCallsSeen,
            unfinished: toolCallsUnfinished,
          }),
        })
        const stopDiagnostics = (output.evidenceProposals ?? []).map(
          (proposal) => settlementDiagnostic("runner_stop", proposal.summary),
        )
        const signInUnreadable = input.session.signInUnreadableInTurn()
        const budgetRefused =
          signInUnreadable === undefined
            ? input.session.budgetRefusedInTurn()
            : undefined
        if (output.processorResult !== undefined) {
          const result = yield* Schema.decodeUnknownEffect(
            ProcessorAttemptOutputSchema,
            { onExcessProperty: "error" },
          )(output.processorResult).pipe(
            Effect.mapError(runnerErrorFromUnknown),
          )
          if (
            (output.status === "success" &&
              (result.settlement.terminalOutcome === "failed" ||
                result.settlement.terminalOutcome === "canceled")) ||
            (output.status !== "success" &&
              result.settlement.terminalOutcome !== "failed" &&
              result.settlement.terminalOutcome !== "canceled")
          )
            return yield* conversationEvidence.failedBoundaryResult(
              attempt,
              "Processor settlement contradicts its execution outcome.",
            )
          const limitResetsAt = usageLimitResetsAfter({
            settlement: result.settlement,
            egress,
            now: yield* nowIso,
          })
          const waitsForLimit =
            limitResetsAt !== undefined && Option.isSome(taskCommands)
          const heldOnDependency =
            limitResetsAt !== undefined && Option.isSome(taskCommands)
              ? yield* waitForUsageLimitReset({
                  attempt,
                  resetsAt: limitResetsAt,
                  addTrigger: (trigger) =>
                    addTaskTriggers({
                      taskId: attempt.taskId,
                      triggers: [trigger],
                    }).pipe(
                      Effect.provideService(
                        TaskCommandService,
                        taskCommands.value,
                      ),
                      Effect.asVoid,
                      Effect.mapError(runnerErrorFromUnknown),
                    ),
                }).pipe(Effect.mapError(runnerErrorFromUnknown))
              : yield* holdSettlementOnExternalDependency({
                  attempt,
                  rootId: input.task.rootRef.taskId,
                  settlement: result.settlement,
                  queries: taskQueries,
                  requests: Option.getOrUndefined(requestTasks),
                })
          const settlement = yield* holdSettlementOnOpenWait({
            taskId: attempt.taskId,
            settlement: heldOnDependency,
            settlesAtTurnEnd: turnEndRequestOf(attempt.attemptId).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.map((request) => request?.settle === true),
              Effect.mapError(runnerErrorFromUnknown),
            ),
            queries: taskQueries,
          })
          const evidenceRefs = mergeEvidenceRefs(
            normalizeModelOutputEvidenceRefs({
              claimedRefs: result.evidenceRefs,
              knownRefs: mergeEvidenceRefs(
                input.task.evidenceRefs,
                collectedEvidenceRefs,
              ),
            }),
            collectedEvidenceRefs,
          )
          const lostSignIn =
            settlement.terminalOutcome === "failed"
              ? signInUnreadable
              : undefined
          const refusedBudget =
            settlement.terminalOutcome === "failed" ? budgetRefused : undefined
          const programDiagnostics =
            settlement.terminalOutcome === "failed"
              ? failedProgramDiagnostics(result.metadata)
              : []
          const programFailed = programDiagnostics.some(
            (diagnostic) => diagnostic.code === PROGRAM_FAILED_DIAGNOSTIC,
          )
          const claimed = {
            ...settlement,
            executorClass: input.session.executorClass,
            summary:
              lostSignIn !== undefined
                ? credentialLostMidTurnSummary(lostSignIn)
                : refusedBudget !== undefined
                  ? refusedBudget.message
                  : limitResetsAt === undefined || !waitsForLimit
                    ? result.summary
                    : usageLimitWaitSummary(limitResetsAt),
            deliverables: result.deliverables,
            metadata: { ...result.metadata, ...publicMetadata },
            evidenceRefs,
            diagnostics:
              lostSignIn === undefined && refusedBudget === undefined
                ? settlement.terminalOutcome === "failed"
                  ? [...stopDiagnostics, ...programDiagnostics]
                  : stopDiagnostics
                : [
                    ...stopDiagnostics,
                    settlementDiagnostic("runtime_failed", result.summary),
                    ...(refusedBudget === undefined
                      ? []
                      : [
                          settlementDiagnostic(
                            refusedBudget.code,
                            refusedBudget.message,
                          ),
                        ]),
                  ],
            metrics: turnMetrics,
          }
          const withBody =
            result.body === undefined
              ? claimed
              : { ...claimed, body: result.body }
          return yield* Schema.decodeUnknownEffect(
            AttemptProviderResultSchema,
            { onExcessProperty: "error" },
          )(
            lostSignIn !== undefined
              ? { ...withBody, failureClass: SIGN_IN_UNREADABLE }
              : refusedBudget !== undefined
                ? { ...withBody, failureClass: BUDGET_USED_UP }
                : settlement.terminalOutcome === "failed" &&
                    failedTransiently(result.metadata)
                  ? { ...withBody, failureClass: GAVE_UP_TRANSIENTLY }
                  : programFailed
                    ? { ...withBody, failureClass: PROGRAM_FAILED }
                    : withBody,
          ).pipe(Effect.mapError(runnerErrorFromUnknown))
        }
        const termination = output.termination
        const summary =
          output.error ??
          output.result ??
          "The harness turn ended without a result."
        const stopReason =
          termination?.kind === "error" ? termination.stopReason : undefined
        const refusal =
          stopReason?.kind === "resume_refused"
            ? RESUME_REFUSED
            : stopReason?.kind === "executor_refused" ||
                (stopReason?.kind === "start_refused" &&
                  stopReason.providerReason === EXECUTOR_MCP_TOOLS_LEARNED)
              ? stopReason.providerReason
              : undefined
        const diagnostics = [
          ...stopDiagnostics,
          settlementDiagnostic(refusal ?? `runtime_${output.status}`, summary),
        ]
        if (termination?.kind === "cancelled")
          return {
            summary,
            evidenceRefs: collectedEvidenceRefs,
            diagnostics,
            metrics: turnMetrics,
            lifecycle: "terminal",
            terminalOutcome: "canceled",
            continuation: null,
          } satisfies AttemptProviderResult
        if (
          termination?.kind === "continuation" &&
          termination.continuation.kind === "await_event"
        )
          return {
            summary,
            evidenceRefs: collectedEvidenceRefs,
            diagnostics,
            metrics: turnMetrics,
            lifecycle: "waiting",
            terminalOutcome: null,
            continuation: {
              kind: termination.continuation.kind,
              correlationRef: termination.continuation.correlationRef,
            },
          } satisfies AttemptProviderResult
        const lostSignIn =
          stopReason?.kind === "start_refused" ? undefined : signInUnreadable
        const refusedBudget =
          stopReason?.kind === "start_refused" ? undefined : budgetRefused
        return {
          summary:
            lostSignIn !== undefined
              ? credentialLostMidTurnSummary(lostSignIn)
              : (refusedBudget?.message ?? summary),
          evidenceRefs: collectedEvidenceRefs,
          diagnostics:
            refusedBudget === undefined
              ? diagnostics
              : [
                  ...diagnostics,
                  settlementDiagnostic(
                    refusedBudget.code,
                    refusedBudget.message,
                  ),
                ],
          metrics: turnMetrics,
          lifecycle: "terminal",
          terminalOutcome: "failed",
          failureClass:
            stopReason?.kind === "start_refused"
              ? START_FAILED
              : lostSignIn !== undefined
                ? SIGN_IN_UNREADABLE
                : refusedBudget !== undefined
                  ? BUDGET_USED_UP
                  : output.status === "retry"
                    ? "provider_transient"
                    : "provider_permanent",
          continuation: null,
        } satisfies AttemptProviderResult
      }).pipe(
        Effect.flatMap((result) =>
          withPromotedStoredValues({
            taskId: input.task.taskId,
            spaceId: input.task.spaceRef.spaceId,
            result,
            values: storedValues,
          }).pipe(
            Effect.provideService(Journal, journal),
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.provide(promotionContext),
          ),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) || diskIsFull(Cause.squash(cause))
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "A harness turn failed at its runtime boundary.",
                {
                  taskId: input.task.taskId,
                  attemptId: input.live.attempt.attemptId,
                  cause: Cause.pretty(cause),
                },
              ).pipe(
                Effect.andThen(
                  Effect.suspend(() => {
                    const failure = runtimeBoundaryFailure({
                      failure: Cause.squash(cause),
                      summary: (message) =>
                        `The harness turn failed: ${message}`,
                    })
                    return conversationEvidence
                      .failedBoundaryResult(
                        input.live.attempt,
                        failure.summary,
                        failure.failureClass,
                      )
                      .pipe(
                        Effect.map((failed) =>
                          failure.diagnostic === undefined
                            ? failed
                            : {
                                ...failed,
                                diagnostics: [
                                  ...(failed.diagnostics ?? []),
                                  failure.diagnostic,
                                ],
                              },
                        ),
                      )
                  }),
                ),
              ),
        ),
        Effect.map((result: AttemptProviderResult) => ({
          ...result,
          executorClass: result.executorClass ?? input.session.executorClass,
          diagnostics: [
            ...(result.diagnostics ?? []),
            ...input.session.diagnostics,
            ...textRepairDiagnostics(
              attemptTextRepairs(input.live.attempt.attemptId),
            ),
          ],
        })),
        Effect.ensuring(forgetAttemptTextRepairs(input.live.attempt.attemptId)),
        Effect.provide(runnerPlace),
        traceAgentTurn({
          taskId: input.task.taskId,
          attemptId: input.live.attempt.attemptId,
          agentId: input.task.executionSelection.selection?.agentId,
          name: input.session.harnessId ?? input.session.processorId,
        }),
      )
    return HarnessTurns.of({ run })
  }),
)
