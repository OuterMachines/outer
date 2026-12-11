import type {
  RuntimePackEnvironment,
  RuntimePackProvision,
} from "@outer/services/runtime-executable"
import { RuntimeExecutableTargetArtifacts } from "@outer/services/runtime-executable"
import {
  ExecutionSurfaceRuntimePackAvailabilityListSchema,
  type ExecutionSurfaceRuntimePackAvailability,
} from "@outer/gate/contracts"
import {
  RuntimePackRequirementProjectionSchema,
  type RuntimePackProductStatus,
} from "@outer/gate/contracts/runtime-packs"
import { validateRuntimePackProvision } from "@outer/services/runtime-executable"
import {
  Cause,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  loadedPluginCopies,
  LoadedPlugins,
  LoadedPluginsBinding,
  LoadedPluginsSnapshot,
} from "#outer/plugins/loaded-plugins-service"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { installedRuntimePackPlugins } from "#outer/runtime-packs/installed-provision-sources"
import {
  prepareRuntimePackComposition,
  RuntimePackOperationAuthority,
  type RuntimePackOperationAuthorityApi,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import type { RuntimePackProvisionSource } from "#outer/runtime-packs/provision-admission"
import { hostRuntimePackProvisionSources } from "#outer/runtime-packs/provision-sources"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"

export class RuntimePackSurfaceAvailabilityError extends Data.TaggedError(
  "RuntimePackSurfaceAvailabilityError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export type RuntimePackSurfaceAvailabilityApi = {
  readonly observe: (input: {
    readonly selectedComputerId: string
  }) => Effect.Effect<
    ReadonlyArray<ExecutionSurfaceRuntimePackAvailability>,
    RuntimePackSurfaceAvailabilityError
  >
}

export class RuntimePackSurfaceAvailability extends Context.Service<
  RuntimePackSurfaceAvailability,
  RuntimePackSurfaceAvailabilityApi
>()("@outer/distro/RuntimePackSurfaceAvailability") {}

function availabilityKey(value: ExecutionSurfaceRuntimePackAvailability) {
  return `${value.packId}\0${value.version ?? ""}\0${value.mode ?? ""}\0${value.state}`
}

function fetchedAtLaunch(
  status: RuntimePackProductStatus,
  provision: RuntimePackProvision,
): "acquisition_required" | "acquiring" | null {
  if (status.resolution !== null || provision.managedTargets.length === 0)
    return null
  if (status.state === "acquiring" || status.state === "acquisition_required")
    return status.state
  return status.state === "unavailable" && status.diagnostic?.retryable === true
    ? "acquisition_required"
    : null
}

function observeRuntimePackSurfaceAvailability(input: {
  readonly selectedComputerId: string
  readonly environment: RuntimePackEnvironment
  readonly sources: ReadonlyArray<RuntimePackProvisionSource>
  readonly project: RuntimePackOperationAuthorityApi["project"]
}) {
  return Effect.gen(function* () {
    const availability = yield* Effect.forEach(
      input.sources,
      (source) =>
        Effect.gen(function* () {
          const provision = yield* validateRuntimePackProvision(
            source.provision,
          )
          const entrypoints = [
            ...new Set([
              ...provision.managedTargets.flatMap((target) =>
                target.entrypoints.map(({ name }) => name),
              ),
              ...provision.ambientWitnesses.flatMap(
                (witness) => witness.requiredEntrypoints,
              ),
            ]),
          ].sort()
          return yield* Effect.forEach(
            entrypoints,
            (entrypoint) =>
              Effect.gen(function* () {
                const requirement = yield* Schema.decodeUnknownEffect(
                  RuntimePackRequirementProjectionSchema,
                )({
                  packId: provision.packId,
                  versionRange: `^${provision.version}`,
                  entrypoint,
                })
                const unavailable: ExecutionSurfaceRuntimePackAvailability = {
                  packId: requirement.packId,
                  version: null,
                  mode: null,
                  state: provision.revoked ? "revoked" : "unavailable",
                }
                if (provision.revoked) return unavailable
                return yield* input
                  .project({
                    capability:
                      source.sourceKind === "product"
                        ? { kind: "product", bindingId: requirement.packId }
                        : { kind: "plugin", pluginId: source.providerId },
                    capabilityLabel: requirement.packId,
                    selectedComputerId: input.selectedComputerId,
                    requirement,
                    environment: input.environment,
                    action: "inspect",
                  })
                  .pipe(
                    Effect.map(
                      (status): ExecutionSurfaceRuntimePackAvailability => {
                        if (
                          status.selectedComputerId !==
                            input.selectedComputerId ||
                          status.requirement.packId !== requirement.packId ||
                          status.requirement.entrypoint !== entrypoint ||
                          (status.resolution !== null &&
                            (status.resolution.packId !== requirement.packId ||
                              status.resolution.version !== provision.version))
                        )
                          return unavailable
                        const fetched = fetchedAtLaunch(status, provision)
                        return fetched === null
                          ? {
                              packId: requirement.packId,
                              version: status.resolution?.version ?? null,
                              mode: status.resolution?.mode ?? null,
                              state: status.state,
                            }
                          : {
                              packId: requirement.packId,
                              version: provision.version,
                              mode: null,
                              state: fetched,
                            }
                      },
                    ),
                    Effect.catch(() => Effect.succeed(unavailable)),
                  )
              }),
            { concurrency: 1 },
          )
        }),
      { concurrency: 1 },
    )
    const unique = new Map(
      availability.flat().map((value) => [availabilityKey(value), value]),
    )
    return yield* Schema.decodeUnknownEffect(
      ExecutionSurfaceRuntimePackAvailabilityListSchema,
      { onExcessProperty: "error" },
    )(
      [...unique.values()].sort((left, right) => {
        const leftKey = availabilityKey(left)
        const rightKey = availabilityKey(right)
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
      }),
    )
  }).pipe(
    Effect.mapError(
      (cause) =>
        new RuntimePackSurfaceAvailabilityError({
          message: "Selected-computer runtime-pack availability is invalid.",
          cause,
        }),
    ),
  )
}

export const runtimePackSurfaceAvailabilityLayer = Layer.effect(
  RuntimePackSurfaceAvailability,
  Effect.gen(function* () {
    const bundledArtifacts = yield* Effect.serviceOption(
      RuntimeExecutableTargetArtifacts,
    )
    const distribution = yield* ProductDistributionService
    const authority = yield* RuntimePackOperationAuthority
    const repository = yield* RuntimePackRepository
    const loadedSnapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
    const loadedBinding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const layerScope = yield* Effect.scope
    const held = yield* Ref.make<
      | {
          readonly from: string
          readonly available: ReadonlyArray<ExecutionSurfaceRuntimePackAvailability>
        }
      | undefined
    >(undefined)
    const observing = yield* Ref.make(
      new Map<
        string,
        Deferred.Deferred<
          ReadonlyArray<ExecutionSurfaceRuntimePackAvailability>,
          RuntimePackSurfaceAvailabilityError
        >
      >(),
    )
    const unavailable = (cause: unknown) =>
      cause instanceof RuntimePackSurfaceAvailabilityError
        ? cause
        : new RuntimePackSurfaceAvailabilityError({
            message:
              "Current selected-computer runtime-pack supply is unavailable.",
            cause,
          })
    const withServices = <A, E>(
      effect: Effect.Effect<A, E, FileSystem | Path>,
    ) =>
      effect.pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Option.isSome(loadedSnapshot)
          ? Effect.provideService(LoadedPluginsSnapshot, loadedSnapshot.value)
          : (provided) => provided,
        Option.isSome(loadedBinding)
          ? Effect.provideService(LoadedPluginsBinding, loadedBinding.value)
          : (provided) => provided,
        bundledArtifacts._tag === "Some"
          ? Effect.provideService(
              RuntimeExecutableTargetArtifacts,
              bundledArtifacts.value,
            )
          : (provided) => provided,
      )
    const measure = (input: {
      readonly selectedComputerId: string
      readonly from: string
      readonly machineLocal: Effect.Success<
        ReturnType<typeof hostRuntimePackProvisionSources>
      >
    }) =>
      Effect.gen(function* () {
        const { sources } = yield* prepareRuntimePackComposition({
          distribution,
          plugins: yield* installedRuntimePackPlugins(),
          machineLocal: input.machineLocal,
        })
        const unsettled = yield* Ref.make(false)
        const available = yield* observeRuntimePackSurfaceAvailability({
          selectedComputerId: input.selectedComputerId,
          environment: yield* runtimePackHostEnvironment,
          sources,
          project: (request) =>
            authority.project(request).pipe(
              Effect.tap((status) =>
                status.state === "acquisition_required" ||
                status.state === "acquiring"
                  ? Ref.set(unsettled, true)
                  : Effect.void,
              ),
              Effect.tapError(() => Ref.set(unsettled, true)),
            ),
        })
        yield* Ref.set(
          held,
          (yield* Ref.get(unsettled))
            ? undefined
            : { from: input.from, available },
        )
        return available
      })
    const observe: RuntimePackSurfaceAvailabilityApi["observe"] = (input) =>
      withServices(
        Effect.gen(function* () {
          const machineLocal = yield* hostRuntimePackProvisionSources()
          const from = JSON.stringify([
            input.selectedComputerId,
            (yield* loadedPluginCopies).map((plugin) => plugin.pluginKey),
            machineLocal.map((source) => [
              source.sourceId,
              source.artifactFingerprint,
            ]),
            yield* repository.managedRealizationRevision,
          ])
          const kept = yield* Ref.get(held)
          if (kept?.from === from) return kept.available
          const mine = yield* Deferred.make<
            ReadonlyArray<ExecutionSurfaceRuntimePackAvailability>,
            RuntimePackSurfaceAvailabilityError
          >()
          const current = yield* Ref.modify(observing, (running) => {
            const known = running.get(from)
            if (known !== undefined) return [known, running] as const
            const next = new Map(running)
            next.set(from, mine)
            return [mine, next] as const
          })
          if (current === mine)
            yield* measure({
              selectedComputerId: input.selectedComputerId,
              from,
              machineLocal,
            }).pipe(
              Effect.mapError(unavailable),
              Effect.exit,
              Effect.flatMap((exit) =>
                Ref.update(observing, (running) => {
                  const next = new Map(running)
                  next.delete(from)
                  return next
                }).pipe(Effect.andThen(Deferred.done(mine, exit))),
              ),
              Effect.forkIn(layerScope),
            )
          return yield* Deferred.await(current)
        }),
      ).pipe(Effect.mapError(unavailable))
    if (Option.isSome(localComputer) && Option.isSome(loaded))
      yield* Stream.concat(
        Stream.succeed(undefined),
        Stream.merge(
          loaded.value.changes.pipe(Stream.map(() => undefined)),
          repository.managedRealizationChanges.pipe(
            Stream.map(() => undefined),
          ),
        ),
      ).pipe(
        Stream.buffer({ capacity: 1, strategy: "sliding" }),
        Stream.runForEach(() =>
          localComputer.value.current().pipe(
            Effect.flatMap(({ computerId }) =>
              observe({ selectedComputerId: computerId }),
            ),
            Effect.exit,
            Effect.flatMap((exit) =>
              Exit.isFailure(exit)
                ? Cause.hasInterruptsOnly(exit.cause)
                  ? Effect.interrupt
                  : Effect.logDebug(
                      "This computer's runtime-pack supply could not be observed ahead of the next placement; that placement observes it.",
                      { code: "runtime_pack_supply_ahead_failed" },
                    )
                : Effect.void,
            ),
          ),
        ),
        afterGatewayStarted,
        Effect.forkIn(layerScope),
      )
    return RuntimePackSurfaceAvailability.of({ observe })
  }),
)
