import { resolveProcessorPlaceRequirements } from "#outer/task/invocation/runtime/processor-discovery"
import { mergeRuntimePackChildEnvironments } from "#outer/task/invocation/runtime/runtime-pack-child-environment-merge"
import {
  selectedSkillRuntimePacks,
  SkillRuntimePackError,
} from "#outer/task/invocation/runtime/skill-runtime-packs"
import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import {
  RuntimePackRequirementPlanSchema,
  type RuntimePackPlaceGuestSupplyTarget,
  type RuntimePackGuestTarget,
  type RuntimePackRequirementPlan,
  RUNTIME_PACK_GUEST_COPY_SCHEMA_VERSION,
  RUNTIME_PACK_REQUIREMENT_PLAN_SCHEMA_VERSION,
  RUNTIME_PACK_GUEST_COPY_ROOTS,
  type RuntimePackGuestCopyRoots,
  runtimePackGuestCopyDirectory,
} from "@outer/gate/contracts/runtime-packs"
import {
  GatewayRuntimePlanContext,
  type RuntimePackGrantOwner,
} from "@outer/gate"
import type { AttemptProviderRef } from "@outer/gate/contracts/invocation"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { FolderSpaceRegistration } from "@outer/gate/contracts/folder-space"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { FolderKindIdSchema } from "@outer/gate/contracts/folder-kind-provider"
import {
  RUNTIME_PACK_ATTEMPT_BINDING_SCHEMA_VERSION,
  type RuntimePackAttemptBinding,
  RuntimePackAttemptBindingSchema,
  type RuntimePackChildEnvironmentDeclarationEntry,
} from "@outer/gate/contracts/runtime-packs"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  PlatformError,
  Result,
  Schema,
  Stream,
} from "effect"
import { RuntimePackAcquisitionService } from "#outer/runtime-packs/acquisition"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { ActiveGatewayPluginRuntimeSourcesRevisionService } from "#outer/plugins/source-revision"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import type {
  RuntimePackPluginCellBrokerApi,
  RuntimePackPluginCellGrant,
} from "#outer/runtime-packs/plugin-cell-broker"
import { RuntimePackPluginCellBrokerError } from "#outer/runtime-packs/plugin-cell-broker"
import { RuntimePackOperationBroker } from "#outer/runtime-packs/operation-broker"
import {
  LoadedPlugins,
  LoadedPluginsBinding,
  LoadedPluginsSnapshot,
} from "#outer/plugins/loaded-plugins-service"
import {
  FolderKindRegistry,
  resolvePreparedFolderKind,
  type FolderKindRegistryApi,
} from "#outer/folders/kind-registry"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { isJoinedPlaceProvider } from "#outer/joined-places/provider"
import {
  spaceVmSetupPluginCandidates,
  pluginVmSetupRunsOnGuest,
  runtimePackHostCopyTarget,
  runtimePackTargetCarriesFiles,
  vmSetupGuestInstallSource,
  type VmSetupPluginCandidate,
} from "#outer/vm-setup/plugin-sources"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import {
  canonicalProcessorSourceArtifactFingerprint,
  findProcessorInSources,
} from "#outer/task/invocation/runtime/processor-discovery"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import type {
  PlaceGuestPackCopiesWhenNeeded,
  PlaceGuestPackCopy,
  PlacePreparationInput,
} from "@outer/services/place"
import { RuntimePackPreparationAuthority } from "#outer/runtime-packs/preparation-authority"
import { Scope } from "effect"
import { suppliedByGuestRuntime } from "#outer/execution-host/attempt-api-client"
import { taskOfPlaceSlot } from "#outer/place/place-slot"
import * as Crypto from "@outer/utils/crypto"

const RUNTIME_PACK_ATTEMPT_GRANT_RECIPE_SCHEMA_VERSION =
  "outer.runtime-pack.attempt-grant-recipe.v1" as const

export class AttemptRuntimePackBindingError extends Data.TaggedError(
  "AttemptRuntimePackBindingError",
)<{
  readonly code:
    | "processor_missing"
    | "source_conflict"
    | "authority_unavailable"
    | "binding_conflict"
    | "convergence_failed"
    | "release_failed"
    | "unsupported_supply"
  readonly message: string
  readonly cause?: unknown
}> {}

export type AttemptRuntimePackBinding = {
  readonly resolution: RuntimePackAttemptBinding
  readonly grants: ReadonlyArray<RuntimePackPluginCellGrant>
}

export type AttemptResourceRuntimePackSource = Pick<
  FolderSpaceRegistration["source"],
  "kindId" | "providerId"
>

export type AttemptRuntimePackSourceInput = {
  readonly conversationProcessIdentity?: string
  readonly effectiveSkillManifest?: EffectiveSkillManifest
  readonly attemptId: string
  readonly taskId: string
  readonly personId: string
  readonly spaceId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly provider: AttemptProviderRef
  readonly processorId?: string
  readonly llmProcessorIds?: ReadonlyArray<string>
  readonly folderSources?: ReadonlyArray<AttemptResourceRuntimePackSource>
  readonly runtimeContext?: Pick<SpaceRuntimeContext, "pluginRuntimeSources">
  readonly forPlace?: boolean
}

export type AttemptRuntimePackBindingServiceApi = {
  readonly prepare: (
    input: Omit<AttemptRuntimePackSourceInput, "attemptId"> & {
      readonly conversationProcessIdentity: string
      readonly selectedComputerId: string
      readonly preparation: PlacePreparationInput
      readonly supplyTarget?: RuntimePackPlaceGuestSupplyTarget
      readonly placePluginId?: string | undefined
      readonly guestCopyRoots?: RuntimePackGuestCopyRoots | undefined
    },
  ) => Effect.Effect<
    {
      readonly identity: string
      readonly binding: AttemptRuntimePackBinding
      readonly guestPackCopies: ReadonlyArray<PlaceGuestPackCopy>
      readonly guestPackCopiesWhenNeeded?: PlaceGuestPackCopiesWhenNeeded
      readonly broker: RuntimePackPluginCellBrokerApi
      readonly keep: Effect.Effect<
        void,
        AttemptRuntimePackBindingError,
        Scope.Scope
      >
      readonly share: (
        preparation: PlacePreparationInput,
      ) => Effect.Effect<void, AttemptRuntimePackBindingError, Scope.Scope>
      readonly ready: Effect.Effect<boolean>
    },
    AttemptRuntimePackBindingError | PlatformError.PlatformError,
    Crypto.Crypto | Scope.Scope
  >
  readonly plan: (
    input: Omit<AttemptRuntimePackSourceInput, "attemptId">,
  ) => Effect.Effect<
    {
      readonly requirementPlan: RuntimePackRequirementPlan
      readonly llmProcessorIds: ReadonlyArray<string>
    },
    AttemptRuntimePackBindingError | PlatformError.PlatformError,
    Crypto.Crypto
  >
}

export class AttemptRuntimePackBindingService extends Context.Service<
  AttemptRuntimePackBindingService,
  AttemptRuntimePackBindingServiceApi
>()("@outer/distro/AttemptRuntimePackBindingService") {}

function bindingError(
  code: AttemptRuntimePackBindingError["code"],
  message: string,
  cause?: unknown,
) {
  return new AttemptRuntimePackBindingError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function fingerprint(
  namespace: string,
  value: Parameters<typeof canonicalJson>[0],
) {
  return durableIdentityDigest(namespace, [canonicalJson(value)]).pipe(
    Effect.map((digest) => `sha256:${digest}`),
  )
}

function emptyAttemptRuntimePackBinding(selectedComputerId: string) {
  return Effect.gen(function* () {
    const resolutionSetFingerprint = yield* fingerprint(
      "outer.runtime-pack.empty-resolution-set.v1",
      { selectedComputerId, requirements: [] },
    )
    const grantRecipeFingerprint = yield* fingerprint(
      RUNTIME_PACK_ATTEMPT_GRANT_RECIPE_SCHEMA_VERSION,
      { selectedComputerId, resolutionSetFingerprint, grants: [] },
    )
    return {
      resolution: {
        schemaVersion: RUNTIME_PACK_ATTEMPT_BINDING_SCHEMA_VERSION,
        selectedComputerId,
        resolutionSetFingerprint,
        grantRecipeFingerprint,
        opaqueExecutionGrantIds: [],
      },
      grants: [],
    } satisfies AttemptRuntimePackBinding
  })
}

function emptyAttemptRuntimePackBroker(
  attemptId: string,
): RuntimePackPluginCellBrokerApi {
  return {
    grants: [],
    handle: (call) =>
      call.operation === "describe"
        ? Effect.succeed([])
        : Effect.fail(
            new RuntimePackPluginCellBrokerError({
              code: "grant_refused",
              message: `Attempt ${attemptId} owns no runtime-pack grants.`,
            }),
          ),
    releaseHeld: Effect.void,
    closeAll: Effect.void,
  }
}

function attemptRuntimePackBindingFromGrants(input: {
  readonly selectedComputerId: string
  readonly grants: ReadonlyArray<RuntimePackPluginCellGrant>
}) {
  return Effect.gen(function* () {
    const grants = [...input.grants].sort((left, right) =>
      `${left.packId}\0${left.entrypoint}\0${left.grantRef}`.localeCompare(
        `${right.packId}\0${right.entrypoint}\0${right.grantRef}`,
      ),
    )
    const fingerprints = new Set(
      grants.map((grant) => grant.resolutionSetFingerprint),
    )
    const firstGrant = grants[0]
    if (fingerprints.size !== 1 || !firstGrant) {
      return yield* Effect.fail(
        bindingError(
          "binding_conflict",
          "An Attempt runtime-pack grant recipe must name one exact resolution set.",
        ),
      )
    }
    const resolutionSetFingerprint = firstGrant.resolutionSetFingerprint
    const grantRecipeFingerprint = yield* fingerprint(
      RUNTIME_PACK_ATTEMPT_GRANT_RECIPE_SCHEMA_VERSION,
      {
        selectedComputerId: input.selectedComputerId,
        resolutionSetFingerprint,
        grants: grants.map((grant) => ({
          packId: grant.packId,
          version: grant.version,
          contentAddress: grant.contentAddress,
          entrypoint: grant.entrypoint,
          grantRef: grant.grantRef,
        })),
      },
    )
    return {
      resolution: {
        schemaVersion: RUNTIME_PACK_ATTEMPT_BINDING_SCHEMA_VERSION,
        selectedComputerId: input.selectedComputerId,
        resolutionSetFingerprint,
        grantRecipeFingerprint,
        opaqueExecutionGrantIds: grants.map((grant) => grant.grantRef),
      },
      grants,
    } satisfies AttemptRuntimePackBinding
  })
}

function invocationRuntimePackProcessorId(input: {
  readonly provider: AttemptProviderRef
  readonly processorId?: string
}) {
  const selectedProcessorId = input.processorId?.trim()
  if (selectedProcessorId) return selectedProcessorId
  return input.provider.kind === "processor" ||
    input.provider.kind === "task_processor"
    ? input.provider.providerId
    : null
}

type PluginSourceRequirements =
  | GatewayRuntimePlanContext
  | ActiveGatewayPluginRuntimeSourcesRevisionService
  | ProductDistributionService
  | LoadedPlugins
  | LoadedPluginsSnapshot
  | LoadedPluginsBinding

function invocationRuntimePackRequirementsForProvider(input: {
  readonly personId: string
  readonly provider: AttemptProviderRef
  readonly processorId?: string
  readonly runtimeContext?:
    | Pick<SpaceRuntimeContext, "pluginRuntimeSources">
    | undefined
}) {
  return Effect.gen(function* () {
    const processorId = invocationRuntimePackProcessorId(input)
    if (!processorId) {
      return {
        requirements: Array<RuntimePackRequirement>(),
        processor: null,
        placeRequirements: undefined,
      }
    }
    const sources = input.runtimeContext
      ? input.runtimeContext.pluginRuntimeSources
      : yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId)
    const processor = yield* findProcessorInSources({
      sources,
      processorId,
    })
    if (!processor) {
      return yield* Effect.fail(
        bindingError(
          "processor_missing",
          `Processor "${processorId}" is not registered in the active runtime sources.`,
        ),
      )
    }
    const sourceArtifactFingerprint = yield* Effect.try({
      try: () =>
        canonicalProcessorSourceArtifactFingerprint(
          processor.source.artifactFingerprint,
        ),
      catch: (cause) =>
        bindingError(
          "source_conflict",
          `Processor "${processorId}" has no exact source artifact fingerprint.`,
          cause,
        ),
    })
    return {
      requirements: [...(processor.source.runtimePacks ?? [])].sort(
        (left, right) =>
          `${left.packId}\0${left.entrypoint}`.localeCompare(
            `${right.packId}\0${right.entrypoint}`,
          ),
      ),
      placeRequirements: yield* resolveProcessorPlaceRequirements(processor),
      processor: {
        processorId: processor.processorId,
        pluginId: processor.pluginId,
        serviceId: processor.serviceId,
        sourceArtifactFingerprint,
      },
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof AttemptRuntimePackBindingError
        ? cause
        : bindingError(
            "source_conflict",
            `Runtime-pack requirements for Processor "${invocationRuntimePackProcessorId(input) ?? input.provider.providerId}" could not be resolved.`,
            cause,
          ),
    ),
  )
}

function mergeRuntimePackRequirements(
  candidates: ReadonlyArray<RuntimePackRequirement>,
) {
  return Effect.gen(function* () {
    const merged = new Map<string, RuntimePackRequirement>()
    for (const requirement of candidates) {
      const key = `${requirement.packId}\0${requirement.entrypoint}`
      const existing = merged.get(key)
      if (existing === undefined) {
        merged.set(key, requirement)
        continue
      }
      if (existing.versionRange !== requirement.versionRange) {
        return yield* Effect.fail(
          bindingError(
            "binding_conflict",
            `Runtime pack ${requirement.packId} has conflicting Processor and Folder version requirements.`,
          ),
        )
      }
      const environment = yield* mergeRuntimePackChildEnvironments({
        packId: requirement.packId,
        existing: existing.environment,
        requested: requirement.environment,
      }).pipe(
        Effect.mapError((cause) =>
          bindingError("binding_conflict", cause.message, cause),
        ),
      )
      const kept =
        existing.environment !== undefined &&
        requirement.environment === undefined
          ? existing
          : requirement
      merged.set(
        key,
        environment === undefined ? kept : { ...kept, environment },
      )
    }
    return [...merged.values()].sort((left, right) =>
      `${left.packId}\0${left.entrypoint}`.localeCompare(
        `${right.packId}\0${right.entrypoint}`,
      ),
    )
  })
}

function usableFolderKind(input: {
  readonly source: AttemptResourceRuntimePackSource
  readonly kinds: Pick<FolderKindRegistryApi, "resolve">
}) {
  return Effect.gen(function* () {
    const kindId = yield* Schema.decodeUnknownEffect(FolderKindIdSchema)(
      input.source.kindId,
    )
    const resolved = yield* Effect.result(input.kinds.resolve(kindId))
    if (
      Result.isFailure(resolved) ||
      resolved.success.availability.kind !== "available" ||
      resolved.success.metadata.kindId !== kindId
    )
      return Result.fail(
        `no plugin that is on in this Space provides ${input.source.kindId} Folders`,
      )
    if (resolved.success.metadata.providerId !== input.source.providerId)
      return Result.fail(
        `${input.source.kindId} Folders are now provided by ${resolved.success.metadata.providerId}, not ${input.source.providerId}, which this one was made with`,
      )
    return Result.succeed(resolved.success)
  })
}

export type LeftOutFolder = {
  readonly folderId: string
  readonly name: string
  readonly reason: string
}

export function unusableBoundFolders(input: {
  readonly bindings: ReadonlyArray<{
    readonly status: string
    readonly folderId: string
    readonly registration: {
      readonly source: AttemptResourceRuntimePackSource & {
        readonly mentionHandle: string
      }
    }
  }>
  readonly pluginRuntimeSources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}) {
  const kinds = {
    resolve: (kindId: Parameters<FolderKindRegistryApi["resolve"]>[0]) =>
      resolvePreparedFolderKind({
        sources: input.pluginRuntimeSources,
        kindId,
      }),
  }
  return Effect.forEach(
    input.bindings.filter((binding) => binding.status === "active"),
    (binding) =>
      usableFolderKind({ source: binding.registration.source, kinds }).pipe(
        Effect.map(
          (usable): ReadonlyArray<LeftOutFolder> =>
            Result.isSuccess(usable)
              ? []
              : [
                  {
                    folderId: binding.folderId,
                    name:
                      "folderName" in binding &&
                      typeof binding.folderName === "string"
                        ? binding.folderName
                        : binding.registration.source.mentionHandle,
                    reason: usable.failure,
                  },
                ],
        ),
      ),
  ).pipe(Effect.map((leftOut) => leftOut.flat()))
}

function invocationRuntimePackRequirementsWithFolders(input: {
  readonly processorRequirements: ReadonlyArray<RuntimePackRequirement>
  readonly folderSources: ReadonlyArray<AttemptResourceRuntimePackSource>
  readonly kinds: Pick<FolderKindRegistryApi, "resolve">
}) {
  return Effect.gen(function* () {
    const folderRequirements = yield* Effect.forEach(
      input.folderSources,
      (source) =>
        Effect.gen(function* () {
          const usable = yield* usableFolderKind({
            source,
            kinds: input.kinds,
          })
          if (Result.isFailure(usable))
            return yield* Effect.fail(
              bindingError(
                "source_conflict",
                `A bound Folder cannot be used: ${usable.failure}.`,
              ),
            )
          return usable.success.runtimePackRequirements
        }),
    )
    return yield* mergeRuntimePackRequirements([
      ...input.processorRequirements,
      ...folderRequirements.flat(),
    ])
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof AttemptRuntimePackBindingError
        ? cause
        : bindingError(
            "source_conflict",
            "Bound Folder runtime-pack requirements could not be resolved.",
            cause,
          ),
    ),
  )
}

/**
 * Ruling A of the credential and place canary matrix: the place
 * names a plugin may set on its runtime-pack child are declared by the pack
 * requirement in the plugin manifest, and the selected computer's plugin-cell
 * broker admits only those names (plus platform names) and injects the
 * manifest-fixed entries. The Task-attempt path carries the declarations
 * from the resolved requirements to the computer handler through `open`, the
 * same way the folder-provider cell path does in the artifact host.
 */
function runtimePackChildEnvironmentDeclarations(
  requirements: ReadonlyArray<RuntimePackRequirement>,
): ReadonlyArray<RuntimePackChildEnvironmentDeclarationEntry> {
  return requirements.flatMap((requirement) =>
    requirement.environment
      ? [
          {
            packId: requirement.packId,
            entrypoint: requirement.entrypoint,
            environment: requirement.environment,
          },
        ]
      : [],
  )
}

type HostCopyTarget = NonNullable<ReturnType<typeof runtimePackHostCopyTarget>>

type HostCopyRequest = {
  readonly requirement: RuntimePackRequirement
  readonly pluginId: string
  readonly version: string
  readonly copyDigest: string
  readonly provision: HostCopyTarget["provision"]
  readonly target: HostCopyTarget["target"]
  readonly entrypointPath: string
  readonly optional: boolean
}

const guestTargetText = (target: {
  readonly platform: string
  readonly architecture: string
}) =>
  `${target.platform === "darwin" ? "macOS" : target.platform === "linux" ? "Linux" : target.platform} ${target.architecture}`

const HOST_COPY_ACQUISITION_LIMIT = "10 minutes"

type HostGuestPackCopyInput = {
  readonly operationId: string
  readonly selectedComputerId: string
  readonly preparation: PlacePreparationInput
  readonly guestTarget: RuntimePackGuestTarget
  readonly copyRoots: RuntimePackGuestCopyRoots
  readonly requests: ReadonlyArray<HostCopyRequest>
}

function hostGuestPackCopies(input: HostGuestPackCopyInput) {
  return Effect.gen(function* () {
    const required = yield* hostGuestPackCopiesOf({
      ...input,
      requests: input.requests.filter((request) => !request.optional),
    })
    const optional = input.requests.filter((request) => request.optional)
    const extra = yield* hostGuestPackCopiesOf({
      ...input,
      requests: optional,
    }).pipe(
      Effect.catch((refused) =>
        Effect.logWarning(
          "The runtime packs MCP servers of this Space need in the VM are not copied into it; every other call there runs.",
          {
            place: input.preparation.placeId,
            packs: optional.map(
              (request) =>
                `${request.requirement.packId}:${request.requirement.entrypoint}`,
            ),
            reason: refused.message,
          },
        ).pipe(Effect.as<ReadonlyArray<PlaceGuestPackCopy>>([])),
      ),
    )
    return [...required, ...extra]
  })
}

function hostGuestPackCopiesOf(input: HostGuestPackCopyInput) {
  return Effect.gen(function* () {
    const none: ReadonlyArray<PlaceGuestPackCopy> = []
    if (input.requests.length === 0) return none
    const authority = yield* Effect.serviceOption(RuntimePackOperationAuthority)
    const preparations = yield* Effect.serviceOption(
      RuntimePackPreparationAuthority,
    )
    if (Option.isNone(authority) || Option.isNone(preparations))
      return yield* bindingError(
        "authority_unavailable",
        "This Gateway cannot read its own runtime packs, so it cannot copy them into the VM.",
      )
    const owner: RuntimePackGrantOwner = {
      operationKind: "processor-session",
      operationId: `${input.operationId}:guest-copy:${yield* (yield* Crypto.Crypto).randomUUIDv4}`,
      spaceId: input.preparation.spaceId,
      taskId:
        taskOfPlaceSlot(input.preparation.taskId)?.taskId ??
        input.preparation.taskId,
    }
    yield* preparations.value
      .register({
        owner,
        preparation: input.preparation,
        selectedComputerId: input.selectedComputerId,
      })
      .pipe(
        Effect.mapError((cause) =>
          bindingError("authority_unavailable", cause.message, cause),
        ),
      )
    const acquisitions = yield* Effect.serviceOption(
      RuntimePackAcquisitionService,
    )
    const environment = yield* runtimePackHostEnvironment
    const opening = authority.value.open({
      owner,
      selectedComputerId: input.selectedComputerId,
      requirements: input.requests.map((request) => request.requirement),
      environment,
      trigger: "operation-admission",
      preferManaged: true,
    })
    const lease = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const downloadEnded = Option.isSome(acquisitions)
          ? Effect.ignore(yield* Stream.toPull(acquisitions.value.ended))
          : Effect.sleep("2 seconds")
        return yield* opening.pipe(
          Effect.tapError((error) =>
            error.code === "acquiring" ? downloadEnded : Effect.void,
          ),
          Effect.retry({ while: (error) => error.code === "acquiring" }),
        )
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: HOST_COPY_ACQUISITION_LIMIT,
          orElse: () =>
            Effect.fail(
              bindingError(
                "convergence_failed",
                `This computer did not finish downloading the packs to copy into the VM within ${HOST_COPY_ACQUISITION_LIMIT}.`,
              ),
            ),
        }),
        Effect.mapError((cause) =>
          cause instanceof AttemptRuntimePackBindingError
            ? cause
            : bindingError("convergence_failed", cause.message, cause),
        ),
      ),
      (opened) => opened.release.pipe(Effect.ignore),
    )
    const copies = new Map<string, PlaceGuestPackCopy>()
    for (const request of input.requests) {
      const { packId, entrypoint } = request.requirement
      const member = lease.members.find(
        (candidate) =>
          candidate.packId === packId && candidate.entrypoint === entrypoint,
      )
      const supply = member?.supply
      const managed =
        member !== undefined &&
        supply !== undefined &&
        supply.mode === "managed" &&
        member.version === request.version
      const ownTarget =
        managed &&
        supply.target.platform === input.guestTarget.platform &&
        supply.target.architecture === input.guestTarget.architecture &&
        supply.target.compatibilityTier === input.guestTarget.compatibilityTier
      const carried =
        ownTarget ||
        (managed &&
          runtimePackTargetCarriesFiles({
            provision: request.provision,
            target: supply.target,
            files: request.target.files,
          }))
      if (!carried) {
        const refusal =
          managed && supply !== undefined
            ? `Runtime pack ${packId}:${entrypoint} on this computer is its own ${guestTargetText(supply.target)} build, and this place runs on ${guestTargetText(input.guestTarget)}, so it is not copied there.`
            : supply?.mode === "ambient"
              ? `Runtime pack ${packId}:${entrypoint} on this computer is not Outer's own ${request.version} build, and Outer could not get its own for this computer, so it is not copied into the VM.`
              : `Runtime pack ${packId}:${entrypoint} on this computer is not Outer's own ${request.version} build for this VM's platform and processor, so it is not copied into the VM.`
        if (!request.optional)
          return yield* bindingError("unsupported_supply", refusal)
        yield* Effect.logWarning(
          `${refusal} What needs it does not run in that place; every other call there runs.`,
          {
            code: "runtime_pack_not_copied",
            place: input.preparation.placeId,
            packId,
            entrypoint,
          },
        )
        continue
      }
      const launch = yield* Effect.acquireRelease(
        lease.redeem({
          grantRef: member.grantRef,
          redemptionId: `guest-copy:${owner.operationId}:${member.grantRef}`,
        }),
        (redeemed) => redeemed.release.pipe(Effect.ignore),
      ).pipe(
        Effect.mapError((cause) =>
          bindingError("convergence_failed", cause.message, cause),
        ),
      )
      const entrypointSuffix = `/${request.entrypointPath}`
      const filesRoot = launch.command.endsWith(entrypointSuffix)
        ? launch.command.slice(0, -entrypointSuffix.length)
        : undefined
      if (
        filesRoot === undefined ||
        !(launch.readPaths ?? []).includes(filesRoot)
      ) {
        const refusal = `Runtime pack ${packId}:${entrypoint} is not laid out on this computer the way its plugin declares it, so it is not copied into the VM.`
        if (!request.optional)
          return yield* bindingError("source_conflict", refusal)
        yield* Effect.logWarning(
          `${refusal} What needs it does not run in that place; every other call there runs.`,
          {
            code: "runtime_pack_not_copied",
            place: input.preparation.placeId,
            packId,
            entrypoint,
          },
        )
        continue
      }
      if (copies.has(request.copyDigest)) continue
      const directory = runtimePackGuestCopyDirectory(
        request.copyDigest,
        input.copyRoots.copies,
      )
      const entrypoints = request.target.entrypoints.flatMap((declared) => {
        const file = request.target.files.find(
          (candidate) => candidate.path === declared.path,
        )
        return file === undefined
          ? []
          : [
              {
                entrypoint: declared.name,
                path: `${directory}/${declared.path}`,
                digest: file.sha256,
              },
            ]
      })
      const entrypointPaths = new Set(
        request.target.entrypoints.map((declared) => declared.path),
      )
      copies.set(request.copyDigest, {
        packId,
        version: request.version,
        copyDigest: request.copyDigest,
        files: request.target.files.map((file) => ({
          path: file.path,
          hostPath: `${filesRoot}/${file.path}`,
          sha256: file.sha256,
          bytes: file.bytes,
          executable: file.executable || entrypointPaths.has(file.path),
        })),
        entrypoints,
      })
    }
    return [...copies.values()]
  })
}

function hostCopyRequest(input: {
  readonly candidates: ReadonlyArray<VmSetupPluginCandidate>
  readonly guestTarget: RuntimePackGuestTarget
  readonly requirement: RuntimePackRequirement
}) {
  return Effect.gen(function* () {
    const { requirement } = input
    const copied = runtimePackHostCopyTarget({
      candidates: input.candidates,
      guestTarget: input.guestTarget,
      packId: requirement.packId,
      entrypoint: requirement.entrypoint,
    })
    if (copied === null) return null
    const version = copied.provision.version
    if (!Bun.semver.satisfies(version, requirement.versionRange))
      return yield* bindingError(
        "unsupported_supply",
        `Runtime pack ${requirement.packId}:${requirement.entrypoint} is ${version} on this computer, outside the range ${requirement.versionRange} this Task admits.`,
      )
    const entrypointPath = copied.target.entrypoints.find(
      (candidate) => candidate.name === requirement.entrypoint,
    )?.path
    const entrypointFile = copied.target.files.find(
      (file) => file.path === entrypointPath,
    )
    if (entrypointPath === undefined || entrypointFile === undefined)
      return yield* bindingError(
        "source_conflict",
        `Runtime pack ${requirement.packId}:${requirement.entrypoint} declares no file at its entrypoint.`,
      )
    const copyDigest = yield* fingerprint(
      RUNTIME_PACK_GUEST_COPY_SCHEMA_VERSION,
      {
        packId: requirement.packId,
        version,
        target: copied.target.target,
        files: copied.target.files,
        entrypoints: copied.target.entrypoints,
      },
    )
    return {
      request: {
        requirement,
        pluginId: copied.pluginId,
        version,
        copyDigest,
        provision: copied.provision,
        target: copied.target,
        entrypointPath,
        optional: false,
      } satisfies HostCopyRequest,
      entrypointDigest: entrypointFile.sha256,
    }
  })
}

const PlaceServerTargetsSchema = Schema.Struct({
  targets: Schema.Array(Schema.Struct({ target: Schema.String })),
})

function placeServerPacks(input: {
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly guestTarget: RuntimePackGuestTarget
}): ReadonlyArray<RuntimePackRequirement> {
  const system = `${input.guestTarget.platform}-${input.guestTarget.architecture}`
  return input.sources.flatMap((source) =>
    sourceProviderCapabilities(source, "managed_mcp_server").some(
      (capability) =>
        Option.match(
          Schema.decodeUnknownOption(PlaceServerTargetsSchema)(capability),
          {
            onNone: () => false,
            onSome: ({ targets }) =>
              targets.some(
                ({ target }) =>
                  target === system || target.startsWith(`${system}-`),
              ),
          },
        ),
    )
      ? (source.runtimePacks ?? [])
      : [],
  )
}

function spacePluginSources(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return pluginScopeForSpace(input).pipe(
    Effect.flatMap((scope) =>
      listActiveGatewayPluginRuntimeSourcesForUser(input.personId, { scope }),
    ),
    Effect.tapError((cause) =>
      Effect.logWarning(
        "The Space's plugins could not be read, so no MCP server's runtime pack is copied into the VM.",
        { cause },
      ),
    ),
    Effect.orElseSucceed(
      (): ReadonlyArray<GatewayPluginArtifactRuntimeSource> => [],
    ),
  )
}

function placeServerCopyRequests(input: {
  readonly candidates: ReadonlyArray<VmSetupPluginCandidate>
  readonly guestTarget: RuntimePackGuestTarget
  readonly placePluginId: string | undefined
  readonly copiesOnly: boolean
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
  readonly copied: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const requests = new Map<string, HostCopyRequest>()
    for (const requirement of input.requirements) {
      const source = vmSetupGuestInstallSource({
        candidates: input.candidates,
        guestTarget: input.guestTarget,
        placePluginId: input.placePluginId,
        copiesOnly: input.copiesOnly,
        packId: requirement.packId,
        entrypoint: requirement.entrypoint,
      })
      if (source?.kind !== "host_copy") continue
      const copied = yield* hostCopyRequest({
        candidates: input.candidates.filter(
          (candidate) => candidate.pluginId === source.pluginId,
        ),
        guestTarget: input.guestTarget,
        requirement,
      }).pipe(
        Effect.catch((refused) =>
          Effect.logWarning(
            "A runtime pack an MCP server of this Space needs in the VM is not copied into it.",
            {
              packId: requirement.packId,
              entrypoint: requirement.entrypoint,
              reason: refused.message,
            },
          ).pipe(Effect.as(null)),
        ),
      )
      if (copied === null || input.copied.has(copied.request.copyDigest))
        continue
      requests.set(copied.request.copyDigest, {
        ...copied.request,
        optional: true,
      })
    }
    return [...requests.values()]
  })
}

function vmSetupGuestInstallBinding(input: {
  readonly operationId: string
  readonly selectedComputerId: string
  readonly preparation: PlacePreparationInput
  readonly supplyTarget: RuntimePackPlaceGuestSupplyTarget
  readonly placePluginId: string | undefined
  readonly copyRoots: RuntimePackGuestCopyRoots
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
  readonly placeServerPacks: ReadonlyArray<RuntimePackRequirement>
  readonly requirementPlan: RuntimePackRequirementPlan
  readonly candidates: Effect.Effect<
    ReadonlyArray<VmSetupPluginCandidate>,
    AttemptRuntimePackBindingError
  >
}) {
  return Effect.gen(function* () {
    const candidates = yield* input.candidates
    const guestTarget = input.supplyTarget.guestTarget
    const copiesOnly = isJoinedPlaceProvider(input.supplyTarget.providerId)
    const resolved = yield* Effect.forEach(input.requirements, (requirement) =>
      Effect.gen(function* () {
        const source = vmSetupGuestInstallSource({
          candidates,
          guestTarget,
          placePluginId: input.placePluginId,
          copiesOnly,
          packId: requirement.packId,
          entrypoint: requirement.entrypoint,
        })
        if (source?.kind === "vm_setup")
          return {
            slot: {
              packId: requirement.packId,
              entrypoint: requirement.entrypoint,
              source: "vm_setup" as const,
              pluginId: source.pluginId,
              sectionId: source.sectionId,
            },
            copy: undefined,
          }
        if (source?.kind === "vm_setup_tool")
          return {
            slot: {
              packId: requirement.packId,
              entrypoint: requirement.entrypoint,
              source: "vm_setup_tool" as const,
              pluginId: source.pluginId,
              sectionId: source.sectionId,
              path: source.path,
            },
            copy: undefined,
          }
        const copied =
          source?.kind === "host_copy"
            ? yield* hostCopyRequest({
                candidates: candidates.filter(
                  (candidate) => candidate.pluginId === source.pluginId,
                ),
                guestTarget,
                requirement,
              })
            : null
        if (copied !== null)
          return {
            slot: {
              packId: requirement.packId,
              entrypoint: requirement.entrypoint,
              source: "host_copy" as const,
              pluginId: copied.request.pluginId,
              version: copied.request.version,
              copyDigest: copied.request.copyDigest,
              path: `${runtimePackGuestCopyDirectory(copied.request.copyDigest, input.copyRoots.copies)}/${copied.request.entrypointPath}`,
              digest: copied.entrypointDigest,
            },
            copy: copied.request,
          }
        return yield* Effect.fail(
          bindingError(
            "unsupported_supply",
            pluginVmSetupRunsOnGuest(guestTarget) && !copiesOnly
              ? `Runtime pack ${requirement.packId}:${requirement.entrypoint} is neither installed nor declared as a tool by a plugin's VM setup section.`
              : `Runtime pack ${requirement.packId}:${requirement.entrypoint} has no ${guestTarget.platform} ${guestTarget.architecture} build to copy into this guest, and no plugin names it among the tools that guest's image holds.`,
          ),
        )
      }),
    )
    const sources = resolved.map((entry) => entry.slot)
    const resolutionSetFingerprint = yield* fingerprint(
      "outer.runtime-pack.vm-setup-resolution-set.v1",
      {
        selectedComputerId: input.selectedComputerId,
        supplyTarget: input.supplyTarget,
        planFingerprint: input.requirementPlan.planFingerprint,
        sources,
      },
    )
    const slotCopies = resolved.flatMap((entry) =>
      entry.copy === undefined ? [] : [entry.copy],
    )
    const serverCopies = yield* placeServerCopyRequests({
      candidates,
      guestTarget,
      placePluginId: input.placePluginId,
      copiesOnly,
      requirements: input.placeServerPacks,
      copied: new Set(slotCopies.map((copy) => copy.copyDigest)),
    })
    const copyRequests = [...slotCopies, ...serverCopies]
    const copying = hostGuestPackCopies({
      operationId: input.operationId,
      selectedComputerId: input.selectedComputerId,
      preparation: input.preparation,
      guestTarget,
      copyRoots: input.copyRoots,
      requests: copyRequests,
    })
    const copiesWhenNeeded = copiesOnly && copyRequests.length > 0
    const guestPackCopies = copiesWhenNeeded ? [] : yield* copying
    const guestPackCopiesWhenNeeded = copiesWhenNeeded
      ? yield* Effect.cached(
          copying.pipe(
            Effect.provideContext(
              yield* Effect.context<Effect.Services<typeof copying>>(),
            ),
          ),
        )
      : undefined
    const guestInstalls = yield* Effect.forEach(sources, (source) =>
      fingerprint("outer.runtime-pack.vm-setup-install-grant.v1", {
        operationId: input.operationId,
        resolutionSetFingerprint,
        packId: source.packId,
        entrypoint: source.entrypoint,
      }).pipe(
        Effect.map((digest) => ({
          grantRef: `rpk_${digest.slice("sha256:".length)}`,
          ...source,
        })),
      ),
    )
    const grantRecipeFingerprint = yield* fingerprint(
      RUNTIME_PACK_ATTEMPT_GRANT_RECIPE_SCHEMA_VERSION,
      {
        selectedComputerId: input.selectedComputerId,
        resolutionSetFingerprint,
        guestInstalls,
      },
    )
    const resolution = yield* Schema.decodeUnknownEffect(
      RuntimePackAttemptBindingSchema,
      { onExcessProperty: "error" },
    )({
      schemaVersion: RUNTIME_PACK_ATTEMPT_BINDING_SCHEMA_VERSION,
      selectedComputerId: input.selectedComputerId,
      resolutionSetFingerprint,
      grantRecipeFingerprint,
      opaqueExecutionGrantIds: guestInstalls
        .map((slot) => slot.grantRef)
        .sort(compareCanonicalText),
      requirementPlan: input.requirementPlan,
      supplyTarget: input.supplyTarget,
      guestInstalls,
    }).pipe(
      Effect.mapError((cause) =>
        bindingError(
          "source_conflict",
          "The VM setup runtime-pack binding violated its schema.",
          cause,
        ),
      ),
    )
    return {
      binding: {
        resolution,
        grants: [],
      } satisfies AttemptRuntimePackBinding,
      guestPackCopies,
      guestPackCopiesWhenNeeded,
    }
  })
}

export const attemptRuntimePackBindingServiceLayer = Layer.effect(
  AttemptRuntimePackBindingService,
  Effect.gen(function* () {
    const pluginSourceContext =
      (yield* Effect.context<PluginSourceRequirements>()).pipe(
        Context.pick(
          GatewayRuntimePlanContext,
          ActiveGatewayPluginRuntimeSourcesRevisionService,
          ProductDistributionService,
          LoadedPlugins,
          LoadedPluginsSnapshot,
          LoadedPluginsBinding,
        ),
      )
    const resolve = (input: Omit<AttemptRuntimePackSourceInput, "attemptId">) =>
      Effect.gen(function* () {
        const resolutionInput = {
          personId: input.personId,
          provider: input.provider,
        }
        if (input.processorId)
          Object.assign(resolutionInput, { processorId: input.processorId })
        if (input.runtimeContext)
          Object.assign(resolutionInput, {
            runtimeContext: input.runtimeContext,
          })
        const resolved = yield* invocationRuntimePackRequirementsForProvider(
          resolutionInput,
        ).pipe(Effect.provide(pluginSourceContext))
        let requirements =
          input.forPlace === true
            ? resolved.requirements.filter(
                (requirement) => requirement.inPlaces === true,
              )
            : resolved.requirements
        const llmProcessors: Array<(typeof resolved)["processor"]> = []
        const llmProcessorIds: Array<string> = []
        for (const processorId of input.forPlace === true
          ? []
          : (input.llmProcessorIds ?? [])) {
          const reachable = yield* Effect.result(
            invocationRuntimePackRequirementsForProvider({
              personId: input.personId,
              provider: input.provider,
              processorId,
              runtimeContext: input.runtimeContext,
            }).pipe(
              Effect.provide(pluginSourceContext),
              Effect.flatMap((processor) =>
                mergeRuntimePackRequirements([
                  ...requirements,
                  ...processor.requirements,
                ]).pipe(
                  Effect.map((merged) => ({
                    processor: processor.processor,
                    merged,
                  })),
                ),
              ),
            ),
          )
          if (Result.isFailure(reachable)) {
            yield* Effect.logWarning(
              `llm() cannot reach ${processorId} in this Attempt: ${reachable.failure.message}`,
            )
            continue
          }
          llmProcessors.push(reachable.success.processor)
          llmProcessorIds.push(processorId)
          requirements = reachable.success.merged
        }
        if (input.folderSources && input.folderSources.length > 0) {
          const context = input.runtimeContext
          const kinds = context
            ? Option.some({
                resolve: (
                  kindId: Parameters<FolderKindRegistryApi["resolve"]>[0],
                ) =>
                  resolvePreparedFolderKind({
                    sources: context.pluginRuntimeSources,
                    kindId,
                  }),
              })
            : yield* Effect.serviceOption(FolderKindRegistry)
          if (Option.isNone(kinds)) {
            return yield* Effect.fail(
              bindingError(
                "authority_unavailable",
                "Bound Folder runtime packs require the active Folder kind registry.",
              ),
            )
          }
          requirements = yield* invocationRuntimePackRequirementsWithFolders({
            processorRequirements: requirements,
            folderSources: input.folderSources,
            kinds: kinds.value,
          })
        }
        requirements = yield* selectedSkillRuntimePacks({
          manifest: input.effectiveSkillManifest,
          sources: input.runtimeContext?.pluginRuntimeSources ?? [],
          requirements,
        }).pipe(
          Effect.mapError((cause) =>
            bindingError(
              cause instanceof SkillRuntimePackError
                ? "source_conflict"
                : "binding_conflict",
              cause.message,
              cause,
            ),
          ),
        )
        const sourceFingerprint = yield* fingerprint(
          "outer.runtime-pack-requirement-source.v2",
          {
            provider: input.provider,
            processor: resolved.processor,
            llmProcessors:
              llmProcessors.length === 0 ? undefined : llmProcessors,
            placeRequirements: resolved.placeRequirements,
            skills: input.effectiveSkillManifest?.entries,
            folderSources: [...(input.folderSources ?? [])].sort(
              (left, right) =>
                canonicalJson(left).localeCompare(canonicalJson(right)),
            ),
          },
        )
        const normalizedRequirements = [...requirements].sort((left, right) =>
          compareCanonicalText(
            `${left.packId}\0${left.entrypoint}\0${left.versionRange}`,
            `${right.packId}\0${right.entrypoint}\0${right.versionRange}`,
          ),
        )
        const planFingerprint = yield* fingerprint(
          "outer.runtime-pack-requirement-plan.v1",
          {
            sourceFingerprint,
            requirements: normalizedRequirements,
            ...(resolved.placeRequirements === undefined
              ? {}
              : { placeRequirements: resolved.placeRequirements }),
          },
        )
        const optionalPlan: {
          -readonly [Field in "placeRequirements"]?: RuntimePackRequirementPlan[Field]
        } = {}
        if (resolved.placeRequirements !== undefined)
          optionalPlan.placeRequirements = resolved.placeRequirements
        const requirementPlan = yield* Schema.decodeUnknownEffect(
          RuntimePackRequirementPlanSchema,
        )({
          schemaVersion: RUNTIME_PACK_REQUIREMENT_PLAN_SCHEMA_VERSION,
          sourceFingerprint,
          planFingerprint,
          requirements: normalizedRequirements,
          ...optionalPlan,
        }).pipe(
          Effect.mapError((cause) =>
            bindingError(
              "source_conflict",
              "Runtime-pack requirement plan is malformed.",
              cause,
            ),
          ),
        )
        return {
          ...resolved,
          requirements: normalizedRequirements,
          requirementPlan,
          llmProcessorIds,
        }
      })
    const plan: AttemptRuntimePackBindingServiceApi["plan"] = (input) =>
      resolve(input).pipe(
        Effect.map(({ requirementPlan, llmProcessorIds }) => ({
          requirementPlan,
          llmProcessorIds,
        })),
      )
    const prepare: AttemptRuntimePackBindingServiceApi["prepare"] = (input) =>
      Effect.gen(function* () {
        const resolved = yield* resolve(input)
        if (input.supplyTarget !== undefined) {
          const operationId = `processor-session:${input.taskId}:${input.conversationProcessIdentity}`
          const guest = yield* vmSetupGuestInstallBinding({
            operationId,
            selectedComputerId: input.selectedComputerId,
            preparation: input.preparation,
            supplyTarget: input.supplyTarget,
            placePluginId: input.placePluginId,
            copyRoots: input.guestCopyRoots ?? RUNTIME_PACK_GUEST_COPY_ROOTS,
            requirements: resolved.requirements.filter(
              (requirement) => !suppliedByGuestRuntime(requirement),
            ),
            placeServerPacks: placeServerPacks({
              sources:
                input.runtimeContext?.pluginRuntimeSources ??
                (yield* spacePluginSources({
                  personId: input.personId,
                  spaceId: input.spaceId,
                }).pipe(Effect.provide(pluginSourceContext))),
              guestTarget: input.supplyTarget.guestTarget,
            }),
            requirementPlan: resolved.requirementPlan,
            candidates: spaceVmSetupPluginCandidates(input.spaceId).pipe(
              Effect.provide(pluginSourceContext),
              Effect.mapError((cause) =>
                bindingError(
                  "authority_unavailable",
                  "Installed plugin VM setup sections could not be read.",
                  cause,
                ),
              ),
            ),
          })
          return {
            identity: input.preparation.identity,
            binding: {
              ...guest.binding,
              resolution: {
                ...guest.binding.resolution,
                processorSessionId: operationId,
              },
            },
            guestPackCopies: guest.guestPackCopies,
            guestPackCopiesWhenNeeded: guest.guestPackCopiesWhenNeeded,
            broker: emptyAttemptRuntimePackBroker(operationId),
            keep: Effect.void,
            share: () => Effect.void,
            ready: Effect.succeed(true),
          }
        }
        const authority = yield* Effect.serviceOption(
          RuntimePackOperationBroker,
        )
        const preparationAuthority = yield* Effect.serviceOption(
          RuntimePackPreparationAuthority,
        )
        if (Option.isNone(authority) || Option.isNone(preparationAuthority))
          return yield* bindingError(
            "authority_unavailable",
            "Task preparation has no selected-computer runtime-pack authority.",
          )
        const owner: RuntimePackGrantOwner = {
          operationKind: "processor-session",
          operationId: `processor-session:${input.taskId}:${yield* (yield* Crypto.Crypto).randomUUIDv4}`,
          spaceId: input.spaceId,
          taskId: input.taskId,
        }
        yield* preparationAuthority.value
          .register({
            owner,
            preparation: input.preparation,
            selectedComputerId: input.selectedComputerId,
          })
          .pipe(
            Effect.mapError((cause) =>
              bindingError("authority_unavailable", cause.message, cause),
            ),
          )
        const broker = yield* (
          resolved.requirements.length === 0
            ? Effect.succeed(emptyAttemptRuntimePackBroker(owner.operationId))
            : authority.value.open({
                ownerPrincipal: input.ownerPrincipal,
                owner,
                requirements: resolved.requirements,
                supplyTarget: {
                  kind: "full_computer",
                  computer: { computerId: input.selectedComputerId },
                },
                trigger: "operation-admission",
                childEnvironment: runtimePackChildEnvironmentDeclarations(
                  resolved.requirements,
                ),
              })
        ).pipe(
          Effect.mapError((cause) =>
            bindingError("convergence_failed", cause.message, cause),
          ),
        )
        let holders = 1
        const letGo = Effect.suspend(() => {
          holders -= 1
          return holders === 0
            ? broker.closeAll.pipe(Effect.orDie)
            : Effect.void
        })
        yield* Effect.addFinalizer(() => letGo)
        const keep = Effect.acquireRelease(
          Effect.suspend(() => {
            if (holders === 0)
              return Effect.fail(
                bindingError(
                  "authority_unavailable",
                  "The Task's runtime packs were already released, so a harness host cannot keep them.",
                ),
              )
            holders += 1
            return Effect.void
          }),
          () => letGo,
        )
        const share = (preparation: PlacePreparationInput) =>
          preparationAuthority.value
            .share({
              owner,
              preparation,
              selectedComputerId: input.selectedComputerId,
            })
            .pipe(
              Effect.mapError((cause) =>
                bindingError("authority_unavailable", cause.message, cause),
              ),
              Effect.andThen(keep),
            )
        const base =
          resolved.requirements.length === 0
            ? yield* emptyAttemptRuntimePackBinding(input.selectedComputerId)
            : yield* attemptRuntimePackBindingFromGrants({
                selectedComputerId: input.selectedComputerId,
                grants: broker.grants,
              })
        const binding: AttemptRuntimePackBinding = {
          ...base,
          resolution: {
            ...base.resolution,
            processorSessionId: owner.operationId,
            requirementPlan: resolved.requirementPlan,
            supplyTarget: {
              kind: "full_computer",
              computer: { computerId: input.selectedComputerId },
            },
          },
        }
        return {
          identity: input.preparation.identity,
          binding,
          guestPackCopies: [],
          broker,
          keep,
          share,
          ready: Effect.succeed(true),
        }
      })
    return AttemptRuntimePackBindingService.of({ prepare, plan })
  }),
)
