import type { ProcessorModelRouteCapability } from "@outer/gate/contracts/execution-selection"
import type { SpaceModelCatalogResult } from "@outer/gate"
import {
  evaluateRouteAvailability,
  ModelRouteRefSchema,
  ModelRefSchema,
  ModelCapabilitiesSchema,
  type ProcessorRouteCompatibility,
  ProcessorRouteCompatibilitySchema,
} from "@outer/services/model-graph"
import {
  type ModelListPrice,
  ModelListPriceSchema,
} from "@outer/services/processor"
import { type ModelVoice, ModelVoicesSchema } from "@outer/gate/contracts/model"
import { type ExecutorClass, ExecutorClassSchema } from "@outer/settlement"
import { ProcessorHarnessEgressRouteSchema } from "@outer/services/model"
import { Schema } from "effect"
import type {
  ModelCatalogCandidate,
  ProviderAuthForModelCatalog,
  SpaceModelBinding,
} from "#outer/spaces/services/space-model-constraints"

type SpaceModelCatalogItem = SpaceModelCatalogResult["models"][number]

const NonEmptyTrimmedStringSchema = Schema.Trim.check(Schema.isMinLength(1))

const ProcessorModelDescriptorSchema = Schema.Struct({
  providerID: NonEmptyTrimmedStringSchema,
  modelID: NonEmptyTrimmedStringSchema,
})
type ProcessorModelDescriptor = Schema.Schema.Type<
  typeof ProcessorModelDescriptorSchema
>

const ProcessorModelConstraintSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("allow_list"),
    values: Schema.Array(NonEmptyTrimmedStringSchema).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("capability_class"),
    values: Schema.Array(NonEmptyTrimmedStringSchema).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("cost_tier"),
    values: Schema.Array(NonEmptyTrimmedStringSchema).check(
      Schema.isMinLength(1),
    ),
  }),
])
type ProcessorModelConstraint = Schema.Schema.Type<
  typeof ProcessorModelConstraintSchema
>

export const ProcessorCatalogEntrySchema = Schema.Struct({
  processorId: NonEmptyTrimmedStringSchema,
  pluginId: Schema.optional(NonEmptyTrimmedStringSchema),
  displayName: Schema.optional(NonEmptyTrimmedStringSchema),
  executorClass: Schema.optional(ExecutorClassSchema),
  harnessId: Schema.optional(NonEmptyTrimmedStringSchema),
  liveCall: Schema.optional(Schema.Literal(true)),
  trustTier: Schema.optional(Schema.Literals(["internal", "native_agent"])),
  claimContract: Schema.optional(Schema.Literals(["structured", "bare_text"])),
  compatibility: Schema.optional(ProcessorRouteCompatibilitySchema),
  modelRouteSources: Schema.optional(
    Schema.Array(
      Schema.Literals([
        "model_graph_provider",
        "model_access_provider",
        "processor_native",
      ]),
    ),
  ),
  modelAccessProviderIds: Schema.optional(
    Schema.Array(NonEmptyTrimmedStringSchema),
  ),
  harnessEgressRoutes: Schema.optional(
    Schema.Array(ProcessorHarnessEgressRouteSchema),
  ),
  processorModels: Schema.optional(
    Schema.Array(
      Schema.Struct({
        processorModelId: NonEmptyTrimmedStringSchema,
        displayName: Schema.optional(NonEmptyTrimmedStringSchema),
        permissionOnly: Schema.optional(Schema.Literal(true)),
        modelRef: Schema.optional(ModelRefSchema),
        modelRouteRef: Schema.optional(ModelRouteRefSchema),
        listPrice: Schema.optional(ModelListPriceSchema),
        capabilities: Schema.optional(ModelCapabilitiesSchema),
        variants: Schema.optional(Schema.Array(NonEmptyTrimmedStringSchema)),
        speedTiers: Schema.optional(Schema.Array(NonEmptyTrimmedStringSchema)),
        voices: Schema.optional(ModelVoicesSchema),
        metadata: Schema.optional(
          Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
        ),
      }),
    ),
  ),
  modelDiscovery: Schema.optional(Schema.Boolean),
  modelConstraints: Schema.optional(
    Schema.Array(ProcessorModelConstraintSchema),
  ),
})
export type ProcessorCatalogEntry = Schema.Schema.Type<
  typeof ProcessorCatalogEntrySchema
>

const ProcessorModelResolutionSchema = Schema.Struct({
  processorId: NonEmptyTrimmedStringSchema,
  modelRouteRef: Schema.optional(ModelRouteRefSchema),
  availability: Schema.Literals(["available", "unavailable"]),
  unavailableReason: Schema.optional(NonEmptyTrimmedStringSchema),
  metadata: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  ),
})
type ProcessorModelResolution = Schema.Schema.Type<
  typeof ProcessorModelResolutionSchema
>

export type ProcessorExecutionModel = SpaceModelCatalogItem & {
  readonly inputModalities?: ReadonlyArray<string>
  readonly credentialProviderId?: string
  readonly permissionOnly?: true
  readonly listPrice?: ModelListPrice
  readonly voices?: ReadonlyArray<ModelVoice>
  readonly modelRouteSource: ProcessorModelRouteCapability["source"]
  readonly processorId: string
  readonly processorExecutorClass?: ExecutorClass
  readonly processorHarnessId?: string
  readonly processorLiveCall?: true
  readonly processorTrustTier?: "internal" | "native_agent"
  readonly processorClaimContract?: "structured" | "bare_text"
}
type ProcessorModelRouteRef = SpaceModelCatalogItem["modelRouteRef"]

function modelKey(
  model: Pick<ProcessorModelDescriptor, "providerID" | "modelID">,
) {
  return `${model.providerID}:${model.modelID}`
}

function catalogModelDescriptor(
  model: Pick<
    SpaceModelCatalogItem,
    "accessProviderId" | "routeId" | "modelId" | "nativeModelId"
  >,
): ProcessorModelDescriptor {
  return {
    providerID: model.accessProviderId,
    modelID: model.modelId ?? model.nativeModelId ?? model.routeId,
  }
}

function catalogModelKey(model: SpaceModelCatalogItem) {
  return modelKey(catalogModelDescriptor(model))
}

function catalogItem(input: {
  readonly candidate: ModelCatalogCandidate
  readonly processor: ProcessorCatalogEntry
}): ProcessorExecutionModel {
  const candidate = input.candidate
  const result: ProcessorExecutionModel = {
    modelRouteSource: "model_access_provider",
    inputModalities: candidate.capabilities?.inputModalities ?? candidate.input,
    accessProviderId: candidate.providerID,
    routeId: candidate.modelRouteRef.routeId,
    modelId: candidate.modelID,
    displayName: candidate.modelID,
    modelRouteRef: candidate.modelRouteRef,
    processorId: input.processor.processorId,
    processorTrustTier: input.processor.trustTier ?? "internal",
    processorClaimContract: input.processor.claimContract ?? "structured",
    availability: candidate.available === false ? "unavailable" : "available",
    ...(candidate.available === false
      ? { unavailableReason: "credential_required" }
      : {}),
    variants: candidate.variants,
    speedTiers: candidate.speedTiers,
    limit: candidate.limit,
  }
  if (input.processor.executorClass)
    Object.assign(result, {
      processorExecutorClass: input.processor.executorClass,
    })
  if (input.processor.harnessId)
    Object.assign(result, { processorHarnessId: input.processor.harnessId })
  if (input.processor.liveCall === true)
    Object.assign(result, { processorLiveCall: true })
  return result
}

function processorNativeCatalogItem(input: {
  readonly processor: ProcessorCatalogEntry
  readonly providerAuthRecords?: ReadonlyArray<ProviderAuthForModelCatalog>
  readonly processorModel: NonNullable<
    ProcessorCatalogEntry["processorModels"]
  >[number]
}): ProcessorExecutionModel {
  const credentialRoutes = input.processor.harnessEgressRoutes ?? []
  const modelRoute = credentialRoutes
    .filter(
      (route) =>
        route.routeId === input.processorModel.processorModelId ||
        input.processorModel.processorModelId.startsWith(`${route.routeId}/`),
    )
    .sort((left, right) => right.routeId.length - left.routeId.length)[0]
  const requiredRoutes = modelRoute ? [modelRoute] : credentialRoutes
  const credentialProviderIds = [
    ...new Set(requiredRoutes.map((route) => route.credentialProviderId)),
  ]
  const available =
    input.providerAuthRecords === undefined ||
    requiredRoutes.length === 0 ||
    requiredRoutes.some((route) =>
      input.providerAuthRecords?.some(
        (account) =>
          account.connected &&
          account.providerId === route.credentialProviderId,
      ),
    )
  const result: ProcessorExecutionModel = {
    modelRouteSource: "processor_native",
    inputModalities: input.processorModel.capabilities?.inputModalities,
    accessProviderId: input.processor.processorId,
    routeId: input.processorModel.processorModelId,
    nativeModelId: input.processorModel.processorModelId,
    modelId: input.processorModel.modelRef?.modelId,
    displayName:
      input.processorModel.displayName ?? input.processorModel.processorModelId,
    modelRouteRef: {
      kind: "model_route",
      accessProviderId: input.processor.processorId,
      routeId: input.processorModel.processorModelId,
    },
    processorId: input.processor.processorId,
    processorTrustTier: input.processor.trustTier ?? "native_agent",
    processorClaimContract: input.processor.claimContract ?? "structured",
    availability: available ? "available" : "unavailable",
    variants: input.processorModel.variants ?? [],
    speedTiers: input.processorModel.speedTiers ?? [],
    limit: input.processorModel.capabilities?.contextWindowTokens
      ? { context: input.processorModel.capabilities.contextWindowTokens }
      : null,
  }
  if (credentialProviderIds.length === 1)
    Object.assign(result, { credentialProviderId: credentialProviderIds[0] })
  if (!available)
    Object.assign(result, { unavailableReason: "credential_required" })
  if (input.processorModel.permissionOnly)
    Object.assign(result, { permissionOnly: true })
  if (input.processorModel.listPrice !== undefined)
    Object.assign(result, { listPrice: input.processorModel.listPrice })
  if (input.processorModel.voices !== undefined)
    Object.assign(result, { voices: input.processorModel.voices })
  if (input.processor.executorClass)
    Object.assign(result, {
      processorExecutorClass: input.processor.executorClass,
    })
  if (input.processor.harnessId)
    Object.assign(result, { processorHarnessId: input.processor.harnessId })
  if (input.processor.liveCall === true)
    Object.assign(result, { processorLiveCall: true })
  return result
}

function modelCostTier(model: ModelCatalogCandidate) {
  const blendedPromptCompletionCost = model.cost.input + model.cost.output
  if (blendedPromptCompletionCost <= 2) return "low"
  if (blendedPromptCompletionCost <= 20) return "standard"
  return "premium"
}

function modelCapabilityClasses(
  model: ModelCatalogCandidate,
): ReadonlySet<string> {
  const classes = new Set<string>()
  if (model.input.includes("text")) classes.add("text")
  if (
    model.input.some((input) => input === "image" || input.startsWith("image/"))
  )
    classes.add("vision")
  if (model.reasoning) classes.add("reasoning")
  if (model.contextWindow >= 32_000) classes.add("large_context")
  if (model.contextWindow >= 128_000) classes.add("long_context")
  if (model.contextWindow >= 200_000) classes.add("extended_context")
  if (model.contextWindow >= 1_000_000) classes.add("million_context")
  if (model.reasoning) {
    for (const variant of model.variants) {
      const normalized = variant.trim().toLowerCase()
      if (normalized) classes.add(`reasoning_${normalized}`)
    }
  }
  return classes
}

function modelMatchesConstraint(input: {
  readonly model: ModelCatalogCandidate
  readonly constraint: ProcessorModelConstraint
}) {
  switch (input.constraint.kind) {
    case "allow_list":
      return input.constraint.values.some(
        (modelId) => modelId.trim() === input.model.modelID,
      )
    case "capability_class": {
      const classes = modelCapabilityClasses(input.model)
      return input.constraint.values.every((modelClass) =>
        classes.has(modelClass.trim().toLowerCase()),
      )
    }
    case "cost_tier":
      return input.constraint.values.some(
        (tier) => tier.trim().toLowerCase() === modelCostTier(input.model),
      )
  }
  return input.constraint satisfies never
}

function modelMatchesConstraints(input: {
  readonly model: ModelCatalogCandidate
  readonly constraints: ReadonlyArray<ProcessorModelConstraint>
}) {
  return input.constraints.every((constraint) =>
    modelMatchesConstraint({ model: input.model, constraint }),
  )
}

function outerModelRouteRefFor(
  model: Pick<
    ModelCatalogCandidate,
    "providerID" | "modelID" | "modelRouteRef"
  >,
): ProcessorModelRouteRef {
  return model.modelRouteRef
}

function processorConsumesRouteSource(input: {
  readonly processor: ProcessorCatalogEntry
  readonly source:
    | "model_graph_provider"
    | "model_access_provider"
    | "processor_native"
}) {
  return new Set(input.processor.modelRouteSources ?? []).has(input.source)
}

function canConsumeOuterModel(input: {
  readonly processor: ProcessorCatalogEntry
  readonly model: ModelCatalogCandidate
}): ProcessorModelResolution {
  const processorId = input.processor.processorId
  if (
    !processorConsumesRouteSource({
      processor: input.processor,
      source: "model_graph_provider",
    }) &&
    !processorConsumesRouteSource({
      processor: input.processor,
      source: "model_access_provider",
    })
  ) {
    return {
      processorId,
      modelRouteRef: outerModelRouteRefFor(input.model),
      availability: "unavailable",
      unavailableReason: "processor_does_not_consume_model_access_routes",
    }
  }
  const modelAccessProviderIds = new Set(
    input.processor.modelAccessProviderIds
      ?.map((id) => id.trim())
      .filter(Boolean) ?? [],
  )
  if (
    modelAccessProviderIds.size > 0 &&
    !modelAccessProviderIds.has(input.model.providerID)
  ) {
    return {
      processorId,
      modelRouteRef: outerModelRouteRefFor(input.model),
      availability: "unavailable",
      unavailableReason: "model_access_provider_not_supported_by_processor",
    }
  }
  if (
    !modelMatchesConstraints({
      model: input.model,
      constraints: input.processor.modelConstraints ?? [],
    })
  ) {
    return {
      processorId,
      modelRouteRef: outerModelRouteRefFor(input.model),
      availability: "unavailable",
      unavailableReason: "model_constraints_not_satisfied_by_processor",
    }
  }
  const routeAvailability = evaluateRouteAvailability({
    route: {
      modelRouteRef: outerModelRouteRefFor(input.model),
      protocols: [...input.model.protocols],
      authMethods: [...input.model.authMethods],
      ...(input.model.capabilities
        ? { capabilities: input.model.capabilities }
        : {}),
    },
    processorCompatibility: {
      ...input.processor.compatibility,
      processorId: processorId,
    } satisfies ProcessorRouteCompatibility,
  })
  if (routeAvailability.status === "unavailable") {
    return {
      processorId,
      modelRouteRef: outerModelRouteRefFor(input.model),
      availability: "unavailable",
      unavailableReason: routeAvailability.unavailableReason,
      ...(routeAvailability.metadata
        ? { metadata: routeAvailability.metadata }
        : {}),
    }
  }
  return {
    processorId,
    modelRouteRef: outerModelRouteRefFor(input.model),
    availability: "available",
  }
}

export function resolveProcessorExecutionCatalog(input: {
  readonly processors: ReadonlyArray<ProcessorCatalogEntry>
  readonly spaceBindings: ReadonlyArray<SpaceModelBinding>
  readonly models: ReadonlyArray<ModelCatalogCandidate>
  readonly providerAuthRecords?: ReadonlyArray<ProviderAuthForModelCatalog>
}): ReadonlyArray<ProcessorExecutionModel> {
  const boundModelKeys = new Set(input.spaceBindings.map(modelKey))
  const models: Array<ProcessorExecutionModel> = []
  for (const processor of input.processors) {
    if (
      processorConsumesRouteSource({ processor, source: "processor_native" })
    ) {
      for (const processorModel of processor.processorModels ?? []) {
        const model = processorNativeCatalogItem({
          processor,
          processorModel,
          providerAuthRecords: input.providerAuthRecords,
        })
        if (
          boundModelKeys.size === 0 ||
          boundModelKeys.has(catalogModelKey(model))
        )
          models.push(model)
      }
    }
    const processorModelsByRoute = new Map<
      string,
      NonNullable<ProcessorCatalogEntry["processorModels"]>[number]
    >()
    for (const entry of processor.processorModels ?? []) {
      if (entry.modelRouteRef === undefined) continue
      const route = `${entry.modelRouteRef.accessProviderId}\u0000${entry.modelRouteRef.routeId}`
      if (!processorModelsByRoute.has(route))
        processorModelsByRoute.set(route, entry)
    }
    for (const model of input.models) {
      const discovered = processorModelsByRoute.get(
        `${model.modelRouteRef.accessProviderId}\u0000${model.modelRouteRef.routeId}`,
      )
      if (processor.modelDiscovery && !discovered) continue
      if (boundModelKeys.size > 0 && !boundModelKeys.has(modelKey(model)))
        continue
      if (
        canConsumeOuterModel({ processor, model }).availability === "available"
      )
        models.push(
          catalogItem({
            candidate: discovered
              ? {
                  ...model,
                  capabilities: {
                    ...model.capabilities,
                    inputModalities:
                      discovered.capabilities?.inputModalities ??
                      model.capabilities?.inputModalities,
                  },
                  variants: discovered.variants ?? model.variants,
                  speedTiers: discovered.speedTiers ?? model.speedTiers,
                }
              : model,
            processor,
          }),
        )
    }
  }
  return models.sort((left, right) => {
    if (
      left.processorId === right.processorId &&
      left.processorLiveCall &&
      right.processorLiveCall
    ) {
      const routes =
        input.processors.find(
          (processor) => processor.processorId === left.processorId,
        )?.harnessEgressRoutes ?? []
      const preference =
        routes.findIndex((route) => route.routeId === left.routeId) -
        routes.findIndex((route) => route.routeId === right.routeId)
      if (preference !== 0) return preference
    }
    return `${left.processorId}:${left.accessProviderId}:${left.routeId}`.localeCompare(
      `${right.processorId}:${right.accessProviderId}:${right.routeId}`,
    )
  })
}
