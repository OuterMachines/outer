import type { ProcessorNativeCallableManifest } from "@outer/gate/contracts/callable-admission"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"
import {
  attemptHarnessEgressRoutes,
  selectHarnessEgressRoute,
} from "#outer/model-egress/harness-egress-routes"
import {
  agentHarnessOptions,
  declaredHarnessOptions,
} from "#outer/task/invocation/harness-options"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"

function heldHarnessRoute(input: {
  readonly checkOptions: boolean
  readonly task: Pick<TaskView, "identity">
  readonly processorId: string
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly modelRouteId: string
  readonly agentId: string | undefined
}) {
  return Effect.gen(function* () {
    const credentials = yield* Effect.serviceOption(ProviderCredentialCatalog)
    if (Option.isNone(credentials)) return undefined
    const frozen = yield* attemptHarnessEgressRoutes({
      sources: input.sources,
      processorId: input.processorId,
    })
    if (frozen === undefined) return undefined
    const personId = yield* credentials.value.connectionPerson({
      spaceId: input.task.identity.spaceId,
      actingPersonId: input.task.identity.personId,
    })
    const selected = yield* selectHarnessEgressRoute({
      processorId: input.processorId,
      frozen,
      personId,
      actingPersonId: input.task.identity.personId,
      credentials: credentials.value,
      modelRouteId: input.modelRouteId,
      agentId: input.agentId,
      spaceId: input.task.identity.spaceId,
    })
    const options = input.checkOptions
      ? yield* agentHarnessOptions({
          sources: input.sources,
          processorId: input.processorId,
          agentId: input.agentId,
          connectionPersonId: personId,
          credentialProviderId: selected.route.credentialProviderId,
          credentials,
        })
      : undefined
    return { routeId: selected.routeRef.routeId, options }
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function nativeToolsNotHeld(input: {
  readonly task: Pick<TaskView, "identity">
  readonly toolMode: string | undefined
  readonly manifest: Pick<ProcessorNativeCallableManifest, "tools">
  readonly processorId: string
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly modelRouteId: string
  readonly agentId: string | undefined
}) {
  return Effect.gen(function* () {
    const tools = input.manifest.tools
    if (input.toolMode === "none" || input.toolMode === "callables_only")
      return tools.map((tool) => tool.address)
    const declared = tools.some((tool) => tool.image === true)
      ? declaredHarnessOptions(input)
      : []
    const imageOptions = new Set(
      tools
        .filter(
          (tool) =>
            tool.image === true &&
            declared.some((option) => option.id === tool.displayName),
        )
        .map((tool) => tool.displayName),
    )
    const checkOptions = imageOptions.size > 0
    const route =
      checkOptions || tools.some((tool) => tool.routes !== undefined)
        ? yield* heldHarnessRoute({ ...input, checkOptions })
        : undefined
    return tools.flatMap((tool) =>
      (tool.routes !== undefined &&
        (route === undefined || !tool.routes.includes(route.routeId))) ||
      (imageOptions.has(tool.displayName) &&
        route?.options?.[tool.displayName] !== true)
        ? [tool.address]
        : [],
    )
  })
}
