import type { SpaceExecutionDefaults } from "@outer/gate/contracts/execution-selection"
import {
  spaceDefaultExecution,
  type HeldExecutionCatalog,
} from "@outer/services/effort/execution-selection"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect, Option, Result, Schema } from "effect"
import { executionDefaultsLimitedTo } from "#outer/spaces/execution-selection-policy"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import type { GatewayRuntimePlan, GatewaySpace } from "@outer/gate"
import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import {
  freezeNativeHarnessHostInputs,
  resolveCommittedProcessorExecution,
} from "#outer/task/invocation/runtime/default-processor-execution"

const NonEmptyString = Schema.NonEmptyString

const LlmExecutorSchema = Schema.Struct({
  harness: NonEmptyString,
  model: NonEmptyString,
  thinking: Schema.NullOr(NonEmptyString),
  speed: Schema.NullOr(NonEmptyString),
})
type LlmExecutor = Schema.Schema.Type<typeof LlmExecutorSchema>

export const LlmExecutionSchema = Schema.Struct({
  spaceDefault: Schema.NullOr(LlmExecutorSchema),
  harnessDefaults: Schema.Array(LlmExecutorSchema),
})
export type LlmExecution = Schema.Schema.Type<typeof LlmExecutionSchema>

export const decodeCommittedLlmExecution = Schema.decodeUnknownOption(
  LlmExecutionSchema,
  { onExcessProperty: "error" },
)

export function llmHarnessesBeyond(
  execution: LlmExecution,
  ownProcessorId: string | undefined,
) {
  return execution.harnessDefaults
    .map((executor) => executor.harness)
    .filter((harness) => harness !== ownProcessorId)
}

function defaultExecutor(input: {
  readonly catalog: HeldExecutionCatalog
  readonly executionDefaults: SpaceExecutionDefaults | undefined
}) {
  return spaceDefaultExecution({
    defaults: input.executionDefaults,
    catalog: input.catalog,
  }).pipe(
    Effect.option,
    Effect.map((chosen) =>
      Option.getOrNull(
        Option.flatMap(chosen, (execution) =>
          Option.fromNullishOr(
            input.catalog.catalog.entries.find(
              (entry) =>
                entry.execution.processorId === execution.processorId &&
                entry.execution.modelRouteRef.accessProviderId ===
                  execution.modelRouteRef.accessProviderId &&
                entry.execution.modelRouteRef.routeId ===
                  execution.modelRouteRef.routeId,
            ),
          ).pipe(
            Option.map(
              (entry): LlmExecutor => ({
                harness: execution.processorId,
                model: entry.modelId,
                thinking:
                  execution.reasoning.kind === "set"
                    ? execution.reasoning.value
                    : null,
                speed:
                  execution.speed.kind === "service_tier"
                    ? execution.speed.serviceTierId
                    : null,
              }),
            ),
          ),
        ),
      ),
    ),
  )
}

export function resolveLlmExecution(input: {
  readonly catalog: HeldExecutionCatalog
  readonly executionDefaults?: SpaceExecutionDefaults
}) {
  return Effect.gen(function* () {
    const catalog = input.catalog
    const selection = input.executionDefaults?.processorSelection
    const harnesses = [
      ...new Set(
        catalog.catalog.entries
          .filter(
            (entry) =>
              entry.eligible &&
              (selection?.mode !== "selected" ||
                selection.processorIds.includes(entry.execution.processorId)),
          )
          .map((entry) => entry.execution.processorId),
      ),
    ].toSorted(compareCanonicalText)
    const spaceDefault = yield* defaultExecutor({
      catalog,
      executionDefaults: input.executionDefaults,
    })
    const harnessDefaults = yield* Effect.forEach(harnesses, (harness) =>
      defaultExecutor({
        catalog,
        executionDefaults: executionDefaultsLimitedTo(input.executionDefaults, [
          harness,
        ]),
      }),
    )
    return yield* Schema.decodeUnknownEffect(LlmExecutionSchema)({
      spaceDefault,
      harnessDefaults: harnessDefaults.filter(
        (executor): executor is LlmExecutor => executor !== null,
      ),
    } satisfies LlmExecution)
  })
}

export function llmHarnessExecutions(input: {
  readonly plan: GatewayRuntimePlan
  readonly space: GatewaySpace
  readonly processors: SpaceRuntimeContext["processors"]
  readonly processorIds: ReadonlyArray<string>
  readonly harnessConfinement: ExecutionConfinementClass | undefined
}) {
  return Effect.forEach(input.processorIds, (processorId) =>
    resolveCommittedProcessorExecution({
      plan: input.plan,
      processorId,
      ...(input.harnessConfinement === undefined
        ? {}
        : { harnessConfinement: input.harnessConfinement }),
    }).pipe(
      Effect.flatMap((processorExecution) =>
        freezeNativeHarnessHostInputs({
          plan: input.plan,
          space: input.space,
          processorExecution,
          processor: input.processors.find(
            (candidate) => candidate.processorId === processorId,
          ),
          nativeTools: [],
        }),
      ),
      Effect.result,
      Effect.flatMap((prepared) =>
        Result.isSuccess(prepared)
          ? Effect.succeed([prepared.success])
          : Effect.logWarning(
              `llm() cannot reach ${processorId} in this Attempt: ${prepared.failure.message}`,
            ).pipe(Effect.as([])),
      ),
    ),
  ).pipe(Effect.map((prepared) => prepared.flat()))
}
