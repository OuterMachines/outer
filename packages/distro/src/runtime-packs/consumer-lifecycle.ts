import { Clock, Effect, Layer } from "effect"
import { ExecutionCellResourcePolicy } from "#outer/execution-cells/resource-policy"
import { runtimePackGrantBrokerLayer } from "#outer/runtime-packs/grant-broker"
import {
  RuntimePackConsumerLifecycle,
  RuntimePackConsumerLifecycleError,
  RuntimePackLifecycleService,
} from "#outer/runtime-packs/lifecycle"
import {
  RuntimePackOperationChildren,
  runtimePackOperationChildrenLayer,
} from "#outer/runtime-packs/operation-children"

export const runtimePackConsumerLifecycleLayer = Layer.effect(
  RuntimePackConsumerLifecycle,
  Effect.gen(function* () {
    const cells = yield* ExecutionCellResourcePolicy
    const children = yield* RuntimePackOperationChildren
    const retire = (input: {
      readonly selectedComputerId: string
      readonly resolutionSetFingerprint: string
      readonly reason: string
      readonly mode: "drain" | "reap"
    }) =>
      Effect.all(
        [
          children.retire(input),
          cells.retire({
            predicate: (descriptor) =>
              (descriptor.runtimePackBindings ?? []).some(
                (binding) =>
                  binding.selectedComputerId === input.selectedComputerId &&
                  binding.resolutionSetFingerprint ===
                    input.resolutionSetFingerprint,
              ),
            mode: input.mode,
            reason: new Error(input.reason),
          }),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(
        Effect.mapError(
          (cause) =>
            new RuntimePackConsumerLifecycleError({
              message: "Runtime-pack consumers could not be retired.",
              cause,
            }),
        ),
      )
    return RuntimePackConsumerLifecycle.of({
      closeCells: (input) =>
        cells
          .invalidate({
            predicate: (descriptor) =>
              (descriptor.runtimePackBindings ?? []).some(
                (binding) =>
                  binding.selectedComputerId === input.selectedComputerId &&
                  input.resolutionSetFingerprints.includes(
                    binding.resolutionSetFingerprint,
                  ),
              ),
            reason: new Error(input.reason),
          })
          .pipe(Effect.asVoid),
      drain: (input) => retire({ ...input, mode: "drain" }),
      reap: (input) => retire({ ...input, mode: "reap" }),
    })
  }),
).pipe(Layer.provideMerge(runtimePackOperationChildrenLayer))

export const runtimePackLifecycleGrantBrokerLayer = Layer.unwrap(
  Effect.gen(function* () {
    const lifecycle = yield* RuntimePackLifecycleService
    return runtimePackGrantBrokerLayer({
      onRealizationFailure: (failure) =>
        Effect.gen(function* () {
          const observedAt = yield* Clock.currentTimeMillis
          yield* lifecycle.reportDrift({
            ...failure,
            revision: Math.max(1, observedAt),
            observedAt: new Date(observedAt).toISOString(),
          })
        }),
    })
  }),
)
