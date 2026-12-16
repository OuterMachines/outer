import {
  DictationRecordingFormatSchema,
  DictationServiceModelSchema,
  type DictationServiceRecord,
  type DictationStateResult,
} from "@outer/gate"
import { Effect, Schema, type Types } from "effect"
import {
  transcriptionBinding,
  transcriptionProcessing,
  transcriptionPlacement,
} from "#outer/apps/services/computer-transcription"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  type GatewayPluginRuntimeSource,
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import type { AccountAgentDictation } from "@outer/gate/contracts/account-settings"
import { dictationStateOf } from "#outer/apps/services/dictation-service"
import { titleFromIdentifier } from "#outer/shared/format"
import { spaceIdOrMain, spaceSlugOrMain } from "#outer/spaces/designations"
import {
  keptRuntimeProviderAvailability,
  refreshRuntimeProviderAvailability,
} from "#outer/spaces/services/provider-state"

const OuterSelectableDictationServiceSchema = Schema.Struct({
  dictationServiceId: Schema.String,
  available: Schema.optional(Schema.Boolean),
})

type OuterSelectableDictationService = Schema.Schema.Type<
  typeof OuterSelectableDictationServiceSchema
>

function selectedDictationService<
  Service extends OuterSelectableDictationService,
>(input: {
  readonly state: DictationStateResult
  readonly services: ReadonlyArray<Service>
}): Service | null {
  if (!input.state.service) return null
  return (
    input.services.find(
      (service) =>
        service.dictationServiceId === input.state.service &&
        service.available !== false,
    ) ?? null
  )
}

function firstAvailableDictationService<
  Service extends OuterSelectableDictationService,
>(services: ReadonlyArray<Service>): Service | null {
  return services.find((service) => service.available !== false) ?? null
}

export function resolveSelectedDictation<
  Service extends OuterSelectableDictationService,
>(input: {
  readonly state: DictationStateResult
  readonly services: ReadonlyArray<Service>
}): Service | null {
  const selected = selectedDictationService(input)
  if (input.state.selectionMode !== "auto") return selected
  return firstAvailableDictationService(input.services)
}

export function dictationSelection<
  Service extends OuterSelectableDictationService & {
    readonly displayName: string
    readonly reason?: string | undefined
  },
>(state: DictationStateResult, services: ReadonlyArray<Service>) {
  const selected = resolveSelectedDictation({ state, services })
  return {
    selectedDictationServiceId: selected?.dictationServiceId ?? null,
    selectionMode: state.selectionMode,
    services,
  }
}

export function spaceOffersTranscription(input: {
  readonly dictation: AccountAgentDictation | undefined
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
}) {
  const services = input.sources.flatMap((source) =>
    sourceProviderCapabilities(source, "dictation_service").flatMap(
      (record) => {
        const dictationServiceId = metadataString(record.dictationServiceId)
        return dictationServiceId === null ||
          metadataString(record.transcriptionServiceId) === null
          ? []
          : [{ dictationServiceId }]
      },
    ),
  )
  return (
    resolveSelectedDictation({
      state: dictationStateOf(input.dictation),
      services,
    }) !== null
  )
}

const decodeRecordingFormat = Schema.decodeUnknownOption(
  DictationRecordingFormatSchema,
)
const decodeServiceModels = Schema.decodeUnknownOption(
  Schema.Array(DictationServiceModelSchema),
)

function transcriptionAvailability(input: {
  readonly personId: string
  readonly spaceId: string | undefined
  readonly source: GatewayPluginRuntimeSource
  readonly transcriptionServiceId: string
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const read = {
      kind: "transcription" as const,
      personId: input.personId,
      spaceId: input.spaceId ?? (yield* spaceIdOrMain(input.personId, null)),
      spaceSlug: yield* spaceSlugOrMain(input.personId, input.spaceId),
      id: input.transcriptionServiceId,
      sources: input.sources,
    }
    const availability =
      (input.source.runtimePacks ?? []).length === 0
        ? yield* keptRuntimeProviderAvailability(read)
        : yield* refreshRuntimeProviderAvailability({ ...read, cache: false })
    return (
      availability ?? {
        available: false,
        reason: `Transcription service "${input.transcriptionServiceId}" is not installed.`,
      }
    )
  })
}

export function listDictationServices(input: {
  readonly personId: string
  readonly catalog?: {
    readonly spaceId: string
    readonly sources: readonly GatewayPluginRuntimeSource[]
  }
}) {
  return Effect.gen(function* () {
    const sources =
      input.catalog?.sources ??
      (yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId))
    const services = new Map<string, DictationServiceRecord>()
    for (const source of sources) {
      const pluginDisplayName = titleFromIdentifier(source.pluginId)
      for (const record of sourceProviderCapabilities(
        source,
        "dictation_service",
      )) {
        const dictationServiceId = metadataString(record.dictationServiceId)
        if (!dictationServiceId) continue
        const transcriptionServiceId = metadataString(
          record.transcriptionServiceId,
        )
        const description = metadataString(record.description)
        const recordingFormat = decodeRecordingFormat(record.recordingFormat)
        const binding = transcriptionServiceId
          ? transcriptionBinding(sources, transcriptionServiceId)
          : undefined
        const processing =
          binding && binding.source.pluginId === source.pluginId
            ? transcriptionProcessing(binding.record)
            : "unavailable"
        const placed = yield* transcriptionPlacement({
          personId: input.personId,
          pluginId: source.pluginId,
          processing,
        })
        const availability: {
          readonly available: boolean
          readonly reason?: string | undefined
        } =
          (processing === "file" && input.catalog !== undefined) ||
          placed.kind === "elsewhere"
            ? { available: true }
            : placed.kind === "nowhere"
              ? { available: false, reason: placed.reason }
              : transcriptionServiceId
                ? yield* transcriptionAvailability({
                    personId: input.personId,
                    spaceId: input.catalog?.spaceId,
                    source,
                    transcriptionServiceId,
                    sources,
                  })
                : {
                    available: false,
                    reason: `${dictationServiceId} names no transcription service.`,
                  }
        const service: Types.Mutable<DictationServiceRecord> = {
          dictationServiceId,
          pluginId: metadataString(record.pluginId) ?? source.pluginId,
          pluginDisplayName:
            metadataString(record.pluginDisplayName) ?? pluginDisplayName,
          displayName:
            metadataString(record.displayName) ??
            titleFromIdentifier(dictationServiceId),
          status: availability.available ? "available" : "unavailable",
          available: availability.available,
        }
        if (description) service.description = description
        if (transcriptionServiceId)
          service.transcriptionServiceId = transcriptionServiceId
        if (recordingFormat._tag === "Some")
          service.recordingFormat = recordingFormat.value
        const models = decodeServiceModels(record.models)
        if (models._tag === "Some" && models.value.length > 0)
          service.models = models.value
        const defaultModel = metadataString(record.defaultModel)
        if (defaultModel) service.defaultModel = defaultModel
        if (availability.reason) service.reason = availability.reason
        services.set(dictationServiceId, service)
      }
    }
    return [...services.values()]
  })
}
