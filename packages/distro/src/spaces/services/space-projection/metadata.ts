import { Predicate, Schema } from "effect"

import { type OuterServiceDescriptor } from "#outer/spaces/services/service-registry"

export function hasField(input: unknown, field: string): boolean {
  return Predicate.isObjectOrArray(input) && Object.hasOwn(input, field)
}

export function metadataRecord(value: unknown) {
  return Predicate.isObject(value) ? value : null
}

export function metadataRecordArray(value: unknown) {
  if (!Schema.is(Schema.Array(Schema.Unknown))(value)) return null
  const records = value.flatMap((entry) => {
    const record = metadataRecord(entry)
    return record ? [record] : []
  })
  return records.length > 0 ? records : null
}

export function metadataString(value: unknown): string | null {
  return Predicate.isString(value) && value.trim() ? value.trim() : null
}

export function firstMetadataString(
  record: unknown,
  fields: ReadonlyArray<string>,
) {
  if (!Predicate.isObjectOrArray(record)) return null
  for (const field of fields) {
    const value = metadataString(
      Predicate.hasProperty(record, field) ? record[field] : undefined,
    )
    if (value) return value
  }
  return null
}

export function providerCapabilities(
  service: Pick<OuterServiceDescriptor, "capabilities">,
  type: string,
) {
  return (
    metadataRecordArray(service.capabilities)?.filter(
      (provide) => provide.type === type,
    ) ?? []
  )
}
