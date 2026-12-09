import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"
import {
  RuntimeModelGraphProviderService,
  type RuntimeModelGraphProviderServiceApi,
} from "./service.js"
import {
  ModelGraphProviderDescriptorSchema,
  ModelGraphSnapshotSchema,
} from "./types.js"

export const MODEL_GRAPH_PROTOCOL_ID = "outer.model-graph"

export const ModelGraphProviderProtocol = Protocol.make({
  id: MODEL_GRAPH_PROTOCOL_ID,
  version: "1.0.0",
  summary:
    "Enumerates model identities, access providers, and model routes as a normalized graph snapshot.",
  operations: {
    describe: {
      summary: "Describe the model graph this provider can enumerate.",
      request: Schema.Void,
      response: ModelGraphProviderDescriptorSchema,
    },
    snapshot: {
      summary: "Return the current normalized model graph snapshot.",
      request: Schema.Void,
      response: ModelGraphSnapshotSchema,
    },
  },
  runtimeService: RuntimeModelGraphProviderService,
  authority: [{ kind: "provider_right", protocol: MODEL_GRAPH_PROTOCOL_ID }],
})

export {
  RuntimeModelGraphProviderService,
  type RuntimeModelGraphProviderServiceApi,
}
