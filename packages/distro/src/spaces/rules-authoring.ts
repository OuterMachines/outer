import type { GatewayRuntimePlan } from "@outer/gate"
import { spaceRulesJsonSchema } from "@outer/gate/contracts/space-rules"
import { Option, Predicate, Schema } from "effect"
import {
  GatewayRecordSchema,
  GatewayJsonObjectSchema,
  type GatewayRecord,
  type GatewayJsonObject,
} from "@outer/gate/contracts/common"

type SpaceRulesAuthoringPlace = {
  readonly modelIds: ReadonlyArray<string>
  readonly modelAccessProviderIds: ReadonlyArray<string>
}

function uniqueSorted(values: Iterable<string>): ReadonlyArray<string> {
  return [
    ...new Set([...values].map((value) => value.trim()).filter(Boolean)),
  ].sort((left, right) => left.localeCompare(right))
}

function record(value: unknown): GatewayRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({}),
  )
}

function stringField(value: GatewayRecord, ...fields: ReadonlyArray<string>) {
  for (const field of fields) {
    const candidate = value[field]
    if (Predicate.isString(candidate) && candidate.trim())
      return candidate.trim()
  }
  return null
}

function planProviders(plan: GatewayRuntimePlan) {
  return Array.isArray(plan.capabilityModules.providers)
    ? plan.capabilityModules.providers
    : []
}

function planModelDescriptors(plan: GatewayRuntimePlan) {
  const modelIds: string[] = []
  const modelAccessProviderIds: string[] = []
  for (const service of planProviders(plan)) {
    const model = record(record(service.runtime).defaultModel)
    const providerId = stringField(model, "providerID", "providerId")
    const modelId = stringField(model, "modelID", "modelId")
    if (providerId) modelAccessProviderIds.push(providerId)
    if (modelId && providerId) {
      modelIds.push(`${providerId}/${modelId}`)
    } else if (modelId) {
      modelIds.push(modelId)
    }
  }
  return {
    modelIds: uniqueSorted(modelIds),
    modelAccessProviderIds: uniqueSorted(modelAccessProviderIds),
  }
}

export function spaceRulesAuthoringPlace(input: {
  readonly plan: GatewayRuntimePlan
}): SpaceRulesAuthoringPlace {
  return planModelDescriptors(input.plan)
}

export function spaceRulesAuthoringJsonSchema(input: {
  readonly place: SpaceRulesAuthoringPlace
}) {
  const decodeJsonObject = Schema.decodeUnknownSync(
    Schema.fromJsonString(GatewayJsonObjectSchema),
  )
  return {
    ...decodeJsonObject(JSON.stringify(spaceRulesJsonSchema())),
    "x-outer-environment": input.place,
  } satisfies GatewayJsonObject
}
