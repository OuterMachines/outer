import { ModelVoicesSchema } from "@outer/gate/contracts/model"
import {
  ModelCapabilitiesSchema,
  ModelRefSchema,
  ModelRouteRefSchema,
} from "@outer/services/model-graph"
import { Schema } from "effect"

export const ModelListPriceSchema = Schema.Struct({
  providerId: Schema.NonEmptyString,
  modelId: Schema.NonEmptyString,
})
export type ModelListPrice = typeof ModelListPriceSchema.Type

export const ProcessorNativeModelSchema = Schema.Struct({
  processorModelId: Schema.NonEmptyString,
  displayName: Schema.optional(Schema.NonEmptyString),
  permissionOnly: Schema.optional(Schema.Literal(true)),
  modelRef: Schema.optional(ModelRefSchema),
  modelRouteRef: Schema.optional(ModelRouteRefSchema),
  listPrice: Schema.optional(ModelListPriceSchema),
  capabilities: Schema.optional(ModelCapabilitiesSchema),
  variants: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  speedTiers: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  voices: Schema.optional(ModelVoicesSchema),
  metadata: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  ),
})

export type ProcessorNativeModel = typeof ProcessorNativeModelSchema.Type

export const ProcessorModelCatalogSchema = Schema.Array(
  ProcessorNativeModelSchema,
).check(
  Schema.makeFilter((models) =>
    new Set(models.map((model) => model.processorModelId)).size ===
    models.length
      ? undefined
      : "Processor model IDs must be unique",
  ),
)

export const ProcessorModelRouteUnavailableSchema = Schema.Struct({
  routeId: Schema.NonEmptyString,
  credentialProviderId: Schema.NonEmptyString,
  reason: Schema.Literals(["not_connected", "discovery_unavailable"]),
  models: ProcessorModelCatalogSchema,
})

export type ProcessorModelRouteUnavailable =
  typeof ProcessorModelRouteUnavailableSchema.Type

export const ProcessorModelDiscoveryResultSchema = Schema.Struct({
  models: ProcessorModelCatalogSchema,
  unavailableRoutes: Schema.Array(ProcessorModelRouteUnavailableSchema),
})

export type ProcessorModelDiscoveryResult =
  typeof ProcessorModelDiscoveryResultSchema.Type
