import { PROGRAM_LLM_ADDRESS } from "@outer/gate/contracts/callable-admission"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import {
  type LlmAdmission,
  LlmAdmissionSchema,
  type LlmAdmitRequest,
  type LlmRefusalCode,
  llmRefusalMessage,
} from "@outer/services/model"
import { RunnerRpcRequestPayloadSchemaByMethod } from "@outer/services/sandbox"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Schema } from "effect"
import type { LlmExecution } from "#outer/task/invocation/runtime/llm-execution"
import {
  spaceProcessorSelection,
  taskProcessorAllowance,
} from "#outer/task/core/read-restriction"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"
import type { LiveAttempt } from "#outer/execution-core/live-attempt"

export class LlmAdmissionRefused extends Data.TaggedError(
  "LlmAdmissionRefused",
)<{
  readonly code: LlmRefusalCode
  readonly message: string
}> {}

function refused(code: LlmRefusalCode, message: string) {
  return new LlmAdmissionRefused({
    code,
    message: llmRefusalMessage(code, message),
  })
}

type LlmCatalogModel = {
  readonly processorId: string
  readonly modelId: string
  readonly routeId: string
  readonly accessProviderId: string
  readonly variants: ReadonlyArray<string>
  readonly speedTiers: ReadonlyArray<string>
}

type LlmAttemptExecutor = {
  readonly processorId: string
  readonly modelId: string
  readonly accessProviderId: string
  readonly routeId: string
  readonly thinking: string | null
  readonly speed: string | null
}

function attemptLlmExecutor(
  commit: ProcessorExecutionCommit,
): LlmAttemptExecutor {
  const selection = commit.decision.selection
  const execution = selection.execution
  return {
    processorId: execution.processorId,
    modelId: selection.modelId,
    accessProviderId: execution.modelRouteRef.accessProviderId,
    routeId: execution.modelRouteRef.routeId,
    thinking:
      execution.reasoning.kind === "set" ? execution.reasoning.value : null,
    speed:
      execution.speed.kind === "service_tier"
        ? execution.speed.serviceTierId
        : null,
  }
}

function catalogEntry(
  catalog: ReadonlyArray<LlmCatalogModel>,
  harness: string,
  model: string,
) {
  return catalog.find(
    (candidate) =>
      candidate.processorId === harness && candidate.modelId === model,
  )
}

function admitLlmCall(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly attempt: LlmAttemptExecutor | undefined
  readonly execution: LlmExecution | undefined
  readonly catalog: ReadonlyArray<LlmCatalogModel>
  readonly ceilings: {
    readonly modelTokens?: number
    readonly modelTurns?: number
  }
  readonly request: LlmAdmitRequest
}) {
  return Effect.gen(function* () {
    const own = input.attempt
    const spaceDefault = input.execution?.spaceDefault ?? undefined
    const harness =
      input.request.harness ?? spaceDefault?.harness ?? own?.processorId
    if (harness === undefined)
      return yield* refused(
        "llm_unavailable",
        "This Space has no default harness and model for llm(), so the call must name its harness and model.",
      )
    const selection = yield* spaceProcessorSelection(input.spaceId)
    if (selection !== undefined && !selection.has(harness))
      return yield* refused(
        "llm_executor_not_allowed",
        `This Space does not allow the harness ${harness}.`,
      )
    const allowance = yield* taskProcessorAllowance(input.taskId)
    if (allowance.allowed !== undefined && !allowance.allowed.has(harness))
      return yield* refused(
        "llm_read_restricted",
        `This Task read content from ${allowance.restriction.join(", ")}, whose rules do not allow the harness ${harness}.`,
      )
    if (
      own?.processorId !== harness &&
      !(input.execution?.harnessDefaults ?? []).some(
        (executor) => executor.harness === harness,
      )
    )
      return yield* refused(
        "llm_executor_unreachable",
        `This session was prepared without access to ${harness}.`,
      )
    const harnessDefault =
      spaceDefault?.harness === harness
        ? spaceDefault
        : (input.execution?.harnessDefaults.find(
            (executor) => executor.harness === harness,
          ) ??
          (own?.processorId === harness
            ? {
                harness,
                model: own.modelId,
                thinking: own.thinking,
                speed: own.speed,
              }
            : undefined))
    const model = input.request.model ?? harnessDefault?.model
    if (model === undefined)
      return yield* refused(
        "llm_executor_not_allowed",
        `This Space offers no model on ${harness}.`,
      )
    const ownExecutor =
      own !== undefined && own.processorId === harness && own.modelId === model
        ? own
        : undefined
    const entry = catalogEntry(input.catalog, harness, model)
    if (entry === undefined && ownExecutor === undefined)
      return yield* refused(
        "llm_executor_not_allowed",
        `This Space does not offer the model ${model} on ${harness}.`,
      )
    const defaults =
      ownExecutor ??
      (harnessDefault?.model === model ? harnessDefault : undefined)
    const thinking = input.request.thinking ?? defaults?.thinking ?? null
    if (
      input.request.thinking !== undefined &&
      thinking !== null &&
      (entry === undefined
        ? thinking !== ownExecutor?.thinking
        : !entry.variants.includes(thinking))
    )
      return yield* refused(
        "llm_executor_not_allowed",
        entry === undefined
          ? `${model} on ${harness} is not in this Space's model catalog, so llm() keeps this Attempt's thinking level.`
          : entry.variants.length === 0
            ? `${model} on ${harness} offers no thinking levels.`
            : `${model} on ${harness} offers the thinking levels ${entry.variants.join(", ")}.`,
      )
    const speed =
      input.request.speed === undefined
        ? (defaults?.speed ?? null)
        : input.request.speed === "standard"
          ? null
          : input.request.speed
    if (
      input.request.speed !== undefined &&
      speed !== null &&
      (entry === undefined
        ? speed !== ownExecutor?.speed
        : !entry.speedTiers.includes(speed))
    )
      return yield* refused(
        "llm_executor_not_allowed",
        entry === undefined
          ? `${model} on ${harness} is not in this Space's model catalog, so llm() keeps this Attempt's speed.`
          : `${model} on ${harness} offers no ${speed} speed.`,
      )
    const viaAttempt =
      ownExecutor !== undefined &&
      (entry === undefined ||
        (entry.accessProviderId === ownExecutor.accessProviderId &&
          entry.routeId === ownExecutor.routeId))
    const maxTokens = input.request.maxTokens ?? input.ceilings.modelTokens
    if (
      input.ceilings.modelTokens !== undefined &&
      maxTokens !== undefined &&
      maxTokens > input.ceilings.modelTokens
    )
      return yield* refused(
        "llm_budget_exceeded",
        `This call reserves ${maxTokens} model tokens; the Attempt's budget is ${input.ceilings.modelTokens}.`,
      )
    return yield* Schema.decodeUnknownEffect(LlmAdmissionSchema)({
      harness,
      model,
      thinking,
      speed,
      ...(maxTokens === undefined ? {} : { maxTokens }),
      via: viaAttempt ? "attempt" : "harness",
      egress: null,
    } satisfies LlmAdmission)
  })
}

function llmOffered(input: {
  readonly commit: ProcessorExecutionCommit | undefined
  readonly programOperations: ReadonlyArray<string> | undefined
}) {
  return input.commit === undefined
    ? (input.programOperations ?? []).includes("llm")
    : input.commit.callableRoster.callables.some(
        (callable) => callable.address === PROGRAM_LLM_ADDRESS,
      )
}

function grantBudget(live: LiveAttempt, name: string) {
  return live.grant.budgets.find((budget) => budget.name === name)?.limit
}

function llmContext(context: DistributionRunnerRpcHandlerContext) {
  const live = context.live
  const commit = context.executionCommit
  const llmExecution = context.llmExecution
  const database = context.sqliteGatewayDatabase
  if (!live || !database)
    return Effect.fail(
      refused(
        "llm_unavailable",
        "llm() runs only inside an Attempt the host admitted.",
      ),
    )
  if (!llmOffered({ commit, programOperations: context.programOperations }))
    return Effect.fail(
      refused(
        "llm_unavailable",
        "llm() is off for this Task: its Space's tool list or the Task's creator turned it off.",
      ),
    )
  if (commit === undefined && llmExecution === undefined)
    return Effect.fail(
      refused(
        "llm_unavailable",
        "llm() runs only in an Attempt whose Space lets it reach a harness.",
      ),
    )
  return Effect.succeed({ live, commit, llmExecution, database })
}

export function handleRunnerLlmRpc(
  context: DistributionRunnerRpcHandlerContext,
  payload: Schema.Codec.Encoded<typeof Schema.Unknown>,
) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      RunnerRpcRequestPayloadSchemaByMethod["host.llm.admit"],
      { onExcessProperty: "error" },
    )(payload).pipe(
      Effect.mapError((cause) =>
        refused("llm_failed", `The llm() request is invalid: ${cause.message}`),
      ),
    )
    const bound = yield* llmContext(context)
    const attempt =
      bound.commit === undefined ? undefined : attemptLlmExecutor(bound.commit)
    const catalog =
      context.spaceRuntimeContext?.internalModelCatalog.executionModels.flatMap(
        (entry) => {
          const modelId = entry.modelId ?? entry.nativeModelId
          return modelId === undefined || entry.availability !== "available"
            ? []
            : [
                {
                  processorId: entry.processorId,
                  modelId,
                  routeId: entry.modelRouteRef.routeId,
                  accessProviderId: entry.modelRouteRef.accessProviderId,
                  variants: entry.variants,
                  speedTiers: entry.speedTiers,
                },
              ]
        },
      ) ?? []
    const admitted = yield* admitLlmCall({
      taskId: bound.live.attempt.taskId,
      spaceId: context.space.space.id,
      attempt,
      execution: bound.llmExecution,
      catalog,
      ceilings: {
        modelTokens: grantBudget(bound.live, "modelTokens"),
        modelTurns: grantBudget(bound.live, "modelTurns"),
      },
      request,
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, bound.database),
      Effect.mapError((cause) =>
        cause instanceof LlmAdmissionRefused
          ? cause
          : refused(
              "llm_unavailable",
              `The llm() authority could not be read: ${cause.message}`,
            ),
      ),
    )
    if (admitted.via === "attempt") return admitted
    if (context.llmEgress === undefined)
      return yield* refused(
        "llm_executor_unreachable",
        `This Attempt has no model egress for ${admitted.harness}.`,
      )
    const egress = yield* context.llmEgress.prepare({
      harness: admitted.harness,
      model: admitted.model,
    })
    return { ...admitted, egress }
  })
}
