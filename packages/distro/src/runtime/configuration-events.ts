import { GatewayEventBus } from "@outer/gate"
import { Effect, Option } from "effect"
import { createRuntimeEvent } from "./events.js"

type ConfigurationUpdatedProperties = {
  areas: string[]
  scope: "space" | "user"
  reason?: string
  spaceSlug?: string
}

export function publishRuntimeConfigurationUpdated(input: {
  readonly areas: readonly string[]
  readonly reason?: string
  readonly scope: "space" | "user"
  readonly source: string
  readonly spaceSlug?: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isNone(eventBus)) return

    const properties: ConfigurationUpdatedProperties = {
      areas: [...new Set(input.areas)],
      scope: input.scope,
    }
    if (input.reason) properties.reason = input.reason
    if (input.spaceSlug) properties.spaceSlug = input.spaceSlug

    yield* (eventBus.value.publishTransient ?? eventBus.value.publish)(
      createRuntimeEvent({
        personId: input.personId,
        type: "runtime.configuration.updated",
        source: input.source,
        ...(input.spaceSlug ? { spaceSlug: input.spaceSlug } : {}),
        properties,
      }),
    )
  })
}
