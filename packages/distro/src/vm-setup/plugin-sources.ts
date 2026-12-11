import type { PlaceTarget } from "@outer/gate/contracts/place"
import type { RuntimePackGuestTarget } from "@outer/gate/contracts/runtime-pack-supply-target"
import {
  type PluginVmSetupManifest,
  type PluginVmSetupSection,
  type SpaceVmSetupPluginSection,
  vmSetupSectionPlatform,
  vmSetupSectionRunsIn,
} from "@outer/gate/contracts/vm-setup"
import { runtimePackGuestCopyRelativePathIssue } from "@outer/gate/contracts/runtime-packs"
import {
  isRuntimePackChannelManagedTarget,
  type RuntimePackProvision,
  type RuntimePackStaticManagedTarget,
} from "@outer/services/runtime-executable"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Context, Effect, Layer, Option } from "effect"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  type LoadedPlugin,
  LoadedPluginsSnapshot,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"

export type VmSetupPluginSource = {
  readonly pluginId: string
  readonly displayName?: string
  readonly vmSetup: PluginVmSetupManifest
  readonly provisions: ReadonlyArray<RuntimePackProvision>
  readonly requiresPlugins: ReadonlyArray<string>
}

const requirementsFirst = (sources: ReadonlyArray<VmSetupPluginSource>) => {
  const byId = new Map(sources.map((source) => [source.pluginId, source]))
  const seen = new Set<string>()
  const ordered: Array<VmSetupPluginSource> = []
  const visit = (source: VmSetupPluginSource) => {
    if (seen.has(source.pluginId)) return
    seen.add(source.pluginId)
    for (const required of [...source.requiresPlugins].sort(
      compareCanonicalText,
    )) {
      const found = byId.get(required)
      if (found !== undefined) visit(found)
    }
    ordered.push(source)
  }
  sources.forEach(visit)
  return ordered
}

type VmSetupPluginSourcesApi = {
  readonly list: (
    spaceId: string,
  ) => Effect.Effect<ReadonlyArray<VmSetupPluginSource>>
}

export class VmSetupPluginSources extends Context.Service<
  VmSetupPluginSources,
  VmSetupPluginSourcesApi
>()("@outer/distro/VmSetupPluginSources") {}

export const pluginVmSetupRunsOn = (target: PlaceTarget | undefined) =>
  target === undefined || target.startsWith("linux")

export const pluginVmSetupRunsOnGuest = (guestTarget: RuntimePackGuestTarget) =>
  guestTarget.platform === "linux"

export const runtimePackGuestTargetKey = (
  guestTarget: RuntimePackGuestTarget,
) =>
  `${guestTarget.platform}-${guestTarget.architecture}-${guestTarget.compatibilityTier}`

export const vmSetupPluginSections = (
  sources: ReadonlyArray<VmSetupPluginSource>,
): ReadonlyArray<SpaceVmSetupPluginSection> => [
  ...sources.flatMap((source) =>
    (source.vmSetup.sections ?? []).map((section) => ({
      phase: "setup" as const,
      pluginId: source.pluginId,
      pluginName: source.displayName ?? source.pluginId,
      sectionId: section.sectionId,
      ...(vmSetupSectionRunsIn(section) === "own-vms"
        ? { runsIn: "own-vms" as const }
        : {}),
      script: section.script,
    })),
  ),
  ...sources.flatMap((source) =>
    (source.vmSetup.bootSections ?? []).map((section) => ({
      phase: "boot" as const,
      pluginId: source.pluginId,
      pluginName: source.displayName ?? source.pluginId,
      sectionId: section.sectionId,
      script: section.script,
    })),
  ),
]

const contributes = (vmSetup: PluginVmSetupManifest | undefined) =>
  vmSetup !== undefined &&
  ((vmSetup.sections?.length ?? 0) > 0 ||
    (vmSetup.bootSections?.length ?? 0) > 0)

export const runsInPluginVmSetup = (section: PluginVmSetupSection) =>
  vmSetupSectionPlatform(section) === "linux"

const setupRun = (vmSetup: PluginVmSetupManifest): PluginVmSetupManifest => {
  const sections = (vmSetup.sections ?? []).filter(runsInPluginVmSetup)
  return sections.length === (vmSetup.sections?.length ?? 0)
    ? vmSetup
    : { ...vmSetup, sections }
}

export const vmSetupPluginSourcesFor = (
  sources: ReadonlyArray<VmSetupPluginSource>,
  placePluginId: string | undefined,
): ReadonlyArray<VmSetupPluginSource> =>
  sources.flatMap((source) => {
    const sections = (source.vmSetup.sections ?? []).filter(
      (section) =>
        vmSetupSectionRunsIn(section) === "space-vms" ||
        source.pluginId === placePluginId,
    )
    if (sections.length === (source.vmSetup.sections?.length ?? 0))
      return [source]
    const vmSetup = { ...source.vmSetup, sections }
    return contributes(vmSetup) ? [{ ...source, vmSetup }] : []
  })

type VmSetupGuestScope = {
  readonly platform: RuntimePackGuestTarget["platform"]
  readonly placePluginId?: string | undefined
}

const sectionsFor = (
  candidate: VmSetupPluginCandidate,
  scope: VmSetupGuestScope,
) =>
  (candidate.vmSetup?.sections ?? []).filter(
    (section) =>
      vmSetupSectionPlatform(section) === scope.platform &&
      (scope.placePluginId === undefined ||
        vmSetupSectionRunsIn(section) === "space-vms" ||
        candidate.pluginId === scope.placePluginId),
  )

export type VmSetupPluginCandidate = Omit<VmSetupPluginSource, "vmSetup"> & {
  readonly origin: "product" | "imported"
  readonly vmSetup: PluginVmSetupManifest | undefined
}

const candidatesAmong = (
  distribution: typeof ProductDistributionService.Service,
  loaded: ReadonlyArray<LoadedPlugin>,
) => {
  const product: Array<VmSetupPluginCandidate> = distribution.plugins.map(
    (plugin) => {
      const listed = `sha256:${plugin.integrity.artifactFingerprint}`
      const copies = loaded.filter(
        (copy) => copy.pluginId === plugin.pluginJson.id,
      )
      const installed =
        plugin.marketplace === undefined ||
        copies.some((copy) => copy.checksum === listed)
          ? undefined
          : copies[0]?.artifact.manifest
      const declared = installed ?? plugin.pluginJson
      return {
        origin: "product" as const,
        pluginId: plugin.pluginJson.id,
        displayName: declared.displayName,
        vmSetup: declared.vmSetup,
        provisions: declared.runtimePackProvisions ?? [],
        requiresPlugins: declared.requiresPlugins ?? [],
      }
    },
  )
  const imported: Array<VmSetupPluginCandidate> = []
  for (const plugin of loaded) {
    if (plugin.product) continue
    const manifest = plugin.artifact.manifest
    imported.push({
      origin: "imported",
      pluginId: manifest.id,
      displayName: manifest.displayName,
      vmSetup: manifest.vmSetup,
      provisions: manifest.runtimePackProvisions ?? [],
      requiresPlugins: manifest.requiresPlugins ?? [],
    })
  }
  const seen = new Set<string>()
  return [...product, ...imported]
    .filter((candidate) => {
      if (seen.has(candidate.pluginId)) return false
      seen.add(candidate.pluginId)
      return true
    })
    .sort((left, right) => compareCanonicalText(left.pluginId, right.pluginId))
}

const listVmSetupPluginCandidates = Effect.gen(function* () {
  return candidatesAmong(
    yield* ProductDistributionService,
    yield* loadedPluginCopies,
  )
})

export const spaceVmSetupPluginCandidates = (spaceId: string) =>
  Effect.gen(function* () {
    const placed = (yield* loadedPluginCopies).filter((copy) =>
      copy.places.some((place) => place.spaceId === spaceId),
    )
    const on = new Set(placed.map((copy) => copy.pluginId))
    return candidatesAmong(yield* ProductDistributionService, placed).map(
      (candidate): VmSetupPluginCandidate =>
        on.has(candidate.pluginId)
          ? candidate
          : { ...candidate, vmSetup: undefined },
    )
  })

export type VmSetupGuestInstallSource =
  | {
      readonly kind: "vm_setup"
      readonly pluginId: string
      readonly sectionId: string
    }
  | {
      readonly kind: "vm_setup_tool"
      readonly pluginId: string
      readonly sectionId: string
      readonly path: string
    }
  | {
      readonly kind: "host_copy"
      readonly pluginId: string
    }

const witnessOnly = (input: {
  readonly provisions: ReadonlyArray<RuntimePackProvision>
  readonly entrypoint: string
}) =>
  input.provisions.length > 0 &&
  input.provisions.every(
    (provision) =>
      provision.managedTargets.length === 0 &&
      provision.ambientWitnesses.some((witness) =>
        witness.requiredEntrypoints.some(
          (entrypoint) => entrypoint === input.entrypoint,
        ),
      ),
  )

const sectionTools = (
  candidates: ReadonlyArray<VmSetupPluginCandidate>,
  scope: VmSetupGuestScope,
  entrypoint: string,
) =>
  candidates
    .flatMap((candidate) =>
      sectionsFor(candidate, scope).flatMap((section) =>
        (section.tools ?? [])
          .filter((tool) => tool.name === entrypoint)
          .map((tool) => ({
            pluginId: candidate.pluginId,
            sectionId: section.sectionId,
            path: tool.path,
          })),
      ),
    )
    .sort(
      (left, right) =>
        compareCanonicalText(left.pluginId, right.pluginId) ||
        compareCanonicalText(left.sectionId, right.sectionId),
    )

const packProvisions = (
  candidates: ReadonlyArray<VmSetupPluginCandidate>,
  packId: string,
) =>
  candidates.flatMap((candidate) =>
    candidate.provisions.filter((provision) => provision.packId === packId),
  )

const RUNTIME_PACK_GUEST_COPY_MAX_FILE_BYTES = 536_870_912

const sameTarget = (
  left: RuntimePackProvision["managedTargets"][number]["target"],
  right: RuntimePackGuestTarget,
) =>
  left.platform === right.platform &&
  left.architecture === right.architecture &&
  left.compatibilityTier === right.compatibilityTier

const copyableTarget = (
  target: RuntimePackProvision["managedTargets"][number],
  entrypoint: string,
): target is RuntimePackStaticManagedTarget =>
  !isRuntimePackChannelManagedTarget(target) &&
  target.entrypoints.some((candidate) => candidate.name === entrypoint) &&
  target.files.every(
    (file) =>
      file.bytes <= RUNTIME_PACK_GUEST_COPY_MAX_FILE_BYTES &&
      runtimePackGuestCopyRelativePathIssue(file.path) === undefined,
  )

export const runtimePackHostCopyTarget = (input: {
  readonly candidates: ReadonlyArray<VmSetupPluginCandidate>
  readonly guestTarget: RuntimePackGuestTarget
  readonly packId: string
  readonly entrypoint: string
}) => {
  if (
    packProvisions(input.candidates, input.packId).some(
      (provision) => provision.revoked,
    )
  ) {
    return null
  }
  for (const candidate of input.candidates)
    for (const provision of candidate.provisions) {
      if (provision.packId !== input.packId || provision.revoked) continue
      const target = provision.managedTargets.find(
        (managed): managed is RuntimePackStaticManagedTarget =>
          sameTarget(managed.target, input.guestTarget) &&
          copyableTarget(managed, input.entrypoint),
      )
      if (target !== undefined)
        return { pluginId: candidate.pluginId, provision, target }
    }
  return null
}

export const runtimePackTargetCarriesFiles = (input: {
  readonly provision: RuntimePackProvision
  readonly target: RuntimePackProvision["managedTargets"][number]["target"]
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly sha256: string
  }>
}) => {
  const declared = input.provision.managedTargets.find(
    (managed) =>
      managed.target.platform === input.target.platform &&
      managed.target.architecture === input.target.architecture &&
      managed.target.compatibilityTier === input.target.compatibilityTier,
  )
  if (declared === undefined || isRuntimePackChannelManagedTarget(declared))
    return false
  const held = new Map(declared.files.map((file) => [file.path, file.sha256]))
  return input.files.every((file) => held.get(file.path) === file.sha256)
}

export const vmSetupGuestInstallSource = (input: {
  readonly candidates: ReadonlyArray<VmSetupPluginCandidate>
  readonly guestTarget: RuntimePackGuestTarget
  readonly placePluginId?: string | undefined
  readonly copiesOnly?: boolean | undefined
  readonly packId: string
  readonly entrypoint: string
}): VmSetupGuestInstallSource | null => {
  const scope = {
    platform: input.guestTarget.platform,
    placePluginId: input.placePluginId,
  }
  const owners = input.candidates.filter((candidate) =>
    candidate.provisions.some((provision) => provision.packId === input.packId),
  )
  const provisions = packProvisions(owners, input.packId)
  if (provisions.some((provision) => provision.revoked)) return null
  if (input.copiesOnly === true) return hostCopySource({ ...input, owners })
  const sections = [
    ...owners,
    ...input.candidates.filter((candidate) => !owners.includes(candidate)),
  ].flatMap((candidate) =>
    sectionsFor(candidate, scope)
      .filter((section) =>
        (section.artifacts ?? []).some(
          (artifact) =>
            artifact.packId === input.packId &&
            artifact.entrypoint === input.entrypoint,
        ),
      )
      .map((section) => ({
        pluginId: candidate.pluginId,
        sectionId: section.sectionId,
      })),
  )
  const section = sections[0]
  if (section !== undefined) return { kind: "vm_setup", ...section }
  if (witnessOnly({ provisions, entrypoint: input.entrypoint })) {
    const tool = sectionTools(input.candidates, scope, input.entrypoint)[0]
    return tool === undefined ? null : { kind: "vm_setup_tool", ...tool }
  }
  if (pluginVmSetupRunsOnGuest(input.guestTarget)) return null
  return hostCopySource({ ...input, owners })
}

const hostCopySource = (input: {
  readonly owners: ReadonlyArray<VmSetupPluginCandidate>
  readonly guestTarget: RuntimePackGuestTarget
  readonly packId: string
  readonly entrypoint: string
}): VmSetupGuestInstallSource | null => {
  const copied = runtimePackHostCopyTarget({
    candidates: input.owners,
    guestTarget: input.guestTarget,
    packId: input.packId,
    entrypoint: input.entrypoint,
  })
  return copied === null
    ? null
    : { kind: "host_copy", pluginId: copied.pluginId }
}

const packProviderName = (
  candidates: ReadonlyArray<VmSetupPluginCandidate>,
  packId: string,
) => {
  const provider = candidates.find((candidate) =>
    candidate.provisions.some((provision) => provision.packId === packId),
  )
  return provider === undefined
    ? null
    : (provider.displayName ?? provider.pluginId)
}

export type VmSetupGuestInstallSourcesApi = {
  readonly resolve: (input: {
    readonly spaceId: string
    readonly guestTarget: RuntimePackGuestTarget
    readonly placePluginId?: string | undefined
    readonly copiesOnly?: boolean | undefined
    readonly requirements: ReadonlyArray<{
      readonly packId: string
      readonly entrypoint: string
    }>
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly packId: string
      readonly entrypoint: string
      readonly source: VmSetupGuestInstallSource | null
      readonly providedBy: string | null
      readonly installableBy: ReadonlyArray<string>
    }>
  >
}

export class VmSetupGuestInstallSources extends Context.Service<
  VmSetupGuestInstallSources,
  VmSetupGuestInstallSourcesApi
>()("@outer/distro/VmSetupGuestInstallSources") {}

const inProduct = Effect.gen(function* () {
  const services = yield* Effect.context<ProductDistributionService>()
  const loadedSnapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
  return <A>(effect: Effect.Effect<A, never, ProductDistributionService>) =>
    effect.pipe(
      Effect.provideContext(services),
      Option.isSome(loadedSnapshot)
        ? Effect.provideService(LoadedPluginsSnapshot, loadedSnapshot.value)
        : (effect) => effect,
    )
})

const declaresTool = (
  candidate: VmSetupPluginCandidate,
  scope: VmSetupGuestScope,
  entrypoint: string,
) =>
  sectionsFor(candidate, scope).some((section) =>
    (section.tools ?? []).some((tool) => tool.name === entrypoint),
  )

const vmSetupToolInstallers = (input: {
  readonly active: ReadonlyArray<VmSetupPluginCandidate>
  readonly every: ReadonlyArray<VmSetupPluginCandidate>
  readonly guestTarget: RuntimePackGuestTarget
  readonly placePluginId?: string | undefined
  readonly packId: string
  readonly entrypoint: string
}) => {
  const scope = {
    platform: input.guestTarget.platform,
    placePluginId: input.placePluginId,
  }
  const provisions = packProvisions(input.every, input.packId)
  if (provisions.some((provision) => provision.revoked)) return []
  if (!witnessOnly({ provisions, entrypoint: input.entrypoint })) return []
  const installing = new Set(
    input.active
      .filter((candidate) => declaresTool(candidate, scope, input.entrypoint))
      .map((candidate) => candidate.pluginId),
  )
  return [
    ...new Set(
      input.every
        .filter(
          (candidate) =>
            !installing.has(candidate.pluginId) &&
            declaresTool(candidate, scope, input.entrypoint),
        )
        .map((candidate) => candidate.displayName ?? candidate.pluginId),
    ),
  ]
}

export const productVmSetupGuestInstallSourcesLayer = Layer.effect(
  VmSetupGuestInstallSources,
  Effect.gen(function* () {
    const provide = yield* inProduct
    return VmSetupGuestInstallSources.of({
      resolve: ({
        spaceId,
        guestTarget,
        placePluginId,
        copiesOnly,
        requirements,
      }) =>
        Effect.all([
          provide(spaceVmSetupPluginCandidates(spaceId)),
          provide(listVmSetupPluginCandidates),
        ]).pipe(
          Effect.map(([listed, every]) =>
            requirements.map(({ packId, entrypoint }) => {
              const source = vmSetupGuestInstallSource({
                candidates: listed,
                guestTarget,
                placePluginId,
                copiesOnly,
                packId,
                entrypoint,
              })
              return {
                packId,
                entrypoint,
                source,
                providedBy: packProviderName(listed, packId),
                installableBy:
                  source === null && copiesOnly !== true
                    ? vmSetupToolInstallers({
                        active: listed,
                        every,
                        guestTarget,
                        placePluginId,
                        packId,
                        entrypoint,
                      })
                    : [],
              }
            }),
          ),
        ),
    })
  }),
)

export const productVmSetupPluginSourcesLayer = Layer.effect(
  VmSetupPluginSources,
  Effect.gen(function* () {
    const provide = yield* inProduct
    return VmSetupPluginSources.of({
      list: (spaceId) =>
        provide(spaceVmSetupPluginCandidates(spaceId)).pipe(
          Effect.map((listed) =>
            requirementsFirst(
              listed.flatMap((candidate) => {
                const vmSetup =
                  candidate.vmSetup === undefined
                    ? undefined
                    : setupRun(candidate.vmSetup)
                return vmSetup === undefined || !contributes(vmSetup)
                  ? []
                  : [{ ...candidate, vmSetup }]
              }),
            ),
          ),
        ),
    })
  }),
)
