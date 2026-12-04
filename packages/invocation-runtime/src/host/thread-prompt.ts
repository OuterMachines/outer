/* oxlint-disable typescript-eslint/no-unsafe-type-assertion, outer-anti-slop/require-safety-comment-for-type-assertion -- SAFETY: this owner decodes thread-prompt input before adapting its closed protocol values to the runner model's external message representation. */
import type { RunnerModel } from "@outer/invocation-runtime-protocol"
import type { ProcessorThreadPrompt } from "@outer/processor"
import { ModelRouteRefSchema } from "@outer/services/model-graph"
import {
  ProcessorExecutionCommitSchema,
  type SandboxModelProviderMetadata,
} from "@outer/services/sandbox/runner"
import { Option, Predicate, Schema } from "effect"

import type { ThreadPromptContext } from "../types/index.js"
import type { AttemptModelRegistry } from "./invocation-session.js"

const CanonicalThreadPromptCarrierSchema = Schema.Struct({
  processorExecutionCommit: ProcessorExecutionCommitSchema,
  model: Schema.Struct({ providerID: Schema.String, modelID: Schema.String }),
  modelRouteRef: ModelRouteRefSchema,
  legacyProviderControls: Schema.Literal(false),
}).check(
  Schema.makeFilter((carrier) => {
    const selection = carrier.processorExecutionCommit.decision.selection
    const route = selection.execution.modelRouteRef
    return carrier.model.providerID !== route.accessProviderId ||
      carrier.model.modelID !== selection.modelId ||
      carrier.modelRouteRef.accessProviderId !== route.accessProviderId ||
      carrier.modelRouteRef.routeId !== route.routeId
      ? "Thread prompt carrier must match its committed Processor model and route."
      : undefined
  }),
)

type ThreadPromptSchemaFormat = Extract<
  NonNullable<ProcessorThreadPrompt["format"]>,
  { type: "schema" }
>

function isThreadPromptSchema(
  value: unknown,
): value is ThreadPromptSchemaFormat["schema"] {
  return Schema.isSchema(value)
}

type RunnerModelWithSpeedMetadata = RunnerModel & {
  speedTiers?: string[]
  speedTierMappings?: Record<string, string>
}
type ModelRegistryWithModels = AttemptModelRegistry & {
  models?: RunnerModel[]
}

function toString(value: unknown): string | undefined {
  return Predicate.isString(value) ? value : undefined
}

function toNumber(value: unknown): number | undefined {
  if (Predicate.isNumber(value) && Number.isFinite(value)) {
    return value
  }
  if (Predicate.isString(value)) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function normalizeBoolean(value: unknown): boolean | undefined {
  return Predicate.isBoolean(value) ? value : undefined
}

function isModelAvailable(input: {
  modelRegistry: AttemptModelRegistry
  providerID: string
  modelID: string
}): boolean {
  return input.modelRegistry
    .getAvailable()
    .some(
      (model: { provider: string; id: string }) =>
        model.provider === input.providerID && model.id === input.modelID,
    )
}

function normalizePromptProviderID(providerID: string): string {
  return providerID.trim().toLowerCase()
}

function normalizeThreadPromptModel(
  value: unknown,
): ThreadPromptContext["model"] | undefined {
  const record = Predicate.isObject(value) ? value : undefined
  if (!record) return undefined

  const providerID = toString(record.providerID)?.trim()
  const modelID = toString(record.modelID)?.trim()
  if (!providerID || !modelID) return undefined

  return {
    providerID,
    modelID,
  }
}

function modelMetadataKey(input: { providerID: string; modelID: string }) {
  return `${normalizePromptProviderID(input.providerID)}/${input.modelID.trim()}`
}

function normalizeMetadataSpeedTiers(value: unknown): string[] | undefined {
  if (!Predicate.isObjectOrArray(value) || !Array.isArray(value))
    return undefined

  const tiers = Array.from(
    new Set(
      value
        .map((tier) => (Predicate.isString(tier) ? tier.trim() : ""))
        .filter(Boolean),
    ),
  )
  return tiers.length > 0 ? tiers : undefined
}

function normalizeMetadataSpeedTierMappings(
  value: unknown,
): Record<string, string> | undefined {
  if (!Predicate.isObject(value)) return undefined

  const mappings = Object.fromEntries(
    Object.entries(value)
      .map(([tier, requestTier]) => [
        tier.trim().toLowerCase(),
        Predicate.isString(requestTier) ? requestTier.trim() : "",
      ])
      .filter(([tier, requestTier]) => tier && requestTier),
  )

  return Object.keys(mappings).length > 0 ? mappings : undefined
}

export function applyModelProviderMetadata(input: {
  modelRegistry: AttemptModelRegistry
  modelProviderMetadata?: SandboxModelProviderMetadata[]
}): void {
  if (!input.modelProviderMetadata?.length) return

  const metadataByModel = new Map(
    input.modelProviderMetadata.map((metadata) => [
      modelMetadataKey(metadata),
      metadata,
    ]),
  )
  const registry = input.modelRegistry as ModelRegistryWithModels
  const models = Array.isArray(registry.models)
    ? registry.models
    : Predicate.isFunction(registry.getAvailable)
      ? registry.getAvailable()
      : []
  for (const model of models) {
    const metadata = metadataByModel.get(
      modelMetadataKey({
        providerID: model.provider,
        modelID: model.id,
      }),
    )
    if (!metadata) continue

    const speedTiers = normalizeMetadataSpeedTiers(metadata.speedTiers)
    const speedTierMappings = normalizeMetadataSpeedTierMappings(
      metadata.speedTierMappings,
    )
    if (speedTiers) {
      ;(model as RunnerModelWithSpeedMetadata).speedTiers = speedTiers
    }
    if (speedTierMappings) {
      ;(model as RunnerModelWithSpeedMetadata).speedTierMappings =
        speedTierMappings
    }
  }
}

function normalizeThreadPromptTools(
  value: unknown,
): Record<string, boolean> | undefined {
  const record = Predicate.isObject(value) ? value : undefined
  if (!record) return undefined

  const entries = Object.entries(record).filter(
    (entry): entry is [string, boolean] => Predicate.isBoolean(entry[1]),
  )
  if (entries.length === 0) return undefined

  return Object.fromEntries(entries)
}

function normalizeThreadPromptFormat(
  value: unknown,
): ThreadPromptContext["format"] | undefined {
  const record = Predicate.isObject(value) ? value : undefined
  if (!record) return undefined

  const type = toString(record.type)
  if (type === "text") {
    return { type: "text" }
  }

  if (type !== "schema") return undefined

  const schema = record.schema
  if (!isThreadPromptSchema(schema)) return undefined

  const retryCount = toNumber(record.retryCount)
  const normalizedRetryCount =
    Predicate.isNumber(retryCount) &&
    Number.isInteger(retryCount) &&
    retryCount >= 0
      ? retryCount
      : undefined

  const format: ThreadPromptSchemaFormat = {
    type: "schema",
    schema,
  }
  if (normalizedRetryCount !== undefined)
    format.retryCount = normalizedRetryCount
  return format
}

export function normalizeThreadPromptContext(
  value: unknown,
): ThreadPromptContext | undefined {
  const record = Predicate.isObject(value) ? value : undefined
  if (!record) return undefined

  const threadPrompt: ThreadPromptContext = {}

  if (record.processorExecutionCommit !== undefined) {
    const carrier = Schema.decodeUnknownSync(
      CanonicalThreadPromptCarrierSchema,
      { onExcessProperty: "error" },
    )({
      processorExecutionCommit: record.processorExecutionCommit,
      model: record.model,
      modelRouteRef: record.modelRouteRef,
      legacyProviderControls:
        record.variant !== undefined || record.serviceTier !== undefined,
    })
    threadPrompt.processorExecutionCommit = carrier.processorExecutionCommit
  }

  const itemID = toString(record.itemID)?.trim()
  if (itemID) threadPrompt.itemID = itemID

  const createdAt = toNumber(record.createdAt)
  if (createdAt !== undefined) threadPrompt.createdAt = createdAt

  const model = normalizeThreadPromptModel(record.model)
  if (model) threadPrompt.model = model

  const modelRouteRef = Schema.decodeUnknownOption(ModelRouteRefSchema)(
    record.modelRouteRef,
  )
  if (Option.isSome(modelRouteRef)) {
    threadPrompt.modelRouteRef = modelRouteRef.value
  }

  const variant = toString(record.variant)?.trim()
  if (variant) threadPrompt.variant = variant

  const serviceTier = toString(record.serviceTier)?.trim()
  if (serviceTier) threadPrompt.serviceTier = serviceTier

  const crawl = normalizeBoolean(record.crawl)
  if (crawl !== undefined) threadPrompt.crawl = crawl

  const noReply = normalizeBoolean(record.noReply)
  if (noReply !== undefined) threadPrompt.noReply = noReply

  const tools = normalizeThreadPromptTools(record.tools)
  if (tools) threadPrompt.tools = tools

  const format = normalizeThreadPromptFormat(record.format)
  if (format) threadPrompt.format = format

  if (Object.keys(threadPrompt).length === 0) return undefined
  return threadPrompt
}

export function toHostThreadPrompt(
  value: ThreadPromptContext | undefined,
): ProcessorThreadPrompt | undefined {
  if (!value) return undefined

  const prompt: ProcessorThreadPrompt = {}
  if (value.itemID) prompt.itemId = value.itemID
  if (value.createdAt !== undefined) prompt.createdAt = value.createdAt
  if (value.model) {
    prompt.model = {
      providerId: value.model.providerID,
      modelId: value.model.modelID,
    }
  }
  if (value.variant) prompt.variant = value.variant
  if (value.serviceTier) prompt.serviceTier = value.serviceTier
  if (value.crawl !== undefined) prompt.crawl = value.crawl
  if (value.noReply !== undefined) prompt.noReply = value.noReply
  if (value.tools) prompt.tools = value.tools
  if (value.format) prompt.format = value.format
  return prompt
}

export function resolveThreadPromptModel(input: {
  modelRegistry: AttemptModelRegistry
  threadPrompt?: ThreadPromptContext
}): RunnerModel | undefined {
  const promptModel = input.threadPrompt?.model
  if (!promptModel) return undefined

  const providerID = normalizePromptProviderID(promptModel.providerID)
  const modelID = promptModel.modelID.trim()
  if (!providerID || !modelID) return undefined

  const registeredModel = input.modelRegistry.find(providerID, modelID)
  if (!registeredModel) {
    throw new Error(
      `Model ${providerID}/${modelID} from thread prompt was not found in the invocation model registry.`,
    )
  }

  if (
    !isModelAvailable({
      modelRegistry: input.modelRegistry,
      providerID,
      modelID,
    })
  ) {
    throw new Error(
      `Model ${providerID}/${modelID} from thread prompt is unavailable. Ensure the runner auth profile contains valid ${providerID} credentials from host sync.`,
    )
  }

  return registeredModel
}
