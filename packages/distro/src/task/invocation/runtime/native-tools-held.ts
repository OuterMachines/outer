import type { ProcessorNativeCallableManifest } from "@outer/gate/contracts/callable-admission"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"
import {
  attemptHarnessEgressRoutes,
  selectHarnessEgressRoute,
} from "#outer/model-egress/harness-egress-routes"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { callableToolName } from "#outer/spaces/callable-admission"

function heldHarnessRoute(input: {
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
    })
    return selected.routeRef.routeId
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function nativeToolsNotHeld(input: {
  readonly task: Pick<TaskView, "identity" | "reach" | "outwardEffects">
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
    const outward =
      input.task.reach === "internal"
        ? new Set(
            (input.task.outwardEffects ?? []).map((effect) => effect.tool),
          )
        : undefined
    const route = tools.some((tool) => tool.routes !== undefined)
      ? yield* heldHarnessRoute(input)
      : undefined
    return tools.flatMap((tool) =>
      (outward !== undefined && !outward.has(callableToolName(tool.address))) ||
      (tool.routes !== undefined &&
        (route === undefined || !tool.routes.includes(route)))
        ? [tool.address]
        : [],
    )
  })
}
