import type { RunnerToolIntentPayload } from "@outer/services/sandbox"
import {
  programToolCallId,
  toolCallPlaceInAttempt,
  toolCallRerunKey,
} from "@outer/services/tool"
import { Effect, Option } from "effect"
import {
  type AttemptToolCall,
  ConversationJournal,
  type ToolCallRun,
} from "#outer/conversation/conversation-journal"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { crashedBefore } from "#outer/execution-core/crash"

const INTERRUPTED_TOOL_CALL_MESSAGE =
  "interrupted: this call was cut off by a crash and may have run; it is not run again. Check whether it took effect before relying on it or asking for it again."

const ALREADY_RAN_TOOL_CALL_MESSAGE =
  "interrupted: this call already ran before a crash; it is not run again."

const UNCOMMITTED_DATABASE_TOOL_MESSAGE =
  "interrupted: this Outer database call did not commit and did not run; it is not run again."

const DIFFERENT_CALL_BEFORE_CRASH_MESSAGE =
  "interrupted: the run a crash cut off made a different call at this point, so what already ran is not known and this run is not continued."

export type KeptRunLookup = (call: {
  readonly taskId: string
  readonly toolCallIds: ReadonlyArray<string>
}) => Effect.Effect<
  Option.Option<{
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number | null
    readonly folder?: string
  }>
>

const PROGRAM_COMMAND_TOOL = "run"
const PROGRAM_BRIDGE_CALL = ":bridge:"

export type CrashedRunCalls = {
  readonly attemptId: string
  readonly calls: ReadonlyMap<string, AttemptToolCall>
}

export function crashedRunCalls(attempt: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const crashed = yield* crashedBefore(attempt)
    if (crashed === null) return null
    const calls = yield* (yield* ConversationJournal).attemptToolCalls({
      taskId: attempt.taskId,
      attemptId: crashed.attemptId,
    })
    const started: CrashedRunCalls = {
      attemptId: crashed.attemptId,
      calls: new Map(
        calls.map((call) => [
          toolCallPlaceInAttempt({
            toolCallId: call.toolCallId,
            attemptId: crashed.attemptId,
          }),
          call,
        ]),
      ),
    }
    return started
  })
}

export function startedBeforeCrash(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly request: RunnerToolIntentPayload
  readonly crashedRun: CrashedRunCalls | null
}) {
  return Effect.gen(function* () {
    const earlier = input.crashedRun?.calls.get(
      toolCallPlaceInAttempt({
        toolCallId: input.request.toolCallId,
        attemptId: input.attemptId,
      }),
    )
    if (input.crashedRun === null || earlier === undefined) return undefined
    const reader = yield* Effect.serviceOption(ConversationReader)
    const recorded = Option.isNone(reader)
      ? undefined
      : yield* reader.value.toolCall({
          taskId: input.taskId,
          attemptId: input.crashedRun.attemptId,
          toolCallId: earlier.toolCallId,
        })
    if (recorded?.value.consequenceGate.source === "outer_database_tool")
      return undefined
    if (
      earlier.toolName !== input.request.toolName ||
      earlier.inputDigest !== input.request.inputDigest
    )
      return DIFFERENT_CALL_BEFORE_CRASH_MESSAGE
    return earlier.ran
      ? ALREADY_RAN_TOOL_CALL_MESSAGE
      : INTERRUPTED_TOOL_CALL_MESSAGE
  })
}

function madeDifferentCall(run: ToolCallRun) {
  return Effect.gen(function* () {
    const calls = yield* (yield* ConversationJournal).attemptToolCalls(run)
    const key = toolCallRerunKey(run.toolCallId)
    return calls.some(
      (call) =>
        toolCallRerunKey(call.toolCallId) === key &&
        (call.toolName !== run.toolName ||
          call.inputDigest !== run.inputDigest),
    )
  })
}

function keptOrRefused<E, R>(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly request: RunnerToolIntentPayload
  readonly crashedRun: Effect.Effect<CrashedRunCalls | null, E, R>
  readonly keptRun: KeptRunLookup | undefined
  readonly message: string
}) {
  return Effect.gen(function* () {
    const refused = {
      disposition: "interrupted" as const,
      message: input.message,
    }
    const ownCall = programToolCallId(input.attemptId)
    if (
      input.keptRun === undefined ||
      input.request.toolName !== PROGRAM_COMMAND_TOOL ||
      !input.request.toolCallId.startsWith(
        `${ownCall}${PROGRAM_BRIDGE_CALL}`,
      ) ||
      (input.message !== ALREADY_RAN_TOOL_CALL_MESSAGE &&
        input.message !== INTERRUPTED_TOOL_CALL_MESSAGE)
    )
      return refused
    const crashed = yield* input.crashedRun
    const kept = yield* input.keptRun({
      taskId: input.taskId,
      toolCallIds: [
        input.request.toolCallId,
        ...(crashed === null
          ? []
          : [
              `${programToolCallId(crashed.attemptId)}${input.request.toolCallId.slice(ownCall.length)}`,
            ]),
      ],
    })
    return Option.isSome(kept)
      ? {
          disposition: "kept" as const,
          kept: kept.value,
          message: input.message,
        }
      : refused
  })
}

export function recordRunnerToolIntent<E, R>(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly request: RunnerToolIntentPayload
  readonly place?: {
    readonly placeId: string
    readonly computerId: string
  }
  readonly crashedRun: Effect.Effect<CrashedRunCalls | null, E, R>
}) {
  return Effect.gen(function* () {
    const conversation = yield* ConversationJournal
    const { phase, ...call } = input.request
    const run = {
      taskId: input.taskId,
      attemptId: input.attemptId,
      ...call,
      ...(input.place === undefined ? {} : { place: input.place }),
    }
    if (phase === "result") {
      yield* conversation.endToolCall(run)
      return { disposition: "recorded" as const }
    }
    const refusedByCrash = yield* startedBeforeCrash({
      taskId: input.taskId,
      attemptId: input.attemptId,
      request: input.request,
      crashedRun: yield* input.crashedRun,
    })
    if (refusedByCrash !== undefined)
      return { disposition: "interrupted" as const, message: refusedByCrash }
    return yield* beginRecordedToolCall(run)
  })
}

export function recordProgramToolIntent<E, R>(
  input: Parameters<typeof recordRunnerToolIntent<E, R>>[0] & {
    readonly keptRun: KeptRunLookup | undefined
  },
) {
  return Effect.gen(function* () {
    const begun = yield* recordRunnerToolIntent(input)
    if (begun.disposition === "recorded" || begun.message === undefined)
      return begun
    return yield* keptOrRefused({
      taskId: input.taskId,
      attemptId: input.attemptId,
      request: input.request,
      crashedRun: input.crashedRun,
      keptRun: input.keptRun,
      message: begun.message,
    })
  })
}

export function beginRecordedToolCall(run: ToolCallRun) {
  return Effect.gen(function* () {
    const conversation = yield* ConversationJournal
    const begun = yield* conversation.beginToolCall(run)
    if (begun !== "recorded") {
      const reader = yield* Effect.serviceOption(ConversationReader)
      const recorded = Option.isNone(reader)
        ? undefined
        : yield* reader.value.toolCall(run)
      if (recorded?.value.consequenceGate.source === "outer_database_tool")
        return { disposition: "recorded" as const }
      if (yield* madeDifferentCall(run))
        return {
          disposition: "interrupted" as const,
          message: DIFFERENT_CALL_BEFORE_CRASH_MESSAGE,
        }
    }
    return begun === "recorded"
      ? { disposition: "recorded" as const }
      : {
          disposition: "interrupted" as const,
          message:
            begun === "database_cut_off"
              ? UNCOMMITTED_DATABASE_TOOL_MESSAGE
              : begun === "cut_off"
                ? INTERRUPTED_TOOL_CALL_MESSAGE
                : ALREADY_RAN_TOOL_CALL_MESSAGE,
        }
  })
}
