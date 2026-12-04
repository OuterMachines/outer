import {
  ModelRequestSchema,
  ModelResponseSchema,
  ModelTurnEventSchema,
} from "@outer/gate/contracts/model"
import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"
import {
  RuntimeModelProviderService,
  type RuntimeModelProviderServiceApi,
} from "./service.js"

export const MODEL_PROTOCOL_ID = "outer.model"

export const ModelProviderProtocol = Protocol.make({
  id: MODEL_PROTOCOL_ID,
  version: "1.0.0",
  summary:
    "Runs one stateless model turn from portable request data and returns normalized model output.",
  operations: {
    complete: {
      summary: "Run one stateless model turn.",
      request: ModelRequestSchema,
      response: ModelResponseSchema,
    },
    stream: {
      summary: "Run one stateless model turn as normalized turn events.",
      request: ModelRequestSchema,
      response: Schema.Array(ModelTurnEventSchema),
    },
  },
  runtimeService: RuntimeModelProviderService,
  authority: [
    { kind: "model_spend" },
    { kind: "provider_right", protocol: MODEL_PROTOCOL_ID },
  ],
})

export { RuntimeModelProviderService, type RuntimeModelProviderServiceApi }
