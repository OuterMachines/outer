import { Schema } from "effect"
import { Protocol } from "../protocol/index.js"
import {
  RuntimeTelemetrySinkService,
  type RuntimeTelemetrySinkServiceApi,
} from "./service.js"
import {
  TelemetrySinkFlushInputSchema,
  TelemetrySinkRecordInputSchema,
} from "./types.js"

export const TelemetrySinkProtocol = Protocol.make({
  id: "outer.telemetry-sink",
  version: "1.0.0",
  summary:
    "Records structured operational telemetry and flushes buffered sink output.",
  operations: {
    record: {
      summary: "Record one structured telemetry event.",
      request: TelemetrySinkRecordInputSchema,
      response: Schema.Void,
    },
    flush: {
      summary: "Flush buffered telemetry output.",
      request: TelemetrySinkFlushInputSchema,
      response: Schema.Void,
    },
  },
  runtimeService: RuntimeTelemetrySinkService,
  authority: [],
})

export { RuntimeTelemetrySinkService, type RuntimeTelemetrySinkServiceApi }
