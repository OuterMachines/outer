import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"
import {
  RuntimeCredentialProviderRegistryService,
  type RuntimeCredentialProviderRegistryServiceApi,
} from "./service.js"
import { CredentialProviderDescriptorSchema } from "./types.js"

export const CREDENTIAL_PROVIDER_REGISTRY_PROTOCOL_ID =
  "outer.credential-provider-registry"

export const CredentialProviderRegistryProtocol = Protocol.make({
  id: CREDENTIAL_PROVIDER_REGISTRY_PROTOCOL_ID,
  version: "1.0.0",
  summary:
    "Enumerates credential provider descriptors for model and service authentication.",
  operations: {
    listCredentialProviders: {
      summary:
        "Return credential provider descriptors available through this registry.",
      request: Schema.Void,
      response: Schema.Array(CredentialProviderDescriptorSchema),
    },
  },
  runtimeService: RuntimeCredentialProviderRegistryService,
  authority: [
    {
      kind: "provider_right",
      protocol: CREDENTIAL_PROVIDER_REGISTRY_PROTOCOL_ID,
    },
  ],
})

export {
  RuntimeCredentialProviderRegistryService,
  type RuntimeCredentialProviderRegistryServiceApi,
}
