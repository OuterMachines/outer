import {
  NativeInputAnswerSchema,
  type NativeInputAnswer,
} from "@outer/services/sandbox"
import type { RunnerNativeInputRequest } from "@outer/services/sandbox"
import {
  type LlmAdmission,
  LlmAdmissionSchema,
  type LlmAdmitRequest,
} from "@outer/services/model"
import {
  ProgramReplayResult,
  TaskValueResult,
} from "@outer/services/execution-surface"
import type {
  RunnerHostTaskValuesInvokePayload,
  RunnerHostTaskValuesInvokeResult,
  RunnerHostProgramReplayPayload,
  RunnerHostProgramReplayResult,
  RunnerHostCallableInvokePayload,
  RunnerHostCallableInvokeResult,
  RunnerHostProviderCallPayload,
  RunnerHostProviderCallResult,
  RunnerHostRuntimePackCallPayload,
  RunnerHostOperationResult,
  RunnerHostRuntimePackCallResult,
  RunnerPermissionAuthorizePayload,
  RunnerPermissionAuthorizeResult,
  RunnerToolIntentPayload,
  RunnerToolIntentResult,
  RunnerToolCallHookPayload,
  RunnerToolCallHookResult,
  RunnerHarnessCredentialReadResult,
  RunnerHostSkillsHoldPayload,
  RunnerHostSkillsHoldResult,
  RunnerHostMcpCallPayload,
  RunnerHostMcpCallResult,
  RunnerHostMcpCalled,
  RunnerHostMcpRequestPayload,
  RunnerHostMcpRequestResult,
  RunnerHostMcpListedPayload,
  RunnerHostMcpListedResult,
  RunnerHostMcpSettlePayload,
  RunnerServiceOperationPayload,
  RunnerVoiceCallPayload,
  RunnerVoiceCallResult,
  RunnerPlaceListPayload,
  RunnerPlaceListResult,
  RunnerTurnRequestPayload,
  RunnerTurnRequestResult,
  RunnerCommandPayload,
  RunnerCommandResult,
} from "@outer/services/sandbox"
import {
  RunnerHostCallableInvokeResultSchema,
  RunnerHostOperationResultSchema,
  RunnerHostProviderCallResultSchema,
  decodeRunnerHostRuntimePackOperationResult,
  RunnerPermissionAuthorizeResultSchema,
  RunnerToolIntentResultSchema,
  RunnerToolCallHookResultSchema,
  RunnerHarnessCredentialReadResultSchema,
  RunnerHostSkillsHoldResultSchema,
  RunnerVoiceCallResultSchema,
  RunnerHostMcpCallResultSchema,
  RunnerHostMcpCalledSchema,
  RunnerHostMcpRequestResultSchema,
  RunnerHostMcpListedResultSchema,
  RunnerWithdrawnToolsSchema,
  RunnerChildOutcomeSchema,
  type RunnerJobPayload,
  RunnerJobResultSchema,
  RunnerChildWaitSchema,
  RunnerPlaceListResultSchema,
  RunnerTurnRequestResultSchema,
  RunnerCommandResultSchema,
} from "@outer/services/sandbox/runner"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import {
  type PlaceCallRequest,
  type PlaceCallResult,
  PlaceCallResultSchema,
} from "@outer/services/place"

import { RunnerChannelService } from "#runner-channel"

export interface RunnerHostBridgeApi {
  readonly callRuntimePack: (
    payload: RunnerHostRuntimePackCallPayload,
  ) => Promise<RunnerHostRuntimePackCallResult>
  readonly invokeServiceOperation: (
    payload: RunnerServiceOperationPayload,
  ) => Promise<RunnerHostOperationResult>
  readonly invokeCallable: (
    payload: RunnerHostCallableInvokePayload,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<RunnerHostCallableInvokeResult>
  readonly admitLlm: (
    payload: LlmAdmitRequest,
    context: { readonly signal: AbortSignal },
  ) => Promise<LlmAdmission>
  readonly invokeTaskValue: (
    payload: RunnerHostTaskValuesInvokePayload,
  ) => Promise<RunnerHostTaskValuesInvokeResult>
  readonly invokeProgramReplay: (
    payload: RunnerHostProgramReplayPayload,
  ) => Promise<RunnerHostProgramReplayResult>
  readonly requestNativeInput: (
    payload: RunnerNativeInputRequest,
  ) => Promise<NativeInputAnswer>
  readonly authorizePermission: (
    payload: RunnerPermissionAuthorizePayload,
  ) => Promise<RunnerPermissionAuthorizeResult>
  readonly recordToolIntent: (
    payload: RunnerToolIntentPayload,
  ) => Promise<RunnerToolIntentResult>
  readonly callPlace: (
    payload: PlaceCallRequest,
    options: {
      readonly signal: AbortSignal
      readonly onSetupWait?: (statement: string | null) => void
      readonly outlivesTurn?: boolean
    },
  ) => Promise<PlaceCallResult>
  readonly listPlaces: (
    request?: RunnerPlaceListPayload,
  ) => Promise<RunnerPlaceListResult>
  readonly requestTurn: (
    payload: RunnerTurnRequestPayload,
  ) => Promise<RunnerTurnRequestResult>
  readonly job: (
    payload: RunnerJobPayload,
    signal: AbortSignal,
  ) => Promise<typeof RunnerJobResultSchema.Type>
  readonly withdrawnTools: (
    signal?: AbortSignal,
  ) => Promise<typeof RunnerWithdrawnToolsSchema.Type>
  readonly waitForChild: (
    ids: typeof RunnerChildWaitSchema.Type,
    signal: AbortSignal,
  ) => Promise<typeof RunnerChildOutcomeSchema.Type>
  readonly command: (
    payload: RunnerCommandPayload,
    options: { readonly signal: AbortSignal },
  ) => Promise<RunnerCommandResult>
  readonly toolCallHook: (
    payload: RunnerToolCallHookPayload,
  ) => Promise<RunnerToolCallHookResult>
  readonly readHarnessCredential: () => Promise<RunnerHarnessCredentialReadResult>
  readonly holdSkills: (
    payload: RunnerHostSkillsHoldPayload,
  ) => Promise<RunnerHostSkillsHoldResult>
  readonly voiceCall: (
    payload: RunnerVoiceCallPayload,
  ) => Promise<RunnerVoiceCallResult>
  readonly callProviderOperation: (
    payload: RunnerHostProviderCallPayload,
  ) => Promise<RunnerHostProviderCallResult>
  readonly callMcp: (
    payload: RunnerHostMcpCallPayload,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<RunnerHostMcpCallResult>
  readonly answerMcpRequest: (
    payload: RunnerHostMcpRequestPayload,
  ) => Promise<RunnerHostMcpRequestResult>
  readonly reportMcpTools: (
    payload: RunnerHostMcpListedPayload,
  ) => Promise<RunnerHostMcpListedResult>
  readonly settleMcp: (
    payload: RunnerHostMcpSettlePayload,
  ) => Promise<RunnerHostMcpCalled>
}

export class RunnerHostBridgeService extends EffectContext.Service<
  RunnerHostBridgeService,
  RunnerHostBridgeApi
>()("@outer/invocation-runtime/RunnerHostBridgeService") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const channel = yield* RunnerChannelService
      const invokeHostOperation = (
        method: "host.service-operations.invoke",
        payload: RunnerServiceOperationPayload,
      ) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const response = yield* Effect.tryPromise({
              try: () => channel.callHost(method, payload),
              catch: (cause) => cause,
            })
            return yield* Schema.decodeUnknownEffect(
              RunnerHostOperationResultSchema,
            )(response)
          }),
        )

      const sessionsAsked = new Map<string, Promise<PlaceCallResult>>()

      return RunnerHostBridgeService.of({
        callRuntimePack: (payload) =>
          Effect.gen(function* () {
            const result = yield* Effect.tryPromise({
              try: () => channel.callHost("host.runtime_pack.call", payload),
              catch: (cause) => cause,
            })
            return yield* decodeRunnerHostRuntimePackOperationResult(
              payload.operation,
              result,
            )
          }).pipe(Effect.runPromise),
        invokeServiceOperation: (payload) =>
          invokeHostOperation("host.service-operations.invoke", payload),
        invokeCallable: (payload, options) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const response = yield* Effect.tryPromise(() =>
                channel.callHost("host.callable.invoke", payload, options),
              )
              return yield* Schema.decodeUnknownEffect(
                RunnerHostCallableInvokeResultSchema,
              )(response)
            }),
          ),
        admitLlm: async (payload, context) =>
          Schema.decodeUnknownPromise(LlmAdmissionSchema)(
            await channel.callHost("host.llm.admit", payload, context),
          ),
        invokeTaskValue: async (payload) =>
          Schema.decodeUnknownPromise(TaskValueResult)(
            await channel.callHost("host.task_values.invoke", payload),
          ),
        invokeProgramReplay: async (payload) =>
          Schema.decodeUnknownPromise(ProgramReplayResult)(
            await channel.callHost("host.program_replay.invoke", payload),
          ),
        requestNativeInput: async (payload) =>
          Schema.decodeUnknownPromise(NativeInputAnswerSchema)(
            await channel.callHost("host.native_input.request", payload),
          ),
        authorizePermission: async (payload) =>
          Schema.decodeUnknownPromise(RunnerPermissionAuthorizeResultSchema)(
            await channel.callHost("host.permission.authorize", payload),
          ),
        recordToolIntent: async (payload) =>
          Schema.decodeUnknownPromise(RunnerToolIntentResultSchema)(
            await channel.callHost("host.tool_intent.record", payload),
          ),
        callPlace: (payload, options) => {
          const shared =
            payload.operation.kind === "session" && options === undefined
              ? `${payload.placeId ?? ""}\u0000${payload.context === true ? "context" : "call"}`
              : undefined
          const asked =
            shared === undefined ? undefined : sessionsAsked.get(shared)
          if (asked !== undefined) return asked
          const answered = channel
            .callHost("host.place.call", payload, options)
            .then(Schema.decodeUnknownPromise(PlaceCallResultSchema))
          if (shared === undefined) return answered
          sessionsAsked.set(shared, answered)
          return answered.finally(() => {
            if (sessionsAsked.get(shared) === answered)
              sessionsAsked.delete(shared)
          })
        },
        listPlaces: async (request) =>
          Schema.decodeUnknownPromise(RunnerPlaceListResultSchema)(
            await channel.callHost("host.place.list", request ?? {}),
          ),
        requestTurn: async (payload) =>
          Schema.decodeUnknownPromise(RunnerTurnRequestResultSchema)(
            await channel.callHost("host.turn.request", payload),
          ),
        job: async (payload, signal) =>
          Schema.decodeUnknownPromise(RunnerJobResultSchema, {
            onExcessProperty: "error",
          })(await channel.callHost("host.job.invoke", payload, { signal })),
        withdrawnTools: async (signal) =>
          Schema.decodeUnknownPromise(RunnerWithdrawnToolsSchema)(
            await channel.callHost("host.program.catalog", null, { signal }),
          ),
        waitForChild: async (ids, signal) =>
          Schema.decodeUnknownPromise(RunnerChildOutcomeSchema)(
            await channel.callHost("host.task.wait", ids, { signal }),
          ),
        command: async (payload, options) =>
          Schema.decodeUnknownPromise(RunnerCommandResultSchema)(
            await channel.callHost("host.command", payload, options),
          ),
        toolCallHook: async (payload) =>
          Schema.decodeUnknownPromise(RunnerToolCallHookResultSchema)(
            await channel.callHost("host.tool_call.hook", payload),
          ),
        readHarnessCredential: async () =>
          Schema.decodeUnknownPromise(RunnerHarnessCredentialReadResultSchema)(
            await channel.callHost("host.harness_credential.read", {}),
          ),
        holdSkills: async (payload) =>
          Schema.decodeUnknownPromise(RunnerHostSkillsHoldResultSchema)(
            await channel.callHost("host.skills.hold", payload),
          ),
        voiceCall: async (payload) =>
          Schema.decodeUnknownPromise(RunnerVoiceCallResultSchema)(
            await channel.callHost("host.voice_call", payload),
          ),
        callProviderOperation: async (payload) =>
          Schema.decodeUnknownPromise(RunnerHostProviderCallResultSchema)(
            await channel.callHost("host.provider.call", payload),
          ),
        callMcp: async (payload, options) =>
          Schema.decodeUnknownPromise(RunnerHostMcpCallResultSchema)(
            await channel.callHost("host.mcp.call", payload, options),
          ),
        settleMcp: async (payload) =>
          Schema.decodeUnknownPromise(RunnerHostMcpCalledSchema)(
            await channel.callHost("host.mcp.settle", payload),
          ),
        answerMcpRequest: async (payload) =>
          Schema.decodeUnknownPromise(RunnerHostMcpRequestResultSchema)(
            await channel.callHost("host.mcp.request", payload),
          ),
        reportMcpTools: async (payload) =>
          Schema.decodeUnknownPromise(RunnerHostMcpListedResultSchema)(
            await channel.callHost("host.mcp.listed", payload),
          ),
      })
    }),
  )
}
