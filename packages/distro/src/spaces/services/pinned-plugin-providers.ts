import {
  type GatewayRecord,
  GatewayRecordSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import { Predicate, Schema } from "effect"
import {
  type SpaceCompositionProviderDescriptor,
  spaceCompositionProvider,
} from "#outer/spaces/space-composition"

export type CatalogProviderDescriptor = {
  readonly id: string
  readonly displayName: string
  readonly description?: string | null
  readonly globallyActive: boolean
  readonly pluginId?: string | null
  readonly pluginDisplayName?: string | null
  readonly packageSourceType?: string
  readonly settings?: GatewayRecord | null
  readonly settingsForm?: GatewayRecord | null
  readonly protocol?: GatewayRecord | null
  readonly source?: GatewayRecord
  readonly capabilities?: ReadonlyArray<GatewayRecord> | null
  readonly runtimeMetadata?: GatewayRecord | null
}

const decodeGatewayRecord = Schema.decodeUnknownOption(GatewayRecordSchema)

function record(value: GatewayUnknownValue): GatewayRecord | null {
  const decoded = decodeGatewayRecord(value)
  return decoded._tag === "Some" ? decoded.value : null
}

function records(value: GatewayUnknownValue): ReadonlyArray<GatewayRecord> {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const item = record(entry)
        return item ? [item] : []
      })
    : []
}

function stringField(value: GatewayUnknownValue): string | null {
  return Predicate.isString(value) && value.trim() ? value.trim() : null
}

function providerOfPlugin(input: {
  readonly provider: CatalogProviderDescriptor
  readonly pluginId: string
}) {
  const source = record(input.provider.source)
  const runtimeMetadata = record(input.provider.runtimeMetadata)
  return [
    input.provider.pluginId,
    source?.pluginId,
    source?.pluginKey,
    runtimeMetadata?.bundleId,
  ].some((value) => stringField(value) === input.pluginId)
}

function resolvedProviderDescriptor(input: {
  readonly provider: CatalogProviderDescriptor
  readonly settings: GatewayRecord | null
}): SpaceCompositionProviderDescriptor {
  const capabilities = records(input.provider.capabilities).filter(
    (provide) =>
      stringField(provide.type) !== "space_import" ||
      stringField(provide.specifier) !== null,
  )
  const descriptor: Omit<SpaceCompositionProviderDescriptor, "capabilities"> & {
    readonly capabilities?: ReadonlyArray<GatewayUnknownValue>
  } = {
    providerId: input.provider.id,
    displayName: input.provider.displayName,
    description: input.provider.description ?? null,
    runtimeMetadata: record(input.provider.runtimeMetadata) ?? undefined,
    capabilities,
    settings: input.settings,
  }
  if (input.provider.pluginId)
    Object.assign(descriptor, { pluginId: input.provider.pluginId })
  if (input.provider.pluginDisplayName)
    Object.assign(descriptor, {
      pluginDisplayName: input.provider.pluginDisplayName,
    })
  if (input.provider.packageSourceType)
    Object.assign(descriptor, {
      packageSourceType: input.provider.packageSourceType,
    })
  if (input.provider.settingsForm !== undefined)
    Object.assign(descriptor, { settingsForm: input.provider.settingsForm })
  if (input.provider.protocol !== undefined)
    Object.assign(descriptor, { protocol: input.provider.protocol })
  if (input.provider.source)
    Object.assign(descriptor, { source: input.provider.source })
  return spaceCompositionProvider(descriptor)
}

export function pinnedPluginProviders(input: {
  readonly pins: ReadonlyArray<
    Pick<SpacePluginPin, "id" | "providers" | "options">
  >
  readonly providers: ReadonlyArray<CatalogProviderDescriptor>
}): ReadonlyArray<SpaceCompositionProviderDescriptor> {
  return input.pins.flatMap((pin) =>
    input.providers
      .filter(
        (provider) =>
          provider.globallyActive &&
          providerOfPlugin({ provider, pluginId: pin.id }) &&
          pin.providers?.[provider.id] !== false,
      )
      .map((provider) =>
        resolvedProviderDescriptor({
          provider,
          settings:
            pin.options === undefined
              ? (provider.settings ?? null)
              : { ...provider.settings, ...pin.options },
        }),
      ),
  )
}
