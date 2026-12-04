import { Option, Schema } from "effect"

const ServiceMetadataRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type ServiceMetadataRecord = Schema.Schema.Type<
  typeof ServiceMetadataRecordSchema
>
type ServiceProjectionRecord = {
  -readonly [Key in keyof ServiceMetadataRecord]: ServiceMetadataRecord[Key]
}
const MetadataArraySchema = Schema.Array(Schema.Unknown)

export function metadataRecord(value: unknown): ServiceMetadataRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(ServiceMetadataRecordSchema)(value),
  )
}

export function metadataRecordArray(
  value: unknown,
): ReadonlyArray<ServiceMetadataRecord> | null {
  const decoded = Schema.decodeUnknownOption(MetadataArraySchema)(value)
  if (Option.isNone(decoded)) return null
  return decoded.value.flatMap((entry) => {
    const record = metadataRecord(entry)
    return record ? [record] : []
  })
}

export function metadataString(value: unknown): string | null {
  const decoded = Schema.decodeUnknownOption(Schema.String)(value)
  return Option.isSome(decoded) && decoded.value.trim().length > 0
    ? decoded.value
    : null
}

export function metadataStringArray(value: unknown): ReadonlyArray<string> {
  const decoded = Schema.decodeUnknownOption(MetadataArraySchema)(value)
  if (Option.isNone(decoded)) return []
  return decoded.value.flatMap((entry) => {
    const string = metadataString(entry)
    return string ? [string] : []
  })
}

function providerCapabilities(
  service: ServiceMetadataRecord,
  type: string,
): ReadonlyArray<ServiceMetadataRecord> {
  return (
    metadataRecordArray(service.capabilities) ??
    metadataRecordArray(service.provides) ??
    []
  ).filter((provide) => provide.type === type)
}

function firstServiceProvide(
  service: ServiceMetadataRecord,
  type: string,
): ServiceMetadataRecord | null {
  return providerCapabilities(service, type)[0] ?? null
}

function firstMetadataString(
  record: ServiceMetadataRecord,
  fields: ReadonlyArray<string>,
): string | null {
  for (const field of fields) {
    const value = metadataString(record[field])
    if (value) return value
  }
  return null
}

function serviceSettingsForm(
  service: ServiceMetadataRecord,
  metadata: ServiceMetadataRecord,
): ServiceMetadataRecord | null {
  const settings =
    metadataRecord(service.settings) ?? metadataRecord(metadata.settings)
  return (
    metadataRecord(service.settingsForm) ??
    metadataRecord(settings?.form) ??
    metadataRecord(settings?.settingsForm) ??
    metadataRecord(metadata.settingsForm)
  )
}

function serviceMetadata(service: ServiceMetadataRecord) {
  const provideMetadata: ServiceMetadataRecord = {}
  for (const provide of providerCapabilities(service, "metadata")) {
    Object.assign(provideMetadata, metadataRecord(provide.metadata) ?? {})
  }
  return {
    ...provideMetadata,
    ...metadataRecord(service.metadata),
  }
}

export function isInternalPluginTransportPlaceholderService(
  service: ServiceMetadataRecord,
): boolean {
  const metadata = serviceMetadata(service)
  const id = metadataString(service.providerId) ?? metadataString(service.id)
  if (!id?.endsWith("-transport")) return false
  if (
    metadataRecord(service.settings) ||
    serviceSettingsForm(service, metadata)
  ) {
    return false
  }
  const runtimeProvides = (
    metadataRecordArray(service.capabilities) ??
    metadataRecordArray(service.provides) ??
    []
  ).filter((provide) => provide.type !== "metadata")
  return runtimeProvides.length === 0
}

export function serviceRuntimeProjectionRecord(
  service: ServiceMetadataRecord,
): ServiceMetadataRecord {
  const metadata = serviceMetadata(service)
  const settingsForm = serviceSettingsForm(service, metadata)
  const executionSurface = firstServiceProvide(service, "execution_surface")
  const placeProvider = firstServiceProvide(service, "workspace_provider")
  const evidenceSearchProvider = firstServiceProvide(
    service,
    "evidence_search_provider",
  )
  const transcriptionService = firstServiceProvide(
    service,
    "transcription_service",
  )
  const managedMcpServerIds = providerCapabilities(
    service,
    "managed_mcp_server",
  ).flatMap((provide) => {
    const id = metadataString(provide.serverId) ?? metadataString(provide.id)
    return id ? [id] : []
  })
  const projected: ServiceProjectionRecord = {
    ...service,
    ...metadata,
    id: metadataString(service.providerId),
    displayName:
      metadataString(service.displayName) ??
      metadataString(service.label) ??
      metadataString(service.providerId),
    description: metadataString(service.description) ?? "",
  }
  if (settingsForm) projected.settingsForm = settingsForm
  if (managedMcpServerIds.length > 0)
    projected.managedMcpServerIds = managedMcpServerIds
  if (executionSurface)
    projected.executionSurfaceId = firstMetadataString(executionSurface, [
      "surfaceId",
      "id",
    ])
  if (placeProvider)
    projected.workspaceProviderId = firstMetadataString(placeProvider, [
      "providerId",
      "id",
    ])
  if (evidenceSearchProvider)
    projected.evidenceSearchProviderId = firstMetadataString(
      evidenceSearchProvider,
      ["providerId", "id"],
    )
  if (transcriptionService)
    projected.transcriptionServiceId = firstMetadataString(
      transcriptionService,
      ["transcriptionServiceId", "serviceId", "id"],
    )
  return projected
}
