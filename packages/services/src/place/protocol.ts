import {
  ExecutionCellLaunchRequestSchema as PhysicalExecutionLaunchRequestSchema,
  PhysicalExecutionReceiptSchema,
} from "@outer/gate/contracts/execution-host"
import { Schema } from "effect"
import {
  PlaceCapabilityReportSchema,
  PlaceProvider,
  PlaceSuccessorInputSchema,
} from "#services/place/service"
import { Protocol } from "#services/protocol/index"

export const PlaceLaunchProtocolInputSchema = Schema.Struct({
  request: PhysicalExecutionLaunchRequestSchema,
  payload: Schema.optional(Schema.Unknown),
})

export const PlaceLaunchProtocolResponseSchema = Schema.Struct({
  receipt: PhysicalExecutionReceiptSchema,
})

export const PlaceReleaseProtocolInputSchema = Schema.Struct({
  request: PhysicalExecutionLaunchRequestSchema,
  recoveryHandle: Schema.Unknown,
  reason: Schema.Struct({
    code: Schema.NonEmptyString,
    message: Schema.NonEmptyString,
    retryable: Schema.Boolean,
  }),
  handOff: Schema.optional(Schema.Literal(true)),
  keepForChildren: Schema.optional(Schema.Literal(true)),
})

export const PlaceProtocol = Protocol.make({
  id: "outer.place",
  version: "2.0.0",
  summary:
    "Operates a Task-keyed place over a verified physical host and returns validation evidence.",
  operations: {
    capabilities: {
      summary: "Report the host's currently enforceable execution profiles.",
      request: Schema.Void,
      response: PlaceCapabilityReportSchema,
    },
    launch: {
      summary:
        "Open an authenticated place stream and return its physical receipt.",
      request: PlaceLaunchProtocolInputSchema,
      response: PlaceLaunchProtocolResponseSchema,
    },
    launchSuccessor: {
      summary:
        "Launch an admitted Attempt in the place its dependency's finished Attempt handed off, or in a fresh one when that place is gone or the provider keeps none.",
      request: PlaceSuccessorInputSchema,
      response: PlaceLaunchProtocolResponseSchema,
    },
    release: {
      summary:
        "Release one launch's place, live or named by its recovery handle after the supervising runtime restarted, or keep it for the Task that takes it over.",
      request: PlaceReleaseProtocolInputSchema,
      response: Schema.Void,
    },
  },
  authority: [
    { kind: "provider_right", protocol: "outer.place" },
    { kind: "child_run_spawn" },
  ],
  runtimeService: PlaceProvider,
})
