import type { Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  SecretStoreGetInput,
  SecretStoreGetOutput,
  SecretStoreListInput,
  SecretStoreListOutput,
  SecretStoreRemoveInput,
  SecretStoreSetInput,
} from "./types.js"

export type RuntimeSecretStoreServiceApi = {
  readonly get: (
    input: SecretStoreGetInput,
  ) => Effect.Effect<SecretStoreGetOutput, Error>
  readonly set: (input: SecretStoreSetInput) => Effect.Effect<void, Error>
  readonly remove: (input: SecretStoreRemoveInput) => Effect.Effect<void, Error>
  readonly listRefs: (
    input?: SecretStoreListInput,
  ) => Effect.Effect<SecretStoreListOutput, Error>
}

export class RuntimeSecretStoreService extends EffectContext.Service<
  RuntimeSecretStoreService,
  RuntimeSecretStoreServiceApi
>()("@outer/services/RuntimeSecretStoreService") {}
