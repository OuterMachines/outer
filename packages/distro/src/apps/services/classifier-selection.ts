import type { AccountAgentClassifier } from "@outer/gate/contracts/account-settings"
import {
  ClassifierServiceModelSchema,
  type ClassifierServiceRecord,
} from "@outer/gate/contracts/classifier"
import { Effect, Schema, type Types } from "effect"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  type GatewayPluginRuntimeSource,
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { titleFromIdentifier } from "#outer/shared/format"
import { spaceIdOrMain, spaceSlugOrMain } from "#outer/spaces/designations"
import { spaceRulesForSpace } from "#outer/spaces/space-rules"
import {
  keptRuntimeProviderAvailability,
  refreshRuntimeProviderAvailability,
} from "#outer/spaces/services/provider-state"
import { accountSettingsForPerson } from "#outer/users/account-settings"

export const LOCAL_LEXICAL_CLASSIFIER_ID = "local-lexical" as const

type ClassifierState = {
  readonly service: string | null
  readonly selectionMode: "auto" | "none" | "selected"
}

export function classifierStateOf(
  classifier: AccountAgentClassifier | undefined,
): ClassifierState {
  const service = classifier?.service
  return {
    service: service ?? null,
    selectionMode:
      service === undefined ? "auto" : service === null ? "none" : "selected",
  }
}

export function resolveSelectedClassifierService<
  Service extends {
    readonly classifierServiceId: string
    readonly available?: boolean | undefined
  },
>(input: {
  readonly state: ClassifierState
  readonly services: ReadonlyArray<Service>
}): Service | null {
  if (input.state.selectionMode === "none") return null
  const chosen =
    input.state.service === null
      ? undefined
      : input.services.find(
          (service) =>
            service.classifierServiceId === input.state.service &&
            service.available !== false,
        )
  return (
    chosen ??
    input.services.find((service) => service.available !== false) ??
    null
  )
}

export function spaceAgentClassifier(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const agentId = (yield* spaceRulesForSpace(input.spaceId))?.rules.policies
      .executionDefaults?.agentId
    if (agentId === undefined) return { agentId, classifier: undefined }
    const agent = (yield* accountSettingsForPerson(input.personId))?.agents?.[
      agentId
    ]
    return { agentId, classifier: agent?.classifier }
  })
}

const decodeServiceModels = Schema.decodeUnknownOption(
  Schema.Array(ClassifierServiceModelSchema),
)

function classifierAvailability(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly classifierServiceId: string
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const read = {
      kind: "classifier" as const,
      personId: input.personId,
      spaceId: yield* spaceIdOrMain(input.personId, null),
      spaceSlug: yield* spaceSlugOrMain(input.personId, null),
      id: input.classifierServiceId,
      sources: input.sources,
    }
    const availability =
      (input.source.runtimePacks ?? []).length === 0
        ? yield* keptRuntimeProviderAvailability(read)
        : yield* refreshRuntimeProviderAvailability({ ...read, cache: false })
    return (
      availability ?? {
        available: false,
        reason: `Classifier service "${input.classifierServiceId}" is not installed.`,
      }
    )
  })
}

export function listClassifierServices(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )
    const services = new Map<string, ClassifierServiceRecord>()
    for (const source of sources) {
      for (const record of sourceProviderCapabilities(
        source,
        "classifier_service",
      )) {
        const classifierServiceId = metadataString(record.classifierServiceId)
        if (classifierServiceId === null || services.has(classifierServiceId))
          continue
        const availability = yield* classifierAvailability({
          personId: input.personId,
          source,
          classifierServiceId,
          sources,
        })
        const service: Types.Mutable<ClassifierServiceRecord> = {
          classifierServiceId,
          pluginId: source.pluginId,
          pluginDisplayName: titleFromIdentifier(source.pluginId),
          displayName:
            metadataString(record.displayName) ??
            titleFromIdentifier(classifierServiceId),
          status: availability.available ? "available" : "unavailable",
          available: availability.available,
        }
        const description = metadataString(record.description)
        if (description !== null) service.description = description
        const models = decodeServiceModels(record.models)
        if (models._tag === "Some" && models.value.length > 0)
          service.models = models.value
        const defaultModel = metadataString(record.defaultModel)
        if (defaultModel !== null) service.defaultModel = defaultModel
        if (availability.reason !== undefined)
          service.reason = availability.reason
        services.set(classifierServiceId, service)
      }
    }
    return [...services.values()]
  })
}
