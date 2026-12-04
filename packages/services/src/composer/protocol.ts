import {
  ComposerProviderQueryInputSchema,
  ComposerProviderQueryResultSchema,
} from "@outer/gate/contracts/composer"
import { Schema } from "effect"
import { Protocol } from "../protocol/index.js"
import { RuntimeComposerProviderService } from "./service.js"

export const COMPOSER_PROTOCOL_ID = "outer.composer"

export const ComposerProtocol = Protocol.make({
  id: COMPOSER_PROTOCOL_ID,
  version: "1.0.0",
  summary:
    "Contributes schema-validated entries to the host composer registry.",
  operations: {
    query: {
      summary: "Queries entries from one composer source.",
      request: ComposerProviderQueryInputSchema,
      response: ComposerProviderQueryResultSchema,
    },
  },
  settings: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  runtimeService: RuntimeComposerProviderService,
  authority: [],
})
