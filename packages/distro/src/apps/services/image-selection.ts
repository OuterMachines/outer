import type { AccountAgentImages } from "@outer/gate/contracts/account-settings"
import {
  type ImageSelection,
  ImageServiceModelSchema,
  type ImageServiceRecord,
} from "@outer/gate/contracts/images"
import { Effect, Schema, type Types } from "effect"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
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

type ImageState = {
  readonly service: string | null
  readonly selectionMode: ImageSelection["selectionMode"]
}

export function imageStateOf(
  images: AccountAgentImages | undefined,
): ImageState {
  const service = images?.service
  return {
    service: service ?? null,
    selectionMode:
      service === undefined ? "auto" : service === null ? "none" : "selected",
  }
}

export function resolveSelectedImageService<
  Service extends {
    readonly imageServiceId: string
    readonly available?: boolean | undefined
  },
>(input: {
  readonly state: ImageState
  readonly services: ReadonlyArray<Service>
}): Service | null {
  if (input.state.selectionMode === "none") return null
  return (
    input.services.find(
      (service) =>
        service.available !== false &&
        (input.state.selectionMode === "auto" ||
          service.imageServiceId === input.state.service),
    ) ?? null
  )
}

function imageSelection(
  state: ImageState,
  services: ReadonlyArray<ImageServiceRecord>,
): ImageSelection {
  const selected = resolveSelectedImageService({ state, services })
  return {
    selectedImageServiceId: selected?.imageServiceId ?? null,
    selectionMode: state.selectionMode,
    services,
  }
}

export function spaceOffersImages(input: {
  readonly images: AccountAgentImages | undefined
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
}) {
  const services = input.sources.flatMap((source) =>
    sourceProviderCapabilities(source, "image_service").flatMap((record) => {
      const imageServiceId = metadataString(record.imageServiceId)
      return imageServiceId === null ? [] : [{ imageServiceId }]
    }),
  )
  return (
    resolveSelectedImageService({
      state: imageStateOf(input.images),
      services,
    }) !== null
  )
}

export function spaceAgentImages(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const agentId = (yield* spaceRulesForSpace(input.spaceId))?.rules.policies
      .executionDefaults?.agentId
    if (agentId === undefined) return { agentId, images: undefined }
    const agent = (yield* accountSettingsForPerson(input.personId))?.agents?.[
      agentId
    ]
    return { agentId, images: agent?.images }
  })
}

export function spaceImageCatalog(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* pluginScopeForSpace(input)
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
      { scope },
    )
    return { spaceId: input.spaceId, sources }
  })
}

export function readSpaceImageSelection(input: {
  readonly personId: string
  readonly spaceSlug: string | null
}) {
  return Effect.gen(function* () {
    const { personId } = input
    const spaceId = yield* spaceIdOrMain(personId, input.spaceSlug)
    const agent = yield* spaceAgentImages({ personId, spaceId })
    const catalog = yield* spaceImageCatalog({ personId, spaceId })
    return imageSelection(
      imageStateOf(agent.images),
      yield* listImageServices({ personId, catalog }),
    )
  })
}

const decodeServiceModels = Schema.decodeUnknownOption(
  Schema.Array(ImageServiceModelSchema),
)

function imageAvailability(input: {
  readonly personId: string
  readonly spaceId: string | undefined
  readonly source: GatewayPluginRuntimeSource
  readonly imageServiceId: string
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const read = {
      kind: "image" as const,
      personId: input.personId,
      spaceId: input.spaceId ?? (yield* spaceIdOrMain(input.personId, null)),
      spaceSlug: yield* spaceSlugOrMain(input.personId, input.spaceId),
      id: input.imageServiceId,
      sources: input.sources,
    }
    const availability =
      (input.source.runtimePacks ?? []).length === 0
        ? yield* keptRuntimeProviderAvailability(read)
        : yield* refreshRuntimeProviderAvailability({ ...read, cache: false })
    return (
      availability ?? {
        available: false,
        reason: `Image service "${input.imageServiceId}" is not installed.`,
      }
    )
  })
}

export function listImageServices(input: {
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
    const services = new Map<string, ImageServiceRecord>()
    for (const source of sources) {
      for (const record of sourceProviderCapabilities(
        source,
        "image_service",
      )) {
        const imageServiceId = metadataString(record.imageServiceId)
        if (imageServiceId === null || services.has(imageServiceId)) continue
        const availability = yield* imageAvailability({
          personId: input.personId,
          spaceId: input.catalog?.spaceId,
          source,
          imageServiceId,
          sources,
        })
        const service: Types.Mutable<ImageServiceRecord> = {
          imageServiceId,
          pluginId: source.pluginId,
          pluginDisplayName: titleFromIdentifier(source.pluginId),
          displayName:
            metadataString(record.displayName) ??
            titleFromIdentifier(imageServiceId),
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
        services.set(imageServiceId, service)
      }
    }
    return [...services.values()]
  })
}
