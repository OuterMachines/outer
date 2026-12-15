import type { AccountAgent } from "@outer/gate/contracts/account-settings"
import type { GatewayProviderAuthListResult } from "@outer/gate/contracts/users-auth"
import type {
  ExecutionSelectionTuple,
  SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import {
  type SpaceExecutionModelScope,
  type SpaceExecutionSetup,
  spaceExecutionChoiceId as choiceIdOf,
} from "@outer/gate/contracts/space-messages"
import type { Mutable } from "effect/Types"
import type {
  ProcessorCatalogEntry,
  ProcessorExecutionModel,
} from "#outer/spaces/services/processor-compatibility"
import type { SpaceModelRouteUnavailable } from "#outer/spaces/services/space-projection/contracts"
import { SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION } from "@outer/gate/contracts/execution-selection"

export const spaceExecutionChoiceId = (route: ProcessorExecutionModel) =>
  choiceIdOf(route.processorId, route.modelRouteRef)

const agentModelKey = (route: {
  readonly accessProviderId: string
  readonly routeId: string
}) => `${route.accessProviderId}/${route.routeId}`

export function agentRoutes(
  routes: ReadonlyArray<ProcessorExecutionModel>,
  agent: AccountAgent,
) {
  const processorIds = new Set(
    agent.harnesses.map((harness) => harness.processorId),
  )
  const offered =
    agent.models === undefined
      ? undefined
      : new Set(agent.models.map(agentModelKey))
  return routes.filter(
    (route) =>
      processorIds.has(route.processorId) &&
      (route.processorLiveCall === true ||
        (offered === undefined
          ? route.availability === "available"
          : offered.has(agentModelKey(route.modelRouteRef)))),
  )
}

function withAgent(
  execution: ExecutionSelectionTuple | undefined,
  agentId: string,
) {
  return execution === undefined ? undefined : { ...execution, agentId }
}

export function withoutAgentIds(
  defaults: SpaceExecutionDefaults,
): SpaceExecutionDefaults {
  const strip = (execution: ExecutionSelectionTuple | undefined) => {
    if (execution === undefined) return undefined
    const { agentId: _agent, ...rest } = execution
    return rest
  }
  const { default: replies, permission, voice, ...rest } = defaults
  const stripped: Mutable<SpaceExecutionDefaults> = { ...rest }
  const kept = {
    default: strip(replies),
    permission: strip(permission),
    voice: strip(voice),
  }
  if (kept.default !== undefined) stripped.default = kept.default
  if (kept.permission !== undefined) stripped.permission = kept.permission
  if (kept.voice !== undefined) stripped.voice = kept.voice
  return stripped
}

export function agentExecutionDefaults(input: {
  readonly agentId: string
  readonly agent: AccountAgent
}): SpaceExecutionDefaults {
  const { agent, agentId } = input
  const roles = {
    default: withAgent(agent.default, agentId),
    permission: withAgent(agent.permission, agentId),
    voice: withAgent(agent.voice, agentId),
  }
  const processorIds = [
    ...new Set([
      ...agent.harnesses.map((harness) => harness.processorId),
      ...[roles.default, roles.permission, roles.voice].flatMap((role) =>
        role === undefined ? [] : [role.processorId],
      ),
    ]),
  ]
  const modelRouteRefs =
    agent.models === undefined
      ? undefined
      : [
          ...new Map(
            [
              ...agent.models,
              ...[roles.default, roles.permission, roles.voice].flatMap(
                (role) => (role === undefined ? [] : [role.modelRouteRef]),
              ),
            ].map((route) => [agentModelKey(route), route]),
          ).values(),
        ]
  const defaults: Mutable<SpaceExecutionDefaults> = {
    schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
    agentId,
    processorSelection: { mode: "selected", processorIds },
    modelSelection:
      modelRouteRefs === undefined || modelRouteRefs.length === 0
        ? { mode: "all" }
        : { mode: "selected", modelRouteRefs },
  }
  if (roles.default !== undefined) defaults.default = roles.default
  if (roles.permission !== undefined) defaults.permission = roles.permission
  if (agent.permissionReviewer !== undefined)
    defaults.permissionReviewer = agent.permissionReviewer
  if (roles.voice !== undefined) defaults.voice = roles.voice
  return defaults
}

const sameRoute = (
  left: { readonly accessProviderId: string; readonly routeId: string },
  right: { readonly accessProviderId: string; readonly routeId: string },
) =>
  left.accessProviderId === right.accessProviderId &&
  left.routeId === right.routeId

export function spaceExecutionModelsInScope(input: {
  readonly routes: ReadonlyArray<ProcessorExecutionModel>
  readonly scope: SpaceExecutionModelScope
  readonly defaults: SpaceExecutionDefaults | undefined
  readonly agent: AccountAgent | undefined
}): ReadonlyArray<ProcessorExecutionModel> {
  if (input.scope === "all") return input.routes
  const { agent, defaults } = input
  const roles = [
    defaults?.default,
    defaults?.permission,
    defaults?.voice,
    agent?.default,
    agent?.permission,
    agent?.voice,
  ].flatMap((role) => (role === undefined ? [] : [role]))
  const selected = [
    ...(defaults?.modelSelection?.mode === "selected"
      ? defaults.modelSelection.modelRouteRefs
      : []),
    ...(agent?.models ?? []),
  ]
  return input.routes.filter(
    (route) =>
      route.availability === "available" ||
      roles.some(
        (role) =>
          role.processorId === route.processorId &&
          sameRoute(role.modelRouteRef, route.modelRouteRef),
      ) ||
      selected.some((model) => sameRoute(model, route.modelRouteRef)),
  )
}

export function spaceExecutionRoleRefusal(
  routes: ReadonlyArray<ProcessorExecutionModel>,
  defaults: SpaceExecutionDefaults,
): string | undefined {
  const routeOf = (execution: ExecutionSelectionTuple | undefined) =>
    execution === undefined
      ? undefined
      : routes.find(
          (route) =>
            route.processorId === execution.processorId &&
            route.modelRouteRef.accessProviderId ===
              execution.modelRouteRef.accessProviderId &&
            route.modelRouteRef.routeId === execution.modelRouteRef.routeId,
        )
  const named = (route: ProcessorExecutionModel) =>
    `${route.displayName} through ${route.processorId}`
  const replies = routeOf(defaults.default)
  if (replies?.processorLiveCall || replies?.permissionOnly)
    return `${named(replies)} cannot answer this Space's turns, so it cannot be its default model.`
  const permission = routeOf(defaults.permission)
  if (permission?.processorLiveCall)
    return `${named(permission)} only holds live calls, so it cannot decide permissions.`
  const voice = routeOf(defaults.voice)
  if (voice !== undefined && !voice.processorLiveCall)
    return `${named(voice)} cannot hold live calls, so it cannot be this Space's thread model.`
  return undefined
}

export function spaceExecutionSetupChoices(
  routes: ReadonlyArray<ProcessorExecutionModel>,
  agentId?: string,
): Pick<SpaceExecutionSetup, "choices" | "permissionChoices"> {
  const choice = (
    route: ProcessorExecutionModel,
  ): SpaceExecutionSetup["choices"][number] => {
    const view: Mutable<SpaceExecutionSetup["choices"][number]> = {
      choiceId: spaceExecutionChoiceId(route),
      processorId: route.processorId,
      providerId:
        route.modelRouteSource === "processor_native"
          ? null
          : route.accessProviderId,
      label: route.displayName,
      available: route.availability === "available",
      modelId: route.modelId,
      modelRouteRef: route.modelRouteRef,
      variants: route.variants,
      speedTiers: route.speedTiers,
    }
    if (route.credentialProviderId)
      view.credentialProviderId = route.credentialProviderId
    if (route.processorLiveCall) view.liveCall = true
    if (agentId !== undefined) view.agentId = agentId
    return view
  }
  const taskRoutes = routes.filter((route) => !route.permissionOnly)
  const permissionRoutes = routes.filter(
    (route) => !route.processorLiveCall && route.modelId !== undefined,
  )
  const sameRoutes =
    taskRoutes.length === permissionRoutes.length &&
    taskRoutes.every((route, index) => route === permissionRoutes[index])
  return {
    choices: taskRoutes.map(choice),
    ...(sameRoutes ? {} : { permissionChoices: permissionRoutes.map(choice) }),
  }
}

export function spaceExecutionSetupProcessors(
  processors: ReadonlyArray<ProcessorCatalogEntry>,
  providers: GatewayProviderAuthListResult["providers"],
  images: ReadonlyMap<string, string>,
  unavailableRoutes: ReadonlyArray<SpaceModelRouteUnavailable>,
  routes: ReadonlyArray<ProcessorExecutionModel> = [],
): SpaceExecutionSetup["processors"] {
  const providerIds = providers.map((provider) => provider.id)
  const signInExpired = new Set(
    providers.flatMap((provider) =>
      provider.accounts?.some(
        (account) =>
          account.connected &&
          account.reconnectRequired &&
          account.providerId === provider.id,
      ) === true
        ? [provider.id]
        : [],
    ),
  )
  return processors.map((processor) => {
    const image =
      processor.pluginId === undefined
        ? undefined
        : images.get(processor.pluginId)
    const failed = unavailableRoutes.flatMap((route) =>
      route.processorId === processor.processorId
        ? [
            {
              routeId: route.routeId,
              credentialProviderId: route.credentialProviderId,
              reason:
                route.reason === "not_connected" &&
                signInExpired.has(route.credentialProviderId)
                  ? ("sign_in_expired" as const)
                  : route.reason,
            },
          ]
        : [],
    )
    const selectable =
      processor.modelRouteSources?.some(
        (source) => source !== "processor_native",
      ) === true
    const offered = routes.filter(
      (route) => route.processorId === processor.processorId,
    )
    const view: Mutable<SpaceExecutionSetup["processors"][number]> = {
      processorId: processor.processorId,
      label: processor.displayName ?? processor.processorId,
      signIn: offered.some((route) => route.availability === "available")
        ? "signed_in"
        : "not_signed_in",
      providerSelection: selectable ? "selectable" : "native",
      providerIds: selectable
        ? providerIds.filter(
            (id) =>
              !processor.modelAccessProviderIds?.length ||
              processor.modelAccessProviderIds.includes(id),
          )
        : [],
    }
    if (image !== undefined) view.image = image
    if (failed.length > 0) view.unavailableRoutes = failed
    const models = offered.map((route) => {
      const model: Mutable<
        NonNullable<SpaceExecutionSetup["processors"][number]["models"]>[number]
      > = {
        modelKey: agentModelKey(route.modelRouteRef),
        label: route.displayName,
        available: route.availability === "available",
        modelRouteRef: route.modelRouteRef,
        variants: route.variants,
        speedTiers: route.speedTiers,
      }
      if (route.credentialProviderId !== undefined)
        model.credentialProviderId = route.credentialProviderId
      if (route.processorLiveCall === true) model.liveCall = true
      if (route.permissionOnly === true) model.permissionOnly = true
      if (route.voices !== undefined) model.voices = route.voices
      return model
    })
    if (models.length > 0) view.models = models
    return view
  })
}

export function spaceExecutionSetupProviders(
  providers: GatewayProviderAuthListResult["providers"],
  images: ReadonlyMap<string, string>,
): SpaceExecutionSetup["providers"] {
  return providers.map((provider) => {
    const image =
      provider.sourcePlugin === undefined
        ? undefined
        : images.get(provider.sourcePlugin.id)
    const shown = {
      id: provider.id,
      name: provider.name,
      connected: provider.connected,
    }
    return image === undefined ? shown : { ...shown, image }
  })
}
