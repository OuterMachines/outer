import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import { createHash } from "node:crypto"
import { type OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  RuntimePackCapabilityRef,
  RuntimePackGrantOwner,
  RuntimePackProductStatus,
  RuntimePackSupplySelectionReason,
} from "@outer/gate"
import {
  type RuntimePackAttemptGrantSupply,
  RuntimePackAttemptGrantSupplySchema,
  RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION,
} from "@outer/gate/contracts/runtime-packs"
import {
  RUNTIME_PACK_ENVIRONMENT_POLICIES,
  RuntimePackProvisionTargetSchema,
  runtimePackProductSupplyFingerprint,
  runtimePackVersionSatisfies,
  type RuntimeExecutableIdentity,
  type RuntimePackEnvironment,
  type RuntimePackPolicy,
  type RuntimePackProvisionTarget,
  type RuntimePackRequirement,
  type RuntimePackResolutionSet,
} from "@outer/services/runtime-executable"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  ProductDistributionService,
  type ProductDistribution,
} from "#outer/distribution/product-distribution"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { RuntimeExecutableTargetArtifacts } from "@outer/services/runtime-executable"
import { darwinDeveloperGitPath } from "@outer/services/host-process"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { getTableName } from "drizzle-orm"
import { lastWrittenAt } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import {
  outerRuntimePackPolicyRevisions,
  outerRuntimePackProvisionRevisions,
} from "#outer/database/runtime-pack-supply-tables"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  admitRuntimePackProvisions,
  canonicalRuntimePackProvisionSources,
  RuntimePackAdmissionError,
  type RuntimePackAdmittedInventory,
  type RuntimePackProvisionSource,
} from "#outer/runtime-packs/provision-admission"
import {
  RuntimePackConvergenceService,
  type RuntimePackConvergenceOutcome,
  type RuntimePackConvergenceTrigger,
} from "#outer/runtime-packs/convergence"
import {
  RuntimePackAcquisitionService,
  RuntimePackAcquisitionPatience,
  runtimePackTargetKey,
  withRuntimePackAcquisitionsOutsideSupplyMutation,
  type RuntimePackAcquisitionFailure,
  type RuntimePackAcquisitionTicket,
  type RuntimePackAcquisitionTrigger,
} from "#outer/runtime-packs/acquisition"
import { selectManagedRuntimePackTarget } from "#outer/runtime-packs/managed-generation"
import { RuntimePackGrantBroker } from "#outer/runtime-packs/grant-broker"
import { runtimePackComputerAmbientRoots } from "#outer/runtime-packs/local-ambient-probe"
import {
  installedRuntimePackPlugins,
  type RuntimePackOfferingPlugin,
} from "#outer/runtime-packs/installed-provision-sources"
import {
  hostRuntimePackProvisionSources,
  runtimePackProvisionSourcesFromProduct,
} from "#outer/runtime-packs/provision-sources"
import {
  LoadedPluginsBinding,
  LoadedPluginsSnapshot,
} from "#outer/plugins/loaded-plugins-service"
import { personalHost } from "#outer/gateway/boot-env"
import {
  RuntimePackRepository,
  runtimePackPolicyRevisionId,
} from "#outer/runtime-packs/repository"
import { RuntimePackConsumerLifecycle } from "#outer/runtime-packs/lifecycle"
import { RuntimePackService } from "#outer/runtime-packs/service"

const SYSTEM_PATH_DIRECTORIES = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]

function runtimePackOperationVersions(resolutionSet: RuntimePackResolutionSet) {
  return Effect.gen(function* () {
    const repository = yield* RuntimePackRepository
    return new Map<string, string>(
      yield* Effect.forEach(resolutionSet.resolutions, (resolution) =>
        Effect.gen(function* () {
          const realization =
            resolution.mode === "managed"
              ? yield* repository.loadManagedRealization({
                  selectedComputerId: resolutionSet.selectedComputerId,
                  packId: resolution.packId,
                  generationFingerprint: resolution.witnessFingerprint,
                })
              : null
          return [
            resolution.packId,
            realization?.resolvedVersion ?? resolution.version,
          ] as const
        }),
      ),
    )
  })
}

export type RuntimePackOperationMember = {
  readonly packId: string
  readonly version: string
  readonly contentAddress: `sha256:${string}`
  readonly runtimeRootAddress: `sha256:${string}`
  readonly entrypoint: string
  readonly grantRef: string
  readonly resolutionSetFingerprint: `sha256:${string}`
  readonly supply?: RuntimePackAttemptGrantSupply
}

const RuntimePackOperationAddressSchema = Schema.TemplateLiteral([
  "sha256:",
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
])
const RuntimePackOperationMemberSchema = Schema.Struct({
  packId: Schema.String,
  version: Schema.String,
  contentAddress: RuntimePackOperationAddressSchema,
  runtimeRootAddress: RuntimePackOperationAddressSchema,
  entrypoint: Schema.String,
  grantRef: Schema.String,
  resolutionSetFingerprint: RuntimePackOperationAddressSchema,
  supply: Schema.optional(RuntimePackAttemptGrantSupplySchema),
})

export type RuntimePackOperationLaunch = {
  readonly readPaths?: ReadonlyArray<string>
  readonly executablePaths?: ReadonlyArray<string>
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
  readonly resolutionSetFingerprint: `sha256:${string}`
  readonly release: Effect.Effect<void, RuntimePackOperationAuthorityError>
}

export type RuntimePackOperationLease = {
  readonly selectedComputerId: string
  readonly owner: RuntimePackGrantOwner
  readonly resolutionSet: RuntimePackResolutionSet
  readonly members: ReadonlyArray<RuntimePackOperationMember>
  readonly validateAuthority?: Effect.Effect<
    void,
    RuntimePackOperationAuthorityError
  >
  readonly redeem: (input: {
    readonly grantRef: string
    readonly redemptionId: string
    readonly taskPlaceBinding?: TaskPlaceBinding
  }) => Effect.Effect<
    RuntimePackOperationLaunch,
    RuntimePackOperationAuthorityError
  >
  readonly release: Effect.Effect<void, RuntimePackOperationAuthorityError>
}

export type RuntimePackAcquisitionMemberTicket =
  RuntimePackAcquisitionTicket & {
    readonly packId: string
    readonly target: RuntimePackProvisionTarget
  }

export type RuntimePackAcquisitionSelection = {
  readonly capability: RuntimePackCapabilityRef
  readonly capabilityLabel: string
  readonly reason: RuntimePackSupplySelectionReason
}

export type RuntimePackOperationAuthorityApi = {
  readonly converge: (input: {
    readonly selectedComputerId: string
    readonly requirements: ReadonlyArray<RuntimePackRequirement>
    readonly environment: RuntimePackEnvironment
    readonly trigger: RuntimePackConvergenceTrigger
    readonly scopeKind: "product" | "plugin"
    readonly scopeId: string
  }) => Effect.Effect<
    RuntimePackConvergenceOutcome,
    RuntimePackOperationAuthorityError
  >
  readonly project: (input: {
    readonly capability: RuntimePackCapabilityRef
    readonly capabilityLabel: string
    readonly selectedComputerId: string
    readonly requirement: RuntimePackRequirement
    readonly environment: RuntimePackEnvironment
    readonly action: "inspect" | "reconcile" | "repair"
    readonly principal?: OwnerPrincipalRef
  }) => Effect.Effect<
    RuntimePackProductStatus,
    RuntimePackOperationAuthorityError
  >
  readonly acquire?: (input: {
    readonly selectedComputerId: string
    readonly requirement: RuntimePackRequirement
    readonly environment: RuntimePackEnvironment
    readonly trigger: RuntimePackAcquisitionTrigger
    readonly selection?: RuntimePackAcquisitionSelection
  }) => Effect.Effect<
    ReadonlyArray<RuntimePackAcquisitionMemberTicket>,
    RuntimePackOperationAuthorityError
  >
  readonly release?: (input: {
    readonly selectedComputerId: string
    readonly packId: string
  }) => Effect.Effect<"released" | "absent", RuntimePackOperationAuthorityError>
  readonly removeLanded?: (input: {
    readonly selectedComputerId: string
    readonly consumerId: string
    readonly packIds: ReadonlyArray<string>
  }) => Effect.Effect<void, RuntimePackOperationAuthorityError>
  readonly open: (input: {
    readonly owner: RuntimePackGrantOwner
    readonly selectedComputerId: string
    readonly requirements: ReadonlyArray<RuntimePackRequirement>
    readonly environment: RuntimePackEnvironment
    readonly trigger: RuntimePackConvergenceTrigger
    readonly state?: "live" | "recovery"
    readonly preferManaged?: true
  }) => Effect.Effect<
    RuntimePackOperationLease,
    RuntimePackOperationAuthorityError
  >
}

export class RuntimePackOperationAuthority extends Context.Service<
  RuntimePackOperationAuthority,
  RuntimePackOperationAuthorityApi
>()("@outer/distro/RuntimePackOperationAuthority") {}

export class RuntimePackOperationAuthorityError extends Data.TaggedError(
  "RuntimePackOperationAuthorityError",
)<{
  readonly code:
    | "invalid_composition"
    | "wrong_computer"
    | "policy_refused"
    | "convergence_failed"
    | "acquiring"
    | "grant_refused"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

function authorityError(
  code: RuntimePackOperationAuthorityError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackOperationAuthorityError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function canonicalValue(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalValue(entry)]),
  )
}

function fingerprint(value: unknown): `sha256:${string}` {
  const json = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    JSON.stringify(value),
  )
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(canonicalValue(json)))
    .digest("hex")}`
}

function opaqueReference(value: unknown) {
  const json = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    JSON.stringify(value),
  )
  return `rpk_${createHash("sha256")
    .update(JSON.stringify(canonicalValue(json)))
    .digest("base64url")}`
}

function runtimePackTargetForExecutable(
  identity: RuntimeExecutableIdentity,
): Effect.Effect<
  RuntimePackProvisionTarget,
  RuntimePackOperationAuthorityError
> {
  return Schema.decodeUnknownEffect(RuntimePackProvisionTargetSchema)({
    platform: identity.platform,
    architecture: identity.architecture,
    compatibilityTier:
      identity.compatibilityTier === "source-adapter"
        ? "native"
        : identity.compatibilityTier,
  }).pipe(
    Effect.mapError((cause) =>
      authorityError(
        "invalid_composition",
        "Runtime-pack authority requires a supported executable target and compatibility tier.",
        cause,
      ),
    ),
  )
}

export function currentRuntimePackTarget() {
  return Effect.try({
    try: currentRuntimeExecutableIdentity,
    catch: (cause) =>
      authorityError(
        "invalid_composition",
        "Runtime-pack authority could not read the current executable identity.",
        cause,
      ),
  }).pipe(Effect.flatMap(runtimePackTargetForExecutable))
}

export const runtimePackHostEnvironment: Effect.Effect<RuntimePackEnvironment> =
  personalHost.pipe(
    Effect.map((personal) =>
      personal ? ("local" as const) : ("remote" as const),
    ),
  )

export function runtimePackRequirementUnoffered(
  error: RuntimePackOperationAuthorityError,
  requirements: ReadonlyArray<{ readonly packId: string }>,
) {
  if (
    error.code !== "invalid_composition" ||
    !(error.cause instanceof RuntimePackAdmissionError) ||
    error.cause.code !== "missing_dependency"
  )
    return false
  const missingPackId = error.cause.missingPackId
  return requirements.some(({ packId }) => packId === missingPackId)
}

type AdmittedRuntimePackProvisionSource = Effect.Success<
  ReturnType<typeof canonicalRuntimePackProvisionSources>
>[number]

function withNewestOfEachPluginPack(
  candidates: ReadonlyArray<AdmittedRuntimePackProvisionSource>,
) {
  const newest = new Map<string, AdmittedRuntimePackProvisionSource>()
  for (const source of candidates) {
    if (source.sourceKind !== "prepared-bundle") continue
    const pack = `${source.providerId}\0${source.provision.packId}`
    const held = newest.get(pack)
    if (
      held === undefined ||
      runtimePackVersionSatisfies(
        source.provision.version,
        `>=${held.provision.version}`,
      )
    )
      newest.set(pack, source)
  }
  const kept = new Set(newest.values())
  return candidates.filter(
    (source) => source.sourceKind !== "prepared-bundle" || kept.has(source),
  )
}

function withoutUnofferedDependencies(
  candidates: ReadonlyArray<AdmittedRuntimePackProvisionSource>,
) {
  let offered = candidates
  const withdrawn: Array<{
    readonly source: AdmittedRuntimePackProvisionSource
    readonly missingPackIds: ReadonlyArray<string>
  }> = []
  for (;;) {
    const offeredPackIds = new Set(
      offered.map((source) => String(source.provision.packId)),
    )
    const unoffered = offered.filter((source) =>
      source.provision.dependencies.some(
        (dependency) => !offeredPackIds.has(String(dependency.packId)),
      ),
    )
    if (unoffered.length === 0) return { offered, withdrawn }
    for (const source of unoffered)
      withdrawn.push({
        source,
        missingPackIds: source.provision.dependencies
          .map((dependency) => String(dependency.packId))
          .filter((packId) => !offeredPackIds.has(packId)),
      })
    const dropped = new Set(unoffered)
    offered = offered.filter((source) => !dropped.has(source))
  }
}

type RuntimePackCompositionInput = {
  readonly distribution: ProductDistribution
  readonly plugins: ReadonlyArray<RuntimePackOfferingPlugin>
  readonly machineLocal: ReadonlyArray<RuntimePackProvisionSource>
}

let lastComposition:
  | {
      readonly distribution: ProductDistribution
      readonly plugins: ReadonlyArray<RuntimePackOfferingPlugin>
      readonly machineLocal: string
      readonly composition: Effect.Success<
        ReturnType<typeof composeRuntimePacks>
      >
    }
  | undefined

export function prepareRuntimePackComposition(
  input: RuntimePackCompositionInput,
) {
  return Effect.suspend(() => {
    const machineLocal = JSON.stringify(input.machineLocal)
    const last = lastComposition
    if (
      last !== undefined &&
      last.distribution === input.distribution &&
      last.machineLocal === machineLocal &&
      last.plugins.length === input.plugins.length &&
      last.plugins.every((plugin, index) => plugin === input.plugins[index])
    )
      return Effect.succeed(last.composition)
    return composeRuntimePacks(input).pipe(
      Effect.tap((composition) =>
        Effect.sync(() => {
          lastComposition = {
            distribution: input.distribution,
            plugins: input.plugins,
            machineLocal,
            composition,
          }
        }),
      ),
    )
  })
}

function sameElementRefs<T>(
  left: ReadonlyArray<T>,
  right: ReadonlyArray<T>,
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1)
    if (left[i] !== right[i]) return false
  return true
}

type AdmittedProvisionSource = Effect.Success<
  ReturnType<typeof canonicalRuntimePackProvisionSources>
>[number]

const composedByDistribution = new WeakMap<
  ProductDistribution,
  {
    readonly productSources: ReadonlyArray<RuntimePackProvisionSource>
    readonly plugins: ReadonlyArray<RuntimePackOfferingPlugin>
    readonly machineLocal: ReadonlyArray<RuntimePackProvisionSource>
    readonly result: {
      readonly sources: ReadonlyArray<AdmittedProvisionSource>
      readonly compositionFingerprint: `sha256:${string}`
      readonly withdrawn: ReadonlyArray<{
        readonly source: AdmittedProvisionSource
        readonly missingPackIds: ReadonlyArray<string>
      }>
    }
  }
>()

function composeRuntimePacks(input: RuntimePackCompositionInput) {
  return Effect.gen(function* () {
    const productSources = yield* runtimePackProvisionSourcesFromProduct(
      input.distribution,
    )
    const cached = composedByDistribution.get(input.distribution)
    if (
      cached !== undefined &&
      sameElementRefs(cached.productSources, productSources) &&
      sameElementRefs(cached.plugins, input.plugins) &&
      sameElementRefs(cached.machineLocal, input.machineLocal)
    )
      return cached.result
    const declared = new Set(
      input.plugins.flatMap((plugin) =>
        plugin.declaredPackIds.map((packId) => `${plugin.pluginId}\0${packId}`),
      ),
    )
    const admitted = withNewestOfEachPluginPack(
      yield* canonicalRuntimePackProvisionSources([
        ...productSources,
        ...input.plugins.flatMap((plugin) => plugin.sources),
        ...input.machineLocal,
      ]),
    )
    const hostSupplied = (source: (typeof admitted)[number]) =>
      source.sourceKind === "machine-local" ||
      source.sourceKind === "release-server"
    const pinned = (source: (typeof admitted)[number]) =>
      hostSupplied(source) &&
      declared.has(`${source.providerId}\0${source.provision.packId}`)
    const pinnedPackIds = new Set(
      admitted.filter(pinned).map((source) => source.provision.packId),
    )
    const pinnedByHand = new Set(
      admitted
        .filter(
          (source) => source.sourceKind === "machine-local" && pinned(source),
        )
        .map((source) => source.provision.packId),
    )
    const { offered: sources, withdrawn } = withoutUnofferedDependencies(
      admitted.filter((source) =>
        hostSupplied(source)
          ? pinned(source) &&
            !(
              source.sourceKind === "release-server" &&
              pinnedByHand.has(source.provision.packId)
            )
          : !pinnedPackIds.has(source.provision.packId),
      ),
    )
    const compositionFingerprint = fingerprint({
      productId: input.distribution.identity.id,
      productSupplyFingerprint: runtimePackProductSupplyFingerprint(
        input.distribution.runtimePackSupply,
      ),
      sources,
    })
    const result = { sources, compositionFingerprint, withdrawn } as const
    composedByDistribution.set(input.distribution, {
      productSources,
      plugins: input.plugins,
      machineLocal: input.machineLocal,
      result,
    })
    return result
  })
}

function logWithdrawnPacksOnce(
  lastLogged: Ref.Ref<string>,
  composition: Effect.Success<ReturnType<typeof prepareRuntimePackComposition>>,
) {
  return Effect.gen(function* () {
    const { compositionFingerprint, withdrawn } = composition
    if (withdrawn.length === 0) return
    const withdrawalKey = [
      compositionFingerprint,
      ...withdrawn.map(
        ({ source }) => `${source.providerId}\0${source.provision.packId}`,
      ),
    ].join("\n")
    const previous = yield* Ref.getAndSet(lastLogged, withdrawalKey)
    if (previous === withdrawalKey) return
    yield* Effect.forEach(withdrawn, ({ source, missingPackIds }) =>
      Effect.logWarning(
        "Runtime pack is not offered because a pack it depends on is not offered by an installed plugin.",
      ).pipe(
        Effect.annotateLogs({
          packId: source.provision.packId,
          providerId: source.providerId,
          missingPackIds: missingPackIds.join(","),
        }),
      ),
    )
  })
}

function currentRuntimePackComposition(distribution: ProductDistribution) {
  return Effect.gen(function* () {
    const installed = yield* installedRuntimePackPlugins()
    const machineLocal = yield* hostRuntimePackProvisionSources()
    return yield* prepareRuntimePackComposition({
      distribution,
      plugins: installed,
      machineLocal,
    })
  })
}

function admissionRevision(compositionFingerprint: `sha256:${string}`) {
  return Number.parseInt(compositionFingerprint.slice(7, 19), 16) + 1
}

type HeldAdmission = {
  readonly compositionFingerprint: `sha256:${string}`
  readonly inventory: RuntimePackAdmittedInventory
  readonly policy: (typeof RUNTIME_PACK_ENVIRONMENT_POLICIES)[RuntimePackEnvironment]
  readonly productPolicyRevisionId: string
  readonly hostPolicyRevisionId: string
}

const ADMISSION_TABLES = [
  getTableName(outerRuntimePackPolicyRevisions),
  getTableName(outerRuntimePackProvisionRevisions),
]
const ADMISSIONS_KEPT = 64

export function runtimePackOperationAuthorityLayer(
  options: { readonly allowedAmbientRoots?: ReadonlyArray<string> } = {},
) {
  return Layer.effect(
    RuntimePackOperationAuthority,
    Effect.gen(function* () {
      const distribution = yield* ProductDistributionService
      const bundledArtifacts = yield* Effect.serviceOption(
        RuntimeExecutableTargetArtifacts,
      )
      const path = yield* Path
      const fileSystem = yield* FileSystem
      const developerGitPath = yield* darwinDeveloperGitPath()
      const loadedSnapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
      const loadedBinding = yield* Effect.serviceOption(LoadedPluginsBinding)
      const lastLoggedWithdrawal = yield* Ref.make("")
      const currentComposition = currentRuntimePackComposition(
        distribution,
      ).pipe(
        Effect.tap((composition) =>
          logWithdrawnPacksOnce(lastLoggedWithdrawal, composition),
        ),
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Option.isSome(loadedSnapshot)
          ? Effect.provideService(LoadedPluginsSnapshot, loadedSnapshot.value)
          : (effect) => effect,
        Option.isSome(loadedBinding)
          ? Effect.provideService(LoadedPluginsBinding, loadedBinding.value)
          : (effect) => effect,
        Option.isSome(bundledArtifacts)
          ? Effect.provideService(
              RuntimeExecutableTargetArtifacts,
              bundledArtifacts.value,
            )
          : (effect) => effect,
        Effect.mapError((cause) =>
          authorityError(
            "invalid_composition",
            "Runtime-pack composition sources could not be admitted.",
            cause,
          ),
        ),
      )
      const localComputer = yield* LocalComputerIdentity
      const localComputerIdentity = yield* localComputer
        .current()
        .pipe(
          Effect.mapError((cause) =>
            authorityError(
              "invalid_composition",
              "Runtime-pack authority could not resolve the local computer identity.",
              cause,
            ),
          ),
        )
      const repository = yield* RuntimePackRepository
      const convergence = yield* RuntimePackConvergenceService
      const grants = yield* RuntimePackGrantBroker
      const acquisitions = yield* RuntimePackAcquisitionService
      const store = yield* RuntimePackService
      const consumers = yield* RuntimePackConsumerLifecycle
      const semaphore = yield* makePermitsInTurn(1)
      const settlingAcquisitions =
        withRuntimePackAcquisitionsOutsideSupplyMutation({
          withSupplyMutation: repository.withSupplyMutation,
          settling: "wait",
        })
      const startingAcquisitions =
        withRuntimePackAcquisitionsOutsideSupplyMutation({
          withSupplyMutation: repository.withSupplyMutation,
          settling: "none",
        })
      const hostTarget = yield* currentRuntimePackTarget()
      const refusedWhileAcquiring = (
        requirements: ReadonlyArray<RuntimePackRequirement>,
      ) =>
        Effect.gen(function* () {
          if ((yield* RuntimePackAcquisitionPatience) === "wait") return
          for (const { packId } of requirements) {
            if (yield* acquisitions.acquiring({ packId, target: hostTarget }))
              yield* Effect.fail(
                authorityError(
                  "acquiring",
                  `Runtime pack ${packId} is still being installed for this target.`,
                ),
              )
          }
        })
      const requirementClosure = (
        inventory: RuntimePackAdmittedInventory,
        requirements: ReadonlyArray<RuntimePackRequirement>,
      ) => {
        const byId = new Map(
          inventory.provisions.map((provision) => [
            String(provision.packId),
            provision,
          ]),
        )
        const closure = new Set(
          requirements.map((requirement) => requirement.packId),
        )
        const pending = [...closure]
        while (pending.length > 0) {
          const packId = pending.pop()!
          for (const dependency of byId.get(packId)?.dependencies ?? []) {
            if (closure.has(String(dependency.packId))) continue
            closure.add(String(dependency.packId))
            pending.push(String(dependency.packId))
          }
        }
        return inventory.dependencyOrder
          .filter((packId) => closure.has(packId))
          .flatMap((packId) => {
            const provision = byId.get(packId)
            return provision ? [provision] : []
          })
      }
      const ambientRoots =
        options.allowedAmbientRoots === undefined
          ? runtimePackComputerAmbientRoots().pipe(
              Effect.provideService(FileSystem, fileSystem),
            )
          : Effect.succeed(options.allowedAmbientRoots)
      const admissionDatabase = yield* Effect.serviceOption(
        SqliteGatewayDatabase,
      )
      const persistedAdmissions = new Map<
        string,
        { readonly held: HeldAdmission; readonly persistedAt: number }
      >()
      const admit = (input: {
        readonly selectedComputerId: string
        readonly requirements: ReadonlyArray<RuntimePackRequirement>
        readonly environment: RuntimePackEnvironment
        readonly composition?: Effect.Success<typeof currentComposition>
      }) =>
        Effect.gen(function* () {
          if (input.selectedComputerId !== localComputerIdentity.computerId) {
            return yield* Effect.fail(
              authorityError(
                "wrong_computer",
                `Local runtime-pack authority cannot act for selected computer ${input.selectedComputerId}.`,
              ),
            )
          }
          const policy = RUNTIME_PACK_ENVIRONMENT_POLICIES[input.environment]
          const { compositionFingerprint, sources } =
            input.composition ?? (yield* currentComposition)
          const admitted = admitted_({
            selectedComputerId: input.selectedComputerId,
            requirements: input.requirements,
            policy,
            compositionFingerprint,
            sources,
          })
          if (
            Option.isNone(admissionDatabase) ||
            Option.isSome(yield* SqliteTransactionContext)
          )
            return {
              ...(yield* admitted),
              admittedAt: new Date().toISOString(),
            }
          const clock = writeClockOf(admissionDatabase.value)
          const key = canonicalJson([
            input.selectedComputerId,
            input.environment,
            input.requirements,
            compositionFingerprint,
          ])
          const known = persistedAdmissions.get(key)
          if (
            known !== undefined &&
            lastWrittenAt(clock, ADMISSION_TABLES) <= known.persistedAt
          )
            return { ...known.held, admittedAt: new Date().toISOString() }
          const held = yield* admitted
          persistedAdmissions.delete(key)
          persistedAdmissions.set(key, {
            held,
            persistedAt: clock.generation,
          })
          for (const kept of persistedAdmissions.keys()) {
            if (persistedAdmissions.size <= ADMISSIONS_KEPT) break
            persistedAdmissions.delete(kept)
          }
          return { ...held, admittedAt: new Date().toISOString() }
        })
      const admitted_ = (input: {
        readonly selectedComputerId: string
        readonly requirements: ReadonlyArray<RuntimePackRequirement>
        readonly policy: (typeof RUNTIME_PACK_ENVIRONMENT_POLICIES)[RuntimePackEnvironment]
        readonly compositionFingerprint: Effect.Success<
          typeof currentComposition
        >["compositionFingerprint"]
        readonly sources: Effect.Success<typeof currentComposition>["sources"]
      }) =>
        Effect.gen(function* () {
          const { compositionFingerprint, sources, policy } = input
          const inventory = yield* admitRuntimePackProvisions({
            compositionFingerprint,
            sources,
            requirements: input.requirements,
            target: hostTarget,
            policy,
          }).pipe(
            Effect.mapError((cause) =>
              authorityError("invalid_composition", cause.message, cause),
            ),
          )
          const productPolicy = {
            scopeKind: "product" as const,
            scopeId: distribution.identity.id,
            policy,
            policyFingerprint: fingerprint({
              scopeKind: "product",
              scopeId: distribution.identity.id,
              policy,
            }),
          }
          const hostPolicy = {
            scopeKind: "host" as const,
            scopeId: input.selectedComputerId,
            policy,
            policyFingerprint: fingerprint({
              scopeKind: "host",
              scopeId: input.selectedComputerId,
              policy,
            }),
          }
          const admittedAt = new Date().toISOString()
          yield* repository
            .persistAdmission({
              inventory,
              admissionRevision: admissionRevision(compositionFingerprint),
              productPolicy,
              hostPolicy,
              admittedAt,
            })
            .pipe(
              Effect.mapError((cause) =>
                authorityError(
                  "storage_failed",
                  "Runtime-pack admission could not be persisted.",
                  cause,
                ),
              ),
            )
          const held: HeldAdmission = {
            compositionFingerprint,
            inventory,
            policy,
            productPolicyRevisionId: runtimePackPolicyRevisionId(productPolicy),
            hostPolicyRevisionId: runtimePackPolicyRevisionId(hostPolicy),
          }
          return held
        })

      const project: RuntimePackOperationAuthorityApi["project"] = (input) =>
        semaphore.withPermit(
          Effect.gen(function* () {
            const target = hostTarget
            const composition = yield* currentComposition
            const { compositionFingerprint } = composition
            const admitted = yield* admit({
              selectedComputerId: input.selectedComputerId,
              requirements: [input.requirement],
              environment: input.environment,
              composition,
            })
            const activeGenerations = yield* repository
              .activeManagedRealizations({
                selectedComputerId: input.selectedComputerId,
                targetKey: runtimePackTargetKey(target),
                packIds: requirementClosure(admitted.inventory, [
                  input.requirement,
                ]).map(({ packId }) => packId),
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError(
                    "storage_failed",
                    "Active runtime-pack realizations could not be projected.",
                    cause,
                  ),
                ),
              )
            const activeSuffix = activeGenerations
              .map(
                ({ packId, generationFingerprint }) =>
                  `:${packId}@${generationFingerprint}`,
              )
              .join("")
            const operationId = `runtime-pack:status:${input.selectedComputerId}:${input.requirement.packId}:${input.requirement.entrypoint}:${input.action}:${admitted.inventory.inventoryFingerprint}:current-policy${activeSuffix}`
            const outcome = yield* convergence
              .converge({
                operationId,
                idempotencyKey: `${operationId}:${admitted.inventory.inventoryFingerprint}:${input.action}`,
                selectedComputerId: input.selectedComputerId,
                scopeKind: "status",
                scopeId: input.requirement.packId,
                inventory: admitted.inventory,
                target,
                policy: admitted.policy,
                productPolicyRevisionId: admitted.productPolicyRevisionId,
                hostPolicyRevisionId: admitted.hostPolicyRevisionId,
                allowedAmbientRoots: yield* ambientRoots,
                trigger:
                  input.action === "inspect"
                    ? "composition-change"
                    : input.action,
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError("convergence_failed", cause.message, cause),
                ),
              )
            const resolution = outcome.resolutionSet?.resolutions.find(
              (candidate) => candidate.packId === input.requirement.packId,
            )
            const provision = admitted.inventory.provisions.find(
              (candidate) => candidate.packId === input.requirement.packId,
            )
            const dependencyPackIds = [
              ...(provision?.dependencies.map(({ packId }) => packId) ?? []),
            ].sort()
            const selection = yield* repository
              .loadSupplySelection({
                selectedComputerId: input.selectedComputerId,
                packId: input.requirement.packId,
                targetKey: runtimePackTargetKey(target),
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError(
                    "storage_failed",
                    "Runtime-pack supply selection could not be projected.",
                    cause,
                  ),
                ),
              )
            let acquisition: RuntimePackProductStatus["acquisition"] = null
            let acquisitionFailure: RuntimePackAcquisitionFailure | null = null
            for (const member of requirementClosure(admitted.inventory, [
              input.requirement,
            ]).toSorted(
              (left, right) =>
                Number(right.packId === input.requirement.packId) -
                Number(left.packId === input.requirement.packId),
            )) {
              const key = { packId: member.packId, target }
              acquisition = yield* acquisitions.progress(key)
              if (acquisition?.phase === "failed")
                acquisitionFailure =
                  (yield* acquisitions.lastOutcome(key))?.failure ?? null
              if (acquisition) break
            }
            const realization =
              resolution?.mode === "managed"
                ? yield* repository
                    .loadManagedRealization({
                      selectedComputerId: input.selectedComputerId,
                      packId: resolution.packId,
                      generationFingerprint: resolution.witnessFingerprint,
                    })
                    .pipe(
                      Effect.mapError((cause) =>
                        authorityError(
                          "storage_failed",
                          "Runtime-pack realization could not be projected.",
                          cause,
                        ),
                      ),
                    )
                : null
            const diagnostic =
              outcome.failure &&
              outcome.state !== "available" &&
              outcome.state !== "acquiring"
                ? {
                    code: outcome.state,
                    message:
                      acquisitionFailure?.message ?? outcome.failure.message,
                    retryable:
                      acquisitionFailure !== null || outcome.failure.retryable,
                  }
                : null
            const status: RuntimePackProductStatus = {
              schemaVersion: RUNTIME_PACK_PRODUCT_STATUS_SCHEMA_VERSION,
              capability: input.capability,
              capabilityLabel: input.capabilityLabel,
              requirement: input.requirement,
              selectedComputerId: input.selectedComputerId,
              compositionFingerprint,
              policyId: admitted.policy.policyId,
              policyRevision: admitted.policy.policyRevision,
              convergenceRevision: outcome.convergenceRevision,
              state: outcome.state,
              resolutionSetFingerprint:
                outcome.resolutionSet?.resolutionSetFingerprint ?? null,
              resolution: resolution
                ? {
                    packId: resolution.packId,
                    version: resolution.version,
                    mode: resolution.mode,
                    provisionFingerprint: resolution.provisionFingerprint,
                    witnessFingerprint: resolution.witnessFingerprint,
                    dependencyPackIds,
                  }
                : null,
              remediation: outcome.remediation,
              diagnostic,
              actions:
                outcome.state === "corrupt"
                  ? ["repair"]
                  : outcome.state === "available" ||
                      outcome.state === "acquiring" ||
                      outcome.state === "revoked"
                    ? []
                    : ["reconcile"],
              acquisition,
            }
            if (realization?.resolvedVersion)
              Object.assign(status, {
                resolvedVersion: realization.resolvedVersion,
              })
            if (selection && selection.releasedAt === null)
              Object.assign(status, {
                selection: {
                  target: selection.target,
                  reason: selection.reason,
                  selectedAt: selection.selectedAt,
                  lastOutcome: selection.lastOutcome,
                },
              })
            return status
          }),
        )

      const convergeLifecycle: RuntimePackOperationAuthorityApi["converge"] = (
        input,
      ) =>
        semaphore.withPermit(
          Effect.gen(function* () {
            const target = hostTarget
            const admitted = yield* admit(input)
            const operationId = `runtime-pack:lifecycle:${input.selectedComputerId}:${input.scopeKind}:${input.scopeId}:${admitted.inventory.inventoryFingerprint}:${input.trigger}`
            return yield* convergence
              .converge({
                operationId,
                idempotencyKey: operationId,
                selectedComputerId: input.selectedComputerId,
                scopeKind: input.scopeKind,
                scopeId: input.scopeId,
                inventory: admitted.inventory,
                target,
                policy: admitted.policy,
                productPolicyRevisionId: admitted.productPolicyRevisionId,
                hostPolicyRevisionId: admitted.hostPolicyRevisionId,
                allowedAmbientRoots: yield* ambientRoots,
                trigger: input.trigger,
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError("convergence_failed", cause.message, cause),
                ),
              )
          }),
        )

      const open: RuntimePackOperationAuthorityApi["open"] = (providedInput) =>
        semaphore.withPermit(
          Effect.gen(function* () {
            const target = hostTarget
            const input = Object.freeze({
              ...providedInput,
              owner: Object.freeze({ ...providedInput.owner }),
              requirements: Object.freeze(
                providedInput.requirements.map((requirement) =>
                  Object.freeze({ ...requirement }),
                ),
              ),
            })
            const binding = {
              owner: input.owner,
              selectedComputerId: input.selectedComputerId,
              requirements: input.requirements,
              ...(input.preferManaged === true ? { preferManaged: true } : {}),
            }
            const bindingJson = JSON.stringify(
              canonicalValue({ ...binding, environment: input.environment }),
            )
            const bindingId = `runtime-pack-authority:${input.owner.operationKind}:${input.owner.operationId}`
            yield* repository
              .admitComputerRequest({
                requestId: bindingId,
                idempotencyKey: bindingId,
                requestDigest: fingerprint(binding),
                requestJson: bindingJson,
                createdAt: new Date().toISOString(),
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError(
                    "grant_refused",
                    "Runtime-pack operation cannot replace or strip its durable command authority.",
                    cause,
                  ),
                ),
              )
            const admitted = yield* admit(input)
            const { inventory } = admitted
            const policy: RuntimePackPolicy =
              input.preferManaged === true
                ? { ...admitted.policy, modeOrder: ["managed", "ambient"] }
                : admitted.policy
            const operationId = `runtime-pack:${input.owner.operationKind}:${input.owner.operationId}`
            const outcome = yield* convergence
              .converge({
                operationId,
                idempotencyKey: `${operationId}:${inventory.inventoryFingerprint}`,
                selectedComputerId: input.selectedComputerId,
                scopeKind: input.owner.operationKind,
                scopeId: input.owner.operationId,
                inventory,
                target,
                policy,
                productPolicyRevisionId: admitted.productPolicyRevisionId,
                hostPolicyRevisionId: admitted.hostPolicyRevisionId,
                allowedAmbientRoots: yield* ambientRoots,
                trigger: input.trigger,
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError("convergence_failed", cause.message, cause),
                ),
              )
            if (outcome.state !== "available" || !outcome.resolutionSet) {
              return yield* Effect.fail(
                authorityError(
                  outcome.state === "acquiring" && !outcome.failure
                    ? "acquiring"
                    : "convergence_failed",
                  outcome.failure?.message ??
                    (outcome.state === "acquiring"
                      ? "Runtime-pack acquisition is still in progress for this target."
                      : "Runtime-pack convergence did not produce an available resolution set."),
                  outcome,
                ),
              )
            }
            const resolutionSet = outcome.resolutionSet
            const operationRootId = `runtime-pack-root:${input.owner.operationKind}:${input.owner.operationId}`
            yield* repository
              .pinOperationRoot({
                operationRootId,
                operationKind: input.owner.operationKind,
                operationId: input.owner.operationId,
                selectedComputerId: input.selectedComputerId,
                resolutionSetId: `resolution:${resolutionSet.resolutionSetFingerprint}`,
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError(
                    "storage_failed",
                    "Runtime-pack operation root could not be pinned.",
                    cause,
                  ),
                ),
              )
            const requirementKeys = new Set(
              input.requirements.map(
                ({ packId, entrypoint }) => `${packId}\0${entrypoint}`,
              ),
            )
            const resolutionSetFingerprint = yield* Schema.decodeUnknownEffect(
              RuntimePackOperationAddressSchema,
            )(resolutionSet.resolutionSetFingerprint).pipe(
              Effect.mapError((cause) =>
                authorityError(
                  "storage_failed",
                  "Runtime-pack operation resolution identity is malformed.",
                  cause,
                ),
              ),
            )
            const versions = yield* runtimePackOperationVersions(
              resolutionSet,
            ).pipe(
              Effect.provideService(RuntimePackRepository, repository),
              Effect.mapError((cause) =>
                authorityError(
                  "storage_failed",
                  "Runtime-pack executable versions could not be projected.",
                  cause,
                ),
              ),
            )
            const members = yield* Schema.decodeUnknownEffect(
              Schema.Array(RuntimePackOperationMemberSchema),
            )(
              resolutionSet.resolutions.flatMap((resolution) =>
                resolution.entrypoints.flatMap((entrypoint) =>
                  requirementKeys.has(`${resolution.packId}\0${entrypoint}`)
                    ? [
                        {
                          packId: resolution.packId,
                          version: versions.get(resolution.packId),
                          contentAddress: resolution.witnessFingerprint,
                          runtimeRootAddress: resolutionSetFingerprint,
                          entrypoint,
                          grantRef: opaqueReference({
                            operationRootId,
                            resolutionSetFingerprint:
                              resolutionSet.resolutionSetFingerprint,
                            packId: resolution.packId,
                            entrypoint,
                            owner: input.owner,
                            selectedComputerId: input.selectedComputerId,
                          }),
                          resolutionSetFingerprint: resolutionSetFingerprint,
                          supply: { mode: resolution.mode, target },
                        },
                      ]
                    : [],
                ),
              ),
            ).pipe(
              Effect.mapError((cause) =>
                authorityError(
                  "storage_failed",
                  "Runtime-pack operation member identity is malformed.",
                  cause,
                ),
              ),
            )
            const memberByGrantRef = new Map(
              members.map((member) => [member.grantRef, member] as const),
            )
            const releaseOperationRoot = repository
              .releaseOperationRoot({
                operationRootId,
                releasedAt: new Date().toISOString(),
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError(
                    "storage_failed",
                    "Runtime-pack operation root could not be released.",
                    cause,
                  ),
                ),
              )
            const redeem: RuntimePackOperationLease["redeem"] = (redemption) =>
              Effect.gen(function* () {
                const requested = memberByGrantRef.get(redemption.grantRef)
                if (!requested || !redemption.redemptionId.trim()) {
                  return yield* Effect.fail(
                    authorityError(
                      "grant_refused",
                      "Runtime-pack operation grant is not owned by this operation.",
                    ),
                  )
                }
                const redeemed: Array<{
                  readonly packId: string
                  readonly entrypoint: string
                  readonly command: string
                  readonly readPaths: ReadonlyArray<string>
                  readonly executablePaths: ReadonlyArray<string>
                  readonly environment: Readonly<Record<string, string>>
                  readonly release: Effect.Effect<void>
                }> = []
                const releaseRedeemed = Effect.forEach(
                  redeemed,
                  (entry) => entry.release,
                  { discard: true },
                )
                const redeemedAt = yield* Clock.currentTimeMillis
                const redeemAll = Effect.gen(function* () {
                  for (const resolution of resolutionSet.resolutions) {
                    for (const entrypoint of resolution.entrypoints) {
                      const command = yield* grants.redeem({
                        selectedComputerId: input.selectedComputerId,
                        owner: input.owner,
                        resolutionSetFingerprint:
                          resolutionSet.resolutionSetFingerprint,
                        packId: resolution.packId,
                        entrypoint,
                        redeemedAt,
                        ...(redemption.taskPlaceBinding
                          ? {
                              taskPlaceBinding: redemption.taskPlaceBinding,
                            }
                          : {}),
                      })
                      redeemed.push({
                        packId: resolution.packId,
                        entrypoint,
                        command: command.command,
                        readPaths: command.readPaths ?? [command.command],
                        executablePaths: command.executablePaths ?? [
                          command.command,
                        ],
                        environment: command.environment,
                        release: command.release,
                      })
                    }
                  }
                }).pipe(
                  Effect.mapError((cause) =>
                    authorityError(
                      "grant_refused",
                      "Runtime-pack launch grant could not be redeemed.",
                      cause,
                    ),
                  ),
                  Effect.onError(() => releaseRedeemed),
                )
                yield* redeemAll
                const selected = redeemed.find(
                  (entry) =>
                    entry.packId === requested.packId &&
                    entry.entrypoint === requested.entrypoint,
                )
                if (!selected) {
                  yield* releaseRedeemed
                  return yield* Effect.fail(
                    authorityError(
                      "grant_refused",
                      "Runtime-pack resolution set did not redeem the requested entrypoint.",
                    ),
                  )
                }
                const environment: Record<string, string> = {}
                for (const entry of redeemed) {
                  for (const [name, value] of Object.entries(
                    entry.environment,
                  )) {
                    if (
                      environment[name] !== undefined &&
                      environment[name] !== value
                    ) {
                      yield* releaseRedeemed
                      return yield* Effect.fail(
                        authorityError(
                          "grant_refused",
                          `Runtime-pack environment ${name} conflicts across the exact resolution set.`,
                        ),
                      )
                    }
                    environment[name] = value
                  }
                }
                environment.PATH = [
                  ...new Set([
                    ...redeemed.map((entry) => path.dirname(entry.command)),
                    ...(process.platform === "win32"
                      ? []
                      : [...developerGitPath, ...SYSTEM_PATH_DIRECTORIES]),
                  ]),
                ].join(process.platform === "win32" ? ";" : ":")
                return {
                  command: selected.command,
                  readPaths: [
                    ...new Set(redeemed.flatMap((entry) => entry.readPaths)),
                  ],
                  executablePaths: [
                    ...new Set(
                      redeemed.flatMap((entry) => entry.executablePaths),
                    ),
                  ],
                  environment,
                  resolutionSetFingerprint,
                  release: releaseRedeemed,
                }
              })

            return {
              selectedComputerId: input.selectedComputerId,
              owner: input.owner,
              resolutionSet,
              members,
              validateAuthority:
                input.owner.operationKind === "processor-session"
                  ? admit(input).pipe(Effect.asVoid)
                  : undefined,
              redeem,
              release: releaseOperationRoot,
            }
          }),
        )

      const acquire: NonNullable<
        RuntimePackOperationAuthorityApi["acquire"]
      > = (input) =>
        semaphore.withPermit(
          Effect.gen(function* () {
            const target = hostTarget
            const admitted = yield* admit({
              selectedComputerId: input.selectedComputerId,
              requirements: [input.requirement],
              environment: input.environment,
            })
            const acquirable = requirementClosure(admitted.inventory, [
              input.requirement,
            ]).flatMap((provision) => {
              const packPolicy = admitted.policy
              return packPolicy.modeOrder.includes("managed") &&
                selectManagedRuntimePackTarget(provision, target)
                ? [{ provision, packPolicy }]
                : []
            })
            if (
              !acquirable.some(
                ({ provision }) =>
                  provision.packId === input.requirement.packId,
              )
            )
              return yield* Effect.fail(
                authorityError(
                  "policy_refused",
                  `Runtime pack ${input.requirement.packId} has no managed supply this policy may acquire for ${runtimePackTargetKey(target)}.`,
                ),
              )
            if (input.selection)
              yield* repository
                .selectSupply({
                  selectedComputerId: input.selectedComputerId,
                  packId: input.requirement.packId,
                  target,
                  targetKey: runtimePackTargetKey(target),
                  environment: input.environment,
                  capability: input.selection.capability,
                  capabilityLabel: input.selection.capabilityLabel,
                  requirement: input.requirement,
                  reason: input.selection.reason,
                  selectedAt: new Date(
                    yield* Clock.currentTimeMillis,
                  ).toISOString(),
                })
                .pipe(
                  Effect.mapError((cause) =>
                    authorityError(
                      "storage_failed",
                      "Runtime-pack supply selection could not be recorded.",
                      cause,
                    ),
                  ),
                )
            const tickets: Array<RuntimePackAcquisitionMemberTicket> = []
            for (const { provision, packPolicy } of acquirable) {
              const ticket = yield* acquisitions.acquire({
                selectedComputerId: input.selectedComputerId,
                packId: provision.packId,
                target,
                provision,
                policy: packPolicy,
                trigger: input.trigger,
              })
              tickets.push({ ...ticket, packId: provision.packId, target })
            }
            return tickets
          }),
        )

      const release = (
        input: Parameters<
          NonNullable<RuntimePackOperationAuthorityApi["release"]>
        >[0],
      ) =>
        semaphore.withPermit(
          Effect.gen(function* () {
            if (input.selectedComputerId !== localComputerIdentity.computerId)
              return yield* Effect.fail(
                authorityError(
                  "wrong_computer",
                  `Local runtime-pack authority cannot release supply for selected computer ${input.selectedComputerId}.`,
                ),
              )
            const target = hostTarget
            const released = yield* repository
              .releaseSupplySelection({
                selectedComputerId: input.selectedComputerId,
                packId: input.packId,
                targetKey: runtimePackTargetKey(target),
                releasedAt: new Date(
                  yield* Clock.currentTimeMillis,
                ).toISOString(),
              })
              .pipe(
                Effect.mapError((cause) =>
                  authorityError(
                    "storage_failed",
                    "Runtime-pack supply selection could not be released.",
                    cause,
                  ),
                ),
              )
            return { released, target }
          }),
        )

      const removeLanded: NonNullable<
        RuntimePackOperationAuthorityApi["removeLanded"]
      > = (input) =>
        Effect.gen(function* () {
          yield* repository.ensureConsumerRootReleased({
            consumerId: input.consumerId,
            releasedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          for (const packId of input.packIds) {
            const { released, target } = yield* release({
              selectedComputerId: input.selectedComputerId,
              packId,
            })
            if (released === "released")
              yield* acquisitions.cancel({ packId, target })
          }
          const retired = yield* store.retirePacks({ packIds: input.packIds })
          const held = new Set(
            yield* repository.managedGcRoots(input.selectedComputerId),
          )
          yield* repository.awaitHoldRelease({
            selectedComputerId: input.selectedComputerId,
            contentAddresses: retired.filter((address) => held.has(address)),
          })
          yield* store.collectGarbage({
            protectedContentAddresses: [...held],
            onlyContentAddresses: retired,
          })
          yield* consumers.closeCells({
            selectedComputerId: input.selectedComputerId,
            resolutionSetFingerprints:
              yield* repository.resolutionSetsHoldingPacks(input),
            reason: "This computer's runtime pack was removed.",
          })
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackOperationAuthorityError
              ? cause
              : authorityError(
                  "storage_failed",
                  "Landed runtime packs could not be removed.",
                  cause,
                ),
          ),
          repository.withSupplyMutation,
        )

      return RuntimePackOperationAuthority.of({
        removeLanded,
        acquire: (input) => repository.withSupplyMutation(acquire(input)),
        release: (input) =>
          repository.withSupplyMutation(release(input)).pipe(
            Effect.tap(({ released, target }) =>
              released === "released"
                ? acquisitions.cancel({ packId: input.packId, target })
                : Effect.void,
            ),
            Effect.map(({ released }) => released),
          ),
        converge: (input) => settlingAcquisitions(convergeLifecycle(input)),
        project: (input) => startingAcquisitions(project(input)),
        open: (input) =>
          refusedWhileAcquiring(input.requirements).pipe(
            Effect.andThen(settlingAcquisitions(open(input))),
          ),
      })
    }),
  )
}
