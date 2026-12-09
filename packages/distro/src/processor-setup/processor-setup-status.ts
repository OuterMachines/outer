import {
  type ProcessorSetupConnection,
  type ProcessorSetupEntry,
  type ProcessorSetupDeclaration,
  ProcessorSetupDeclarationSchema,
} from "@outer/gate/contracts/processor-setup"
import type { RuntimePackProductStatus } from "@outer/gate/contracts/runtime-packs"
import {
  type ProcessorHarnessEgressRoute,
  ProcessorHarnessEgressRouteDeclarationsSchema,
} from "@outer/services/model"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import { Option, Result, Schema } from "effect"
import { decodeDeclaredUnconfinedHarnessEgress } from "#outer/model-egress/harness-egress-routes"
import {
  type ProviderAuthMethodType,
  providerMethodCredentialKind,
} from "#outer/processor-setup/account-import"
import type { ProcessorSetupSignInObservation } from "#outer/processor-setup/processor-setup-probes"
import { chooseProviderAccountAcrossFamilies } from "#outer/users/provider-account-choice"

export type ProcessorSetupCandidate = {
  readonly pluginId: string
  readonly processorId: string | null
  readonly displayName: string
  readonly description: string | null
  readonly source: "product" | "marketplace"
  readonly default: boolean
  readonly installed: boolean
  readonly enabled: boolean
  readonly marketplace: {
    readonly repoId: string
    readonly bundleId: string
  } | null
  readonly runtimePacks: ReadonlyArray<RuntimePackRequirement>
  readonly setup: ProcessorSetupDeclaration | null
  readonly harnessEgressRoutes: ReadonlyArray<ProcessorHarnessEgressRoute>
  readonly unconfinedEgress: ProcessorUnconfinedEgress | null
  readonly unconfinedEgressIssue: string | null
}

type ProcessorUnconfinedEgress = "ambient" | "brokered"

const ProcessorCapabilitySchema = Schema.Struct({
  type: Schema.Literal("processor"),
  processorId: Schema.Trim.check(Schema.isMinLength(1)),
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  capabilities: Schema.optional(
    Schema.Struct({ liveCall: Schema.optional(Schema.Boolean) }),
  ),
  setup: Schema.optional(Schema.Unknown),
  harnessEgressRoutes: Schema.optional(Schema.Unknown),
  unconfinedEgress: Schema.optional(Schema.Unknown),
})

const decodeHarnessEgressRoutes = Schema.decodeUnknownOption(
  ProcessorHarnessEgressRouteDeclarationsSchema,
)

const ProviderCapabilitiesSchema = Schema.Struct({
  capabilities: Schema.optional(Schema.Array(Schema.Unknown)),
})

type SetupProcessorCapability = {
  readonly processorId: string
  readonly displayName: string | null
  readonly description: string | null
  readonly setup: ProcessorSetupDeclaration | null
  readonly harnessEgressRoutes: ReadonlyArray<ProcessorHarnessEgressRoute>
  readonly unconfinedEgress: ProcessorUnconfinedEgress | null
  readonly unconfinedEgressIssue: string | null
}

export function setupProcessorCapabilities(
  providers: ReadonlyArray<unknown>,
): ReadonlyArray<SetupProcessorCapability> {
  return providers.flatMap((provider) => {
    const decoded = Schema.decodeUnknownOption(ProviderCapabilitiesSchema)(
      provider,
    )
    if (Option.isNone(decoded)) return []
    return (decoded.value.capabilities ?? []).flatMap((capability) => {
      const processor = Schema.decodeUnknownOption(ProcessorCapabilitySchema)(
        capability,
      )
      if (
        Option.isNone(processor) ||
        processor.value.capabilities?.liveCall === true
      )
        return []
      const setup =
        processor.value.setup === undefined
          ? Option.none()
          : Schema.decodeUnknownOption(ProcessorSetupDeclarationSchema)(
              processor.value.setup,
            )
      const harnessEgressRoutes =
        processor.value.harnessEgressRoutes === undefined
          ? []
          : Option.getOrElse(
              decodeHarnessEgressRoutes(processor.value.harnessEgressRoutes),
              () => [],
            )
      const unconfinedEgress =
        processor.value.harnessEgressRoutes === undefined
          ? Result.succeed(null)
          : decodeDeclaredUnconfinedHarnessEgress({
              processorId: processor.value.processorId,
              declared: processor.value.unconfinedEgress,
            })
      return [
        {
          processorId: processor.value.processorId,
          displayName: nonEmpty(processor.value.displayName),
          description: nonEmpty(processor.value.description),
          setup: Option.getOrNull(setup),
          harnessEgressRoutes,
          unconfinedEgress: Result.getOrNull(unconfinedEgress),
          unconfinedEgressIssue: Result.isFailure(unconfinedEgress)
            ? unconfinedEgress.failure
            : null,
        },
      ]
    })
  })
}

function nonEmpty(value: string | null | undefined) {
  const trimmed = value?.trim() ?? ""
  return trimmed.length > 0 ? trimmed : null
}

export function productProcessorCandidates(input: {
  readonly plugins: ReadonlyArray<{
    readonly pluginId: string
    readonly displayName: string
    readonly description: string | null
    readonly providers: ReadonlyArray<unknown>
    readonly runtimePacks: ReadonlyArray<RuntimePackRequirement>
  }>
  readonly lifecycle: ReadonlyArray<{
    readonly pluginId: string
    readonly displayName: string
    readonly description: string | null
    readonly default: boolean
    readonly installed: boolean
    readonly enabled: boolean
  }>
}): ReadonlyArray<ProcessorSetupCandidate> {
  const lifecycle = new Map(
    input.lifecycle.map((plugin) => [plugin.pluginId, plugin]),
  )
  return input.plugins.flatMap((plugin) => {
    const projection = lifecycle.get(plugin.pluginId)
    if (!projection) return []
    const processor = setupProcessorCapabilities(plugin.providers)[0]
    if (!processor) return []
    return [
      {
        pluginId: plugin.pluginId,
        processorId: processor.processorId,
        displayName:
          processor.displayName ?? projection.displayName ?? plugin.displayName,
        description:
          projection.description ?? processor.description ?? plugin.description,
        source: "product" as const,
        default: projection.default,
        installed: projection.installed,
        enabled: projection.enabled,
        marketplace: null,
        runtimePacks: plugin.runtimePacks,
        setup: processor.setup,
        harnessEgressRoutes: processor.harnessEgressRoutes,
        unconfinedEgress: processor.unconfinedEgress,
        unconfinedEgressIssue: processor.unconfinedEgressIssue,
      },
    ]
  })
}

export function installedMarketplaceProcessorCandidates(input: {
  readonly sources: ReadonlyArray<{
    readonly pluginId: string
    readonly providers: ReadonlyArray<unknown>
    readonly runtimePacks?: ReadonlyArray<RuntimePackRequirement>
    readonly trustClass?: "product" | "untrusted"
  }>
  readonly knownPluginIds: ReadonlySet<string>
}): ReadonlyArray<ProcessorSetupCandidate> {
  return input.sources.flatMap((source) => {
    if (source.trustClass === "product") return []
    if (input.knownPluginIds.has(source.pluginId)) return []
    const processor = setupProcessorCapabilities(source.providers)[0]
    if (!processor) return []
    return [
      {
        pluginId: source.pluginId,
        processorId: processor.processorId,
        displayName: processor.displayName ?? source.pluginId,
        description: processor.description,
        source: "marketplace" as const,
        default: false,
        installed: true,
        enabled: true,
        marketplace: null,
        runtimePacks: source.runtimePacks ?? [],
        setup: processor.setup,
        harnessEgressRoutes: processor.harnessEgressRoutes,
        unconfinedEgress: processor.unconfinedEgress,
        unconfinedEgressIssue: processor.unconfinedEgressIssue,
      },
    ]
  })
}

type ProcessorPackObservation = {
  readonly state: RuntimePackProductStatus["state"]
  readonly resolution: {
    readonly mode: "managed" | "ambient"
    readonly version: string
  } | null
  readonly remediation: { readonly summary: string } | null
  readonly diagnostic: { readonly message: string } | null
  readonly requirement: {
    readonly packId: string
    readonly entrypoint: string
  }
  readonly acquisition: RuntimePackProductStatus["acquisition"]
}

function packDownload(status: ProcessorPackObservation) {
  return status.acquisition === null
    ? {}
    : {
        download: {
          packId: status.requirement.packId,
          entrypoint: status.requirement.entrypoint,
          phase: status.acquisition.phase,
          receivedBytes: status.acquisition.receivedBytes,
          expectedBytes: status.acquisition.expectedBytes,
        },
      }
}

export function processorRunnable(input: {
  readonly candidate: ProcessorSetupCandidate
  readonly statuses: ReadonlyArray<ProcessorPackObservation> | null
}): ProcessorSetupEntry["runnable"] {
  if (!input.candidate.installed && input.candidate.source === "marketplace")
    return { state: "unchecked", via: null, version: null, summary: null }
  if (input.candidate.unconfinedEgressIssue !== null)
    return {
      state: "unavailable",
      via: null,
      version: null,
      summary: input.candidate.unconfinedEgressIssue,
    }
  if (input.candidate.runtimePacks.length === 0)
    return { state: "ready", via: "built_in", version: null, summary: null }
  const statuses = input.statuses
  if (statuses === null || statuses.length === 0)
    return { state: "unchecked", via: null, version: null, summary: null }
  const summary =
    statuses
      .map(
        (status) =>
          status.remediation?.summary ?? status.diagnostic?.message ?? null,
      )
      .find((value) => value !== null && value.trim().length > 0) ?? null
  if (statuses.every((status) => status.state === "available")) {
    const primary = statuses[0]?.resolution ?? null
    return {
      state: "ready",
      via:
        primary === null
          ? null
          : primary.mode === "ambient"
            ? "local"
            : "managed",
      version: primary?.version ?? null,
      summary: null,
    }
  }
  const downloading = statuses.find(
    (status) =>
      status.state === "acquiring" ||
      (status.acquisition !== null && status.acquisition.phase !== "failed"),
  )
  if (downloading !== undefined)
    return {
      state: "acquiring",
      via: "managed",
      version: null,
      summary,
      ...packDownload(downloading),
    }
  const failed = statuses.find(
    (status) =>
      status.state !== "available" && status.acquisition?.phase === "failed",
  )
  if (failed !== undefined)
    return {
      state: "unavailable",
      via: null,
      version: null,
      summary: failed.diagnostic?.message ?? summary,
      ...packDownload(failed),
    }
  if (
    statuses.some(
      (status) =>
        status.state === "manual_install_required" ||
        status.state === "acquisition_required",
    )
  )
    return { state: "needs_install", via: null, version: null, summary }
  return { state: "unavailable", via: null, version: null, summary }
}

type ProcessorSetupProvider = {
  readonly id: string
  readonly name: string
  readonly connected: boolean
  readonly credentialType: "api_key" | "oauth" | null
  readonly methods: ReadonlyArray<{
    readonly type: ProviderAuthMethodType
    readonly label: string
    readonly instructions?: string | null | undefined
  }>
  readonly sourcePlugin?: { readonly id: string } | undefined
  readonly accounts?: ReadonlyArray<ProcessorSetupAccount> | undefined
}

type ProcessorSetupAccount = {
  readonly accountProviderId: string
  readonly accountId: string
  readonly providerId: string
  readonly credentialType: "api_key" | "oauth" | null
  readonly connected: boolean
  readonly selectedBy: ReadonlyArray<string>
}

type ProcessorCustody = {
  readonly harness: boolean
  readonly connectedProviderIds: ReadonlyArray<string>
  readonly connections: ReadonlyArray<ProcessorSetupConnection>
}

const CONNECTION_METHODS = (["device_code", "token", "api_key"] as const).map(
  (method) => ({
    credentialKind: providerMethodCredentialKind(method),
    method,
  }),
)

function harnessRouteUsable(
  route: ProcessorSetupCandidate["harnessEgressRoutes"][number],
  accounts: ReadonlyArray<ProcessorSetupAccount>,
  processorId: string,
) {
  const credentialType = chooseProviderAccountAcrossFamilies(
    accounts,
    route.credentialProviderId,
    processorId,
  )?.connection.credentialType
  return (
    credentialType !== undefined &&
    credentialType !== null &&
    route.credentialKinds.includes(credentialType)
  )
}

export function processorCustody(input: {
  readonly candidate: ProcessorSetupCandidate
  readonly providers: ReadonlyArray<ProcessorSetupProvider>
}): ProcessorCustody {
  const routes = input.candidate.harnessEgressRoutes
  const processorId = input.candidate.processorId
  if (routes.length === 0 || processorId === null)
    return {
      harness: false,
      connectedProviderIds: input.providers
        .filter(
          (provider) =>
            provider.connected &&
            provider.sourcePlugin?.id === input.candidate.pluginId,
        )
        .map((provider) => provider.id)
        .sort(),
      connections: [],
    }
  const providers = new Map(
    input.providers.map((provider) => [provider.id, provider]),
  )
  const accounts = input.providers.flatMap(
    (provider) => provider.accounts ?? [],
  )
  const connected = new Set<string>()
  const connections: Array<ProcessorSetupConnection> = []
  for (const route of routes) {
    const provider = providers.get(route.credentialProviderId)
    if (!provider) continue
    if (harnessRouteUsable(route, accounts, processorId))
      connected.add(provider.id)
    for (const { credentialKind, method } of CONNECTION_METHODS) {
      if (!route.credentialKinds.includes(credentialKind)) continue
      const declared = provider.methods.find((item) => item.type === method)
      if (!declared) continue
      if (
        connections.some(
          (connection) =>
            connection.providerId === provider.id &&
            connection.method === method,
        )
      )
        continue
      connections.push({
        providerId: provider.id,
        providerName: provider.name,
        method,
        label: declared.label,
        instructions: nonEmpty(declared.instructions),
      })
    }
  }
  return {
    harness: true,
    connectedProviderIds: [...connected].sort(),
    connections,
  }
}

export function processorSignIn(input: {
  readonly candidate: ProcessorSetupCandidate
  readonly observation: ProcessorSetupSignInObservation | null
  readonly custody: ProcessorCustody
  readonly importableProviderIds: ReadonlyArray<string>
  readonly accountsImported?: boolean
}): ProcessorSetupEntry["signIn"] {
  const { connectedProviderIds, connections } = input.custody
  const accountImport = input.candidate.setup?.accountImport
  const importable =
    accountImport && input.importableProviderIds.length > 0
      ? {
          source: accountImport.source,
          label: accountImport.label,
          providerIds: [...input.importableProviderIds],
          imported: input.accountsImported ?? false,
        }
      : null
  const common = {
    connectedProviderIds: [...connectedProviderIds],
    accountImport: importable,
    connections: [...connections],
  }
  const probe = input.candidate.setup?.signIn
  if (input.custody.harness && connectedProviderIds.length > 0)
    return { state: "signed_in", via: "custody", method: null, ...common }
  if (probe !== undefined) {
    const ambientUsable =
      !input.custody.harness || input.candidate.unconfinedEgress === "ambient"
    const observed = input.observation ?? "unchecked"
    return {
      state:
        observed === "signed_in" && !ambientUsable ? "signed_out" : observed,
      via: observed === "signed_in" && ambientUsable ? "ambient" : null,
      method: probe.method,
      ...common,
    }
  }
  if (connectedProviderIds.length > 0)
    return { state: "signed_in", via: "custody", method: null, ...common }
  return {
    state: importable
      ? "accounts_found"
      : input.candidate.installed
        ? "signed_out"
        : "unchecked",
    via: null,
    method: null,
    ...common,
  }
}

export function processorOnThisComputer(input: {
  readonly installed: boolean | null
  readonly signIn: ProcessorSetupSignInObservation | null
  readonly reported: ProcessorSetupEntry["signIn"]["state"]
}): ProcessorSetupEntry["onThisComputer"] {
  const differs =
    input.signIn !== null &&
    input.signIn !== "unchecked" &&
    input.signIn !== input.reported
  if (input.installed === null && !differs) return undefined
  return differs
    ? { installed: input.installed, signedIn: input.signIn === "signed_in" }
    : { installed: input.installed }
}

export function processorSetupEntry(input: {
  readonly candidate: ProcessorSetupCandidate
  readonly onThisComputer?: ProcessorSetupEntry["onThisComputer"]
  readonly runnable: ProcessorSetupEntry["runnable"]
  readonly signIn: ProcessorSetupEntry["signIn"]
}): ProcessorSetupEntry {
  const { candidate } = input
  return {
    ...(input.onThisComputer === undefined
      ? {}
      : { onThisComputer: input.onThisComputer }),
    pluginId: candidate.pluginId,
    processorId: candidate.processorId,
    displayName: candidate.displayName,
    description: candidate.description,
    source: candidate.source,
    default: candidate.default,
    installed: candidate.installed,
    enabled: candidate.enabled,
    marketplace: candidate.marketplace,
    runnable: input.runnable,
    signIn: input.signIn,
    options: [...(candidate.setup?.options ?? [])],
  }
}
