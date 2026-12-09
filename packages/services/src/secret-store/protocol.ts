import { Schema } from "effect"
import { Protocol } from "../protocol/index.js"
import {
  RuntimeSecretStoreService,
  type RuntimeSecretStoreServiceApi,
} from "./service.js"
import {
  SecretStoreGetInputSchema,
  SecretStoreGetOutputSchema,
  SecretStoreListInputSchema,
  SecretStoreListOutputSchema,
  SecretStoreRemoveInputSchema,
  SecretStoreSetInputSchema,
} from "./types.js"

export const SecretStoreProtocol = Protocol.make({
  id: "outer.secret-store",
  version: "1.0.0",
  summary:
    "Provides reference-addressed secret values while enumeration returns refs only.",
  operations: {
    get: {
      summary: "Read one secret value by reference.",
      request: SecretStoreGetInputSchema,
      response: SecretStoreGetOutputSchema,
    },
    set: {
      summary: "Write one secret value by reference.",
      request: SecretStoreSetInputSchema,
      response: Schema.Void,
    },
    remove: {
      summary: "Remove one secret value by reference.",
      request: SecretStoreRemoveInputSchema,
      response: Schema.Void,
    },
    listRefs: {
      summary: "List secret references without returning secret values.",
      request: SecretStoreListInputSchema,
      response: SecretStoreListOutputSchema,
    },
  },
  runtimeService: RuntimeSecretStoreService,
  authority: [{ kind: "provider_right", protocol: "outer.secret-store" }],
})

export { RuntimeSecretStoreService, type RuntimeSecretStoreServiceApi }
