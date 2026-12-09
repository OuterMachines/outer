import type { SecureContext } from "node:tls"
import type { Effect, Option, Schema } from "effect"
export type SecureRouteAuthority = () => {
  readonly certificateAuthorityPem: string
  readonly secureContextFor: (hostname: string) => SecureContext
}
export type EnvironmentOnboarding = (input: {
  readonly onboarded: string
}) => Effect.Effect<Schema.Json, string>
export type HarnessBindings = (input: {
  readonly harness: string
}) => Effect.Effect<Schema.Json, string>
export type ScriptedModelAdapterPlugin = (input: {
  readonly id: string
  readonly marketplace: string | undefined
  readonly downloads: string
}) => Effect.Effect<Option.Option<string>, string>
export type EnvironmentDriverExtensions = {
  readonly secureRoute?: SecureRouteAuthority
  readonly webApp?: (distributionRoot: string) => string
  readonly onboarding?: EnvironmentOnboarding
  readonly harnessBindings?: HarnessBindings
  readonly scriptedModelAdapterPlugin?: ScriptedModelAdapterPlugin
}
