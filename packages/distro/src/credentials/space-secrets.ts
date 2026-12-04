import type { SecretName } from "@outer/gate/contracts/account-settings"
import { Context, Data, type Effect, type Redacted } from "effect"

export class SpaceSecretRefused extends Data.TaggedError("SpaceSecretRefused")<{
  readonly code: "not_found" | "custody_unavailable"
  readonly name: string
  readonly message: string
}> {}

export type SpaceSecretsApi = {
  readonly hold: (input: {
    readonly spaceId: string
    readonly name: SecretName
    readonly value: Redacted.Redacted
  }) => Effect.Effect<void, SpaceSecretRefused>
  readonly release: (input: {
    readonly spaceId: string
    readonly name: SecretName
  }) => Effect.Effect<void, SpaceSecretRefused>
  readonly names: (
    spaceId: string,
  ) => Effect.Effect<ReadonlyArray<SecretName>, SpaceSecretRefused>
  readonly use: <A, E, R>(input: {
    readonly spaceId: string
    readonly name: SecretName
    readonly use: (secret: Redacted.Redacted) => Effect.Effect<A, E, R>
  }) => Effect.Effect<A, E | SpaceSecretRefused, R>
}

export class SpaceSecrets extends Context.Service<
  SpaceSecrets,
  SpaceSecretsApi
>()("@outer/distro/SpaceSecrets") {}
