import {
  ModelCatalogContributionSchema,
  type ModelIdentity,
} from "@outer/services/model-graph"
import {
  PRICE_TABLE_SCHEMA_VERSION,
  PriceTableDocument,
  type PriceTableModel,
} from "@outer/services/resource-accounting"
import { Data, Effect, Schema } from "effect"

export const MODELS_DEV_CATALOG_URL = "https://models.dev/api.json?type=all"

const NonNegativeNumber = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ModelsDevCostRates = Schema.Struct({
  input: Schema.optional(NonNegativeNumber),
  output: Schema.optional(NonNegativeNumber),
  cache_read: Schema.optional(NonNegativeNumber),
  cache_write: Schema.optional(NonNegativeNumber),
})
const ModelsDevCost = Schema.Struct({
  ...ModelsDevCostRates.fields,
  tiers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        ...ModelsDevCostRates.fields,
        tier: Schema.Struct({
          type: Schema.String,
          size: NonNegativeNumber.check(Schema.isInt()),
        }),
      }),
    ),
  ),
})

function modelCostRates(cost: Schema.Schema.Type<typeof ModelsDevCostRates>) {
  return {
    input: cost.input,
    output: cost.output,
    cacheRead: cost.cache_read,
    cacheWrite: cost.cache_write,
  }
}

const ModelsDevModelSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  family: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  reasoning: Schema.Boolean,
  tool_call: Schema.Boolean,
  reasoning_options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        values: Schema.optional(Schema.Array(Schema.String)),
      }),
    ),
  ),
  modalities: Schema.Struct({
    input: Schema.Array(Schema.String),
    output: Schema.Array(Schema.String),
  }),
  limit: Schema.Struct({
    context: NonNegativeNumber,
    output: NonNegativeNumber,
  }),
  cost: Schema.optional(ModelsDevCost),
})

export const ModelsDevProviderSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  models: Schema.Record(Schema.String, ModelsDevModelSchema),
}).check(
  Schema.makeFilter((provider) =>
    Object.entries(provider.models).length > 0 &&
    Object.entries(provider.models).every(([id, model]) => id === model.id)
      ? undefined
      : "Expected a nonempty model catalog keyed by exact model IDs",
  ),
)

export class ModelCatalogRefreshError extends Data.TaggedError(
  "ModelCatalogRefreshError",
)<{ readonly message: string; readonly cause?: unknown }> {}

export function modelsDevProvider(document: unknown, providerId: string) {
  return Effect.gen(function* () {
    const catalog = yield* Schema.decodeUnknownEffect(
      Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Json)),
    )(document)
    const provider = catalog[providerId]
    if (provider === undefined)
      return yield* new ModelCatalogRefreshError({
        message: `models.dev has no provider ${providerId}.`,
      })
    const decoded = yield* Schema.decodeUnknownEffect(ModelsDevProviderSchema)(
      provider,
    )
    if (decoded.id !== providerId)
      return yield* new ModelCatalogRefreshError({
        message: `Expected models.dev provider ${providerId}, received ${decoded.id}.`,
      })
    return provider
  })
}

const ModelsDevPricedProviders = Schema.Record(
  Schema.String,
  Schema.Struct({
    models: Schema.Record(
      Schema.String,
      Schema.Struct({ cost: Schema.optional(ModelsDevCost) }),
    ),
  }),
)

export function modelsDevPriceTable(document: unknown) {
  return Effect.gen(function* () {
    const providers = yield* Schema.decodeUnknownEffect(
      ModelsDevPricedProviders,
    )(document)
    return yield* Schema.decodeUnknownEffect(PriceTableDocument)({
      schemaVersion: PRICE_TABLE_SCHEMA_VERSION,
      source: MODELS_DEV_CATALOG_URL,
      providers: Object.fromEntries(
        Object.entries(providers).flatMap(([providerId, provider]) => {
          const models = Object.entries(provider.models).flatMap(
            ([modelId, model]): ReadonlyArray<[string, PriceTableModel]> =>
              model.cost === undefined
                ? []
                : [
                    [
                      modelId,
                      {
                        ...modelCostRates(model.cost),
                        ...(model.cost.tiers
                          ? {
                              tiers: model.cost.tiers
                                .filter((tier) => tier.tier.type === "context")
                                .map((tier) => ({
                                  ...modelCostRates(tier),
                                  inputTokensAbove: tier.tier.size,
                                })),
                            }
                          : {}),
                      },
                    ],
                  ],
          )
          return models.length === 0
            ? []
            : [[providerId, Object.fromEntries(models)]]
        }),
      ),
    })
  })
}

export function modelsDevModelCatalog(snapshot: unknown) {
  const provider = Schema.decodeUnknownSync(ModelsDevProviderSchema)(snapshot)
  const raw = Schema.decodeUnknownSync(
    Schema.Struct({ models: Schema.Record(Schema.String, Schema.Json) }),
  )(snapshot)
  const catalog = Schema.decodeUnknownSync(ModelCatalogContributionSchema)({
    type: "model_catalog",
    catalogId: provider.id,
    displayName: provider.name,
    models: Object.values(provider.models)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((model) => ({
        modelId: model.id,
        displayName: model.name,
        family: model.family,
        description: model.description,
        capabilities: {
          inputModalities: model.modalities.input,
          outputModalities: model.modalities.output,
          toolModes: model.tool_call ? ["function"] : [],
          reasoningFormats: model.reasoning ? ["reasoning"] : [],
          contextWindowTokens: model.limit.context || undefined,
          maxOutputTokens: model.limit.output || undefined,
        },
        variants: (model.reasoning_options ?? [])
          .filter((option) => option.type === "effort")
          .flatMap((option) => option.values ?? [])
          .map((variantId) => ({ variantId })),
        metadata: {
          source: MODELS_DEV_CATALOG_URL,
          credentialProviderId: provider.id,
          status: model.status,
          modelsDev: raw.models[model.id],
          cost: model.cost
            ? {
                ...modelCostRates(model.cost),
                ...(model.cost.tiers
                  ? {
                      tiers: model.cost.tiers
                        .filter((tier) => tier.tier.type === "context")
                        .map((tier) => ({
                          ...modelCostRates(tier),
                          inputTokensAbove: tier.tier.size,
                        })),
                    }
                  : {}),
              }
            : null,
        },
      })),
    metadata: { source: MODELS_DEV_CATALOG_URL },
  })
  return { ...catalog, models: [...catalog.models] }
}

export function nativeProcessorModel(model: ModelIdentity) {
  return {
    processorModelId: model.modelId,
    displayName: model.displayName,
    modelRef: { kind: "model" as const, modelId: model.modelId },
    capabilities: model.capabilities,
    variants: (model.variants ?? []).map((variant) => variant.variantId),
    metadata: model.metadata,
  }
}
