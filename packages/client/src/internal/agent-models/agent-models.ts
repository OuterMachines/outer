import type {
  AccountAgent,
  AccountAgentHarness,
} from "@outer/gate/contracts/account-settings"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"

export type AgentModelCatalog = SpaceExecutionSetup["processors"]
type CatalogModel = NonNullable<AgentModelCatalog[number]["models"]>[number]
export type AgentModel = CatalogModel & { readonly processorId: string }

export const withAccount = (
  harness: AccountAgentHarness,
  family: string,
  accountId: string | null | undefined,
): AccountAgentHarness => {
  const { [family]: _previous, ...others } = harness.accounts ?? {}
  const accounts =
    accountId === undefined ? others : { ...others, [family]: accountId }
  const { accounts: _accounts, ...rest } = harness
  return Object.keys(accounts).length === 0 ? rest : { ...rest, accounts }
}

export const withOption = (
  harness: AccountAgentHarness,
  option: string,
  on: boolean,
): AccountAgentHarness => ({
  ...harness,
  options: { ...harness.options, [option]: on },
})

export const withRole = (
  agent: AccountAgent,
  role: "default" | "permission",
  execution: ExecutionSelectionTuple | undefined,
): AccountAgent => {
  const { [role]: _previous, ...rest } = agent
  return execution === undefined ? rest : { ...rest, [role]: execution }
}

export const withOfferedModels = (
  agent: AccountAgent,
  allModels: ReadonlyArray<AgentModel>,
  offered: ReadonlyArray<AgentModel>,
  keys: ReadonlyArray<string>,
  on: boolean,
): AccountAgent => {
  const current = new Set(offered.map((candidate) => candidate.modelKey))
  for (const key of keys)
    if (on) current.add(key)
    else current.delete(key)
  const models = allModels
    .filter((candidate) => current.has(candidate.modelKey))
    .map((candidate) => candidate.modelRouteRef)
  const connected = allModels.filter((candidate) => candidate.available)
  const followsConnected =
    connected.length === current.size &&
    connected.every((candidate) => current.has(candidate.modelKey))
  const { models: _models, ...rest } = agent
  return followsConnected ? rest : { ...rest, models }
}

export const agentIdFor = (name: string, taken: ReadonlySet<string>) => {
  const base =
    name
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 48) || "agent"
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

export const modelKey = (route: {
  readonly accessProviderId: string
  readonly routeId: string
}) => `${route.accessProviderId}/${route.routeId}`

export const tupleFor = (
  model: AgentModel,
  previous?: ExecutionSelectionTuple,
): ExecutionSelectionTuple => ({
  processorId: model.processorId,
  modelRouteRef: model.modelRouteRef,
  reasoning:
    previous?.reasoning.kind === "set" &&
    model.variants.includes(previous.reasoning.value)
      ? previous.reasoning
      : { kind: "omit" },
  speed:
    previous?.speed.kind === "service_tier" &&
    model.speedTiers.includes(previous.speed.serviceTierId)
      ? previous.speed
      : { kind: "standard" },
})

export const catalogModels = (
  catalog: AgentModelCatalog,
  processorIds: ReadonlyArray<string>,
): ReadonlyArray<AgentModel> =>
  catalog.flatMap((processor) =>
    processorIds.includes(processor.processorId)
      ? (processor.models ?? []).map((model) => ({
          ...model,
          processorId: processor.processorId,
        }))
      : [],
  )

export const offeredModels = (
  agent: AccountAgent,
  catalog: AgentModelCatalog,
) => {
  const models = catalogModels(
    catalog,
    agent.harnesses.map((harness) => harness.processorId),
  ).filter((model) => model.liveCall !== true && model.permissionOnly !== true)
  const offered =
    agent.models === undefined ? undefined : new Set(agent.models.map(modelKey))
  return models.filter((model) =>
    offered === undefined ? model.available : offered.has(model.modelKey),
  )
}

export const approvalModels = (
  agent: AccountAgent,
  catalog: AgentModelCatalog,
) => {
  const offered = new Set(
    offeredModels(agent, catalog).map((model) => model.modelKey),
  )
  return catalogModels(
    catalog,
    agent.harnesses.map((harness) => harness.processorId),
  ).filter(
    (model) =>
      model.liveCall !== true &&
      (model.permissionOnly === true || offered.has(model.modelKey)),
  )
}

export const voiceModels = (catalog: AgentModelCatalog) =>
  catalogModels(
    catalog,
    catalog.map((processor) => processor.processorId),
  ).filter((model) => model.liveCall === true)

const voicesOf = (
  catalog: AgentModelCatalog,
  execution: ExecutionSelectionTuple | undefined,
) =>
  execution === undefined
    ? undefined
    : voiceModels(catalog).find(
        (model) =>
          model.processorId === execution.processorId &&
          modelKey(model.modelRouteRef) === modelKey(execution.modelRouteRef),
      )?.voices

export const agentVoices = (agent: AccountAgent, catalog: AgentModelCatalog) =>
  voicesOf(catalog, agent.voice)

export const withVoiceModel = (
  agent: AccountAgent,
  execution: ExecutionSelectionTuple | undefined,
  catalog: AgentModelCatalog,
): AccountAgent => {
  const { voice: _voice, speakingVoice, ...rest } = agent
  if (execution === undefined) return rest
  const kept = voicesOf(catalog, execution)?.some(
    (voice) => voice.voiceId === speakingVoice,
  )
  return kept === true && speakingVoice !== undefined
    ? { ...rest, voice: execution, speakingVoice }
    : { ...rest, voice: execution }
}

export const modelProvider = <Provider extends { readonly id: string }>(
  providers: ReadonlyArray<Provider>,
  model: AgentModel,
) => {
  if (model.credentialProviderId !== undefined) {
    const credential = providers.find(
      (provider) => provider.id === model.credentialProviderId,
    )
    if (credential !== undefined) return credential
  }
  const prefix = model.modelRouteRef.routeId.split(":")[0]
  return (
    providers.find((provider) => provider.id === prefix) ??
    providers.find(
      (provider) => provider.id === model.modelRouteRef.accessProviderId,
    )
  )
}

export const mergedCatalog = (
  ...catalogs: ReadonlyArray<AgentModelCatalog>
): AgentModelCatalog => [
  ...new Map(
    catalogs
      .flat()
      .map((processor) => [processor.processorId, processor] as const),
  ).values(),
]

export const AGENT_ROLE_OFF = "off"

export const agentModelValue = (model: {
  readonly processorId: string
  readonly modelRouteRef: {
    readonly accessProviderId: string
    readonly routeId: string
  }
}) => `${model.processorId}/${modelKey(model.modelRouteRef)}`

export const agentModelNames = (model: AgentModel) => [
  model.modelRouteRef.routeId,
  model.modelKey,
  model.label,
]

export const withAddedHarnessModels = (
  agent: AccountAgent,
  previous: AccountAgent,
  catalog: AgentModelCatalog,
): AccountAgent => {
  if (agent.models === undefined) return agent
  const kept = new Set(previous.harnesses.map((harness) => harness.processorId))
  const added = catalogModels(
    catalog,
    agent.harnesses
      .map((harness) => harness.processorId)
      .filter((processorId) => !kept.has(processorId)),
  ).filter(
    (model) =>
      model.available &&
      model.liveCall !== true &&
      model.permissionOnly !== true,
  )
  return {
    ...agent,
    models: [
      ...new Map(
        [...agent.models, ...added.map((model) => model.modelRouteRef)].map(
          (route) => [modelKey(route), route] as const,
        ),
      ).values(),
    ],
  }
}
