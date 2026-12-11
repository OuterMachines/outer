import type { RuntimePackProvisionTarget } from "@outer/services/runtime-executable"
import { Context, Data, Effect, Layer } from "effect"
import {
  RuntimePackRepository,
  RuntimePackRepositoryError,
} from "#outer/runtime-packs/repository"
import {
  RuntimePackError,
  RuntimePackService,
} from "#outer/runtime-packs/service"

type RuntimePackConsumerLifecycleApi = {
  readonly closeCells: (input: {
    readonly selectedComputerId: string
    readonly resolutionSetFingerprints: ReadonlyArray<string>
    readonly reason: string
  }) => Effect.Effect<void>
  readonly drain: (input: {
    readonly selectedComputerId: string
    readonly resolutionSetFingerprint: string
    readonly reason: string
  }) => Effect.Effect<void, RuntimePackConsumerLifecycleError>
  readonly reap: (input: {
    readonly selectedComputerId: string
    readonly resolutionSetFingerprint: string
    readonly reason: string
  }) => Effect.Effect<void, RuntimePackConsumerLifecycleError>
}

export class RuntimePackConsumerLifecycle extends Context.Service<
  RuntimePackConsumerLifecycle,
  RuntimePackConsumerLifecycleApi
>()("@outer/distro/RuntimePackConsumerLifecycle") {}

export class RuntimePackConsumerLifecycleError extends Data.TaggedError(
  "RuntimePackConsumerLifecycleError",
)<{ readonly message: string; readonly cause?: unknown }> {}

type RuntimePackLifecycleServiceApi = {
  readonly reportDrift: (input: {
    readonly selectedComputerId: string
    readonly resolutionSetFingerprint: string
    readonly severity: "benign" | "security"
    readonly reason: string
    readonly revision: number
    readonly observedAt: string
  }) => Effect.Effect<void, RuntimePackLifecycleError>
  readonly collectGarbage: (input: {
    readonly selectedComputerId: string
    readonly hostTarget: RuntimePackProvisionTarget
    readonly retainPrevious: number
  }) => Effect.Effect<
    ReadonlyArray<`sha256:${string}`>,
    RuntimePackLifecycleError
  >
}

export class RuntimePackLifecycleService extends Context.Service<
  RuntimePackLifecycleService,
  RuntimePackLifecycleServiceApi
>()("@outer/distro/RuntimePackLifecycleService") {}

export class RuntimePackLifecycleError extends Data.TaggedError(
  "RuntimePackLifecycleError",
)<{
  readonly code: "storage_failed" | "consumer_failed" | "gc_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

function lifecycleError(
  code: RuntimePackLifecycleError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackLifecycleError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function repositoryFailure(error: RuntimePackRepositoryError) {
  return lifecycleError("storage_failed", error.message, error)
}

export function runtimePackLifecycleServiceLayer() {
  return Layer.effect(
    RuntimePackLifecycleService,
    Effect.gen(function* () {
      const repository = yield* RuntimePackRepository
      const consumers = yield* RuntimePackConsumerLifecycle
      const managedStore = yield* RuntimePackService

      return RuntimePackLifecycleService.of({
        reportDrift: (input) =>
          input.severity === "benign"
            ? repository
                .setResolutionSetState({
                  resolutionSetFingerprint: input.resolutionSetFingerprint,
                  state: "draining",
                })
                .pipe(
                  Effect.mapError(repositoryFailure),
                  Effect.andThen(
                    consumers
                      .drain(input)
                      .pipe(
                        Effect.mapError((cause) =>
                          lifecycleError(
                            "consumer_failed",
                            cause.message,
                            cause,
                          ),
                        ),
                      ),
                  ),
                )
            : repository
                .revoke({
                  revocationId: `runtime-pack-resolution:${input.resolutionSetFingerprint}:${input.revision}`,
                  scopeKind: "resolution-set",
                  scopeRef: input.resolutionSetFingerprint,
                  revision: input.revision,
                  reason: input.reason,
                  securityCritical: true,
                  createdAt: input.observedAt,
                })
                .pipe(
                  Effect.mapError(repositoryFailure),
                  Effect.andThen(
                    consumers
                      .reap(input)
                      .pipe(
                        Effect.mapError((cause) =>
                          lifecycleError(
                            "consumer_failed",
                            cause.message,
                            cause,
                          ),
                        ),
                      ),
                  ),
                ),
        collectGarbage: (input) =>
          repository
            .withSupplyMutation(
              managedStore
                .retireOtherTargets({ hostTarget: input.hostTarget })
                .pipe(
                  Effect.andThen(
                    repository
                      .managedGcRoots(input.selectedComputerId)
                      .pipe(Effect.mapError(repositoryFailure)),
                  ),
                  Effect.flatMap((protectedContentAddresses) =>
                    managedStore.collectGarbage({
                      retainPrevious: input.retainPrevious,
                      protectedContentAddresses,
                    }),
                  ),
                ),
            )
            .pipe(
              Effect.mapError((cause) =>
                cause instanceof RuntimePackLifecycleError
                  ? cause
                  : lifecycleError(
                      "gc_failed",
                      cause instanceof RuntimePackError
                        ? cause.message
                        : "Runtime-pack garbage collection failed.",
                      cause,
                    ),
              ),
            ),
      })
    }),
  )
}
