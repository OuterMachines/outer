import type {
  AccountAgent,
  AccountAgentHarness,
} from "@outer/gate/contracts/account-settings"
import type { SpaceExecutionDefaults } from "@outer/gate/contracts/execution-selection"
import {
  harnessOptionOn,
  type ProcessorHarnessOption,
} from "@outer/gate/contracts/processor-setup"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { setupProcessorCapabilities } from "#outer/processor-setup/processor-setup-status"
import {
  agentRoutes,
  spaceExecutionModelsInScope,
} from "#outer/spaces/message-execution-setup"
import type {
  ProcessorCatalogEntry,
  ProcessorExecutionModel,
} from "#outer/spaces/services/processor-compatibility"

export type SpaceAgentHarnessModel = {
  readonly name: string
  readonly model: {
    readonly harness: string
    readonly provider: string
    readonly route: string
  }
  readonly reasoning: ReadonlyArray<string>
  readonly speed: ReadonlyArray<string>
  readonly available: boolean
  readonly signIn?: string
}

export type SpaceAgentHarnessOption = {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly on: boolean
  readonly inEffect: boolean
  readonly signIn?: string
}

export type SpaceAgentHarness = {
  readonly harness: string
  readonly name: string
  readonly signIns: ReadonlyArray<string>
  readonly options: ReadonlyArray<SpaceAgentHarnessOption>
  readonly models: ReadonlyArray<SpaceAgentHarnessModel>
}

export type SpaceAgentSettings =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "agent"; readonly agent: AccountAgent | undefined }

const harnessModel = (
  route: ProcessorExecutionModel,
  harnessSignIn: string | undefined,
): SpaceAgentHarnessModel => {
  const model = {
    name: route.displayName,
    model: {
      harness: route.processorId,
      provider: route.modelRouteRef.accessProviderId,
      route: route.modelRouteRef.routeId,
    },
    reasoning: route.variants,
    speed:
      route.speedTiers.length === 0 ? [] : ["standard", ...route.speedTiers],
    available: route.availability === "available",
  }
  const signIn = route.credentialProviderId ?? harnessSignIn
  return signIn === undefined ? model : { ...model, signIn }
}

const harnessOption = (input: {
  readonly option: ProcessorHarnessOption
  readonly entry: AccountAgentHarness | undefined
  readonly settings: SpaceAgentSettings
  readonly signIns: ReadonlyArray<string>
}): SpaceAgentHarnessOption => {
  const { option } = input
  const on =
    input.settings.kind === "agent" &&
    input.settings.agent !== undefined &&
    harnessOptionOn(option, input.entry?.options)
  const view = {
    id: option.id,
    label: option.label,
    description: option.description,
    on,
    inEffect:
      on &&
      (option.signIn === undefined || input.signIns.includes(option.signIn)),
  }
  return option.signIn === undefined ? view : { ...view, signIn: option.signIn }
}

export function spaceAgentHarnesses(input: {
  readonly processors: ReadonlyArray<ProcessorCatalogEntry>
  readonly routes: ReadonlyArray<ProcessorExecutionModel>
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly unpinned: ReadonlySet<string>
  readonly defaults: SpaceExecutionDefaults | undefined
  readonly settings: SpaceAgentSettings
  readonly signIns: ReadonlyMap<string, string>
}): ReadonlyArray<SpaceAgentHarness> {
  const agent =
    input.settings.kind === "agent" ? input.settings.agent : undefined
  const inScope = spaceExecutionModelsInScope({
    routes: input.routes.filter(
      (route) => !input.unpinned.has(route.processorId),
    ),
    scope: "connected",
    defaults: input.defaults,
    agent,
  })
  const offered = (
    agent === undefined ? inScope : agentRoutes(inScope, agent)
  ).filter(
    (route) =>
      route.permissionOnly !== true && route.processorLiveCall !== true,
  )
  const declared = new Map(
    input.sources
      .flatMap((source) => setupProcessorCapabilities(source.providers))
      .map((capability) => [
        capability.processorId,
        capability.setup?.options ?? [],
      ]),
  )
  return input.processors
    .filter(
      (processor) =>
        processor.liveCall !== true &&
        !input.unpinned.has(processor.processorId) &&
        (agent === undefined ||
          agent.harnesses.some(
            (harness) => harness.processorId === processor.processorId,
          )),
    )
    .map((processor) => {
      const harnessSignIn = input.signIns.get(processor.processorId)
      const models = offered
        .filter((route) => route.processorId === processor.processorId)
        .map((route) => harnessModel(route, harnessSignIn))
      const signIns =
        harnessSignIn === undefined
          ? [
              ...new Set(
                models.flatMap((model) =>
                  model.available && model.signIn !== undefined
                    ? [model.signIn]
                    : [],
                ),
              ),
            ]
          : [harnessSignIn]
      const entry = agent?.harnesses.find(
        (harness) => harness.processorId === processor.processorId,
      )
      return {
        harness: processor.processorId,
        name: processor.displayName ?? processor.processorId,
        signIns,
        options: (declared.get(processor.processorId) ?? []).map((option) =>
          harnessOption({ option, entry, settings: input.settings, signIns }),
        ),
        models,
      }
    })
}
