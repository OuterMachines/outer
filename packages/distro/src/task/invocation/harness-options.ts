import { harnessOptionOn } from "@outer/gate/contracts/processor-setup"
import { Effect, Option } from "effect"
import type { ProviderCredentialCatalogApi } from "#outer/credentials/provider-credential-catalog"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { setupProcessorCapabilities } from "#outer/processor-setup/processor-setup-status"

export function declaredHarnessOptions(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
}) {
  return (
    input.sources
      .flatMap((source) => setupProcessorCapabilities(source.providers))
      .find((capability) => capability.processorId === input.processorId)?.setup
      ?.options ?? []
  )
}

export function agentHarnessOptions(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
  readonly agentId: string | undefined
  readonly connectionPersonId: string
  readonly credentialProviderId: string | undefined
  readonly credentials: Option.Option<ProviderCredentialCatalogApi>
}) {
  return Effect.gen(function* () {
    const declared = declaredHarnessOptions(input)
    if (
      declared.length === 0 ||
      input.agentId === undefined ||
      Option.isNone(input.credentials)
    )
      return undefined
    const agent = yield* input.credentials.value
      .agent({
        personId: input.connectionPersonId,
        agentId: input.agentId,
      })
      .pipe(Effect.option)
    if (Option.isNone(agent) || agent.value === undefined) return undefined
    const saved = agent.value.harnesses.find(
      (harness) => harness.processorId === input.processorId,
    )?.options
    const inEffect = declared.filter(
      (option) =>
        harnessOptionOn(option, saved) &&
        (option.signIn === undefined ||
          option.signIn === input.credentialProviderId),
    )
    return inEffect.length === 0
      ? undefined
      : Object.fromEntries(inEffect.map((option) => [option.id, true]))
  })
}
