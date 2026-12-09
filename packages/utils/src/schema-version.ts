import { Data, Effect, Option, Schema } from "effect"

export type OuterSchemaVersion = string | number

export const OuterSchemaVersionErrorReasonSchema = Schema.Literals([
  "missing_schema_version",
  "unsupported_legacy_schema_version",
  "incompatible_schema_version",
  "requires_newer_outer",
])
export type OuterSchemaVersionErrorReason = Schema.Schema.Type<
  typeof OuterSchemaVersionErrorReasonSchema
>

export class OuterSchemaVersionError extends Data.TaggedError(
  "OuterSchemaVersionError",
)<{
  readonly schemaName: string
  readonly field: "schemaVersion"
  readonly receivedVersion: OuterSchemaVersion | null
  readonly supportedVersion: OuterSchemaVersion
  readonly reason: OuterSchemaVersionErrorReason
  readonly message: string
}> {}

type ParsedSchemaVersion = {
  readonly family: string | null
  readonly generation: number
}

const OuterSchemaVersionSchema = Schema.Union([
  Schema.String.check(Schema.isMinLength(1)),
  Schema.Number.check(Schema.isInt()),
])
const SchemaVersionRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

function parseSchemaVersion(
  value: OuterSchemaVersion,
): ParsedSchemaVersion | null {
  if (typeof value === "number") {
    return Number.isInteger(value) ? { family: null, generation: value } : null
  }

  const match = /^(.+?)[.@:-]v?(\d+)$/.exec(value.trim())
  if (!match) return null

  const family = match[1]?.trim()
  const generation = Number.parseInt(match[2] ?? "", 10)
  return family && Number.isInteger(generation) ? { family, generation } : null
}

function schemaVersionValue(value: unknown): OuterSchemaVersion | null {
  const decoded = Schema.decodeUnknownOption(OuterSchemaVersionSchema)(value)
  return Option.getOrNull(decoded)
}

function schemaVersionError(input: {
  readonly schemaName: string
  readonly receivedVersion: OuterSchemaVersion | null
  readonly supportedVersion: OuterSchemaVersion
  readonly reason: OuterSchemaVersionErrorReason
}) {
  const received =
    input.receivedVersion === null ? "missing" : String(input.receivedVersion)
  const message = (() => {
    switch (input.reason) {
      case "missing_schema_version":
        return `${input.schemaName} schemaVersion is required; supported version is ${input.supportedVersion}.`
      case "unsupported_legacy_schema_version":
        return `${input.schemaName} schemaVersion ${received} is legacy and unsupported; supported version is ${input.supportedVersion}.`
      case "incompatible_schema_version":
        return `${input.schemaName} schemaVersion ${received} is incompatible; supported version is ${input.supportedVersion}.`
      case "requires_newer_outer":
        return `${input.schemaName} schemaVersion ${received} requires a newer Outer; supported version is ${input.supportedVersion}.`
    }
    return input.reason satisfies never
  })()

  return new OuterSchemaVersionError({
    schemaName: input.schemaName,
    field: "schemaVersion",
    receivedVersion: input.receivedVersion,
    supportedVersion: input.supportedVersion,
    reason: input.reason,
    message,
  })
}

export function unsupportedSchemaVersionError(input: {
  readonly schemaName: string
  readonly supportedVersion: OuterSchemaVersion
  readonly value: unknown
  readonly versionPath?: ReadonlyArray<string>
  readonly olderReadableVersions?: ReadonlyArray<OuterSchemaVersion>
}): OuterSchemaVersionError | null {
  let versionedValue = input.value
  for (const segment of input.versionPath ?? []) {
    const owner = Option.getOrNull(
      Schema.decodeUnknownOption(SchemaVersionRecordSchema)(versionedValue),
    )
    versionedValue = owner?.[segment]
  }
  const record = Option.getOrNull(
    Schema.decodeUnknownOption(SchemaVersionRecordSchema)(versionedValue),
  )
  const receivedVersion = schemaVersionValue(record?.schemaVersion)
  if (receivedVersion === null) {
    return schemaVersionError({
      schemaName: input.schemaName,
      receivedVersion,
      supportedVersion: input.supportedVersion,
      reason: "missing_schema_version",
    })
  }
  if (
    receivedVersion === input.supportedVersion ||
    input.olderReadableVersions?.includes(receivedVersion) === true
  )
    return null

  const received = parseSchemaVersion(receivedVersion)
  const supported = parseSchemaVersion(input.supportedVersion)
  if (!received || !supported || received.family !== supported.family) {
    return schemaVersionError({
      schemaName: input.schemaName,
      receivedVersion,
      supportedVersion: input.supportedVersion,
      reason: "incompatible_schema_version",
    })
  }
  if (received.generation < supported.generation) {
    return schemaVersionError({
      schemaName: input.schemaName,
      receivedVersion,
      supportedVersion: input.supportedVersion,
      reason: "unsupported_legacy_schema_version",
    })
  }
  if (received.generation > supported.generation) {
    return schemaVersionError({
      schemaName: input.schemaName,
      receivedVersion,
      supportedVersion: input.supportedVersion,
      reason: "requires_newer_outer",
    })
  }
  return schemaVersionError({
    schemaName: input.schemaName,
    receivedVersion,
    supportedVersion: input.supportedVersion,
    reason: "incompatible_schema_version",
  })
}

export function assertSupportedSchemaVersion(input: {
  readonly schemaName: string
  readonly supportedVersion: OuterSchemaVersion
  readonly value: unknown
  readonly versionPath?: ReadonlyArray<string>
  readonly olderReadableVersions?: ReadonlyArray<OuterSchemaVersion>
}) {
  const error = unsupportedSchemaVersionError(input)
  if (error) throw error
}

export function refuseUnsupportedSchemaVersion(input: {
  readonly schemaName: string
  readonly supportedVersion: OuterSchemaVersion
  readonly value: unknown
  readonly versionPath?: ReadonlyArray<string>
  readonly olderReadableVersions?: ReadonlyArray<OuterSchemaVersion>
}): Effect.Effect<void, OuterSchemaVersionError> {
  const error = unsupportedSchemaVersionError(input)
  return error ? Effect.fail(error) : Effect.void
}

export function decodeUnknownSyncWithVersionGuard<
  S extends Schema.Decoder<unknown>,
>(input: {
  readonly schema: S
  readonly schemaName: string
  readonly supportedVersion: OuterSchemaVersion
  readonly versionPath?: ReadonlyArray<string>
  readonly olderReadableVersions?: ReadonlyArray<OuterSchemaVersion>
}) {
  const decode = Schema.decodeUnknownSync(input.schema)
  return (value: unknown): S["Type"] => {
    assertSupportedSchemaVersion({
      schemaName: input.schemaName,
      supportedVersion: input.supportedVersion,
      value,
      versionPath: input.versionPath,
      olderReadableVersions: input.olderReadableVersions,
    })
    return decode(value, { onExcessProperty: "error" })
  }
}

export function decodeUnknownEffectWithVersionGuard<
  S extends Schema.Top,
>(input: {
  readonly schema: S
  readonly schemaName: string
  readonly supportedVersion: OuterSchemaVersion
  readonly versionPath?: ReadonlyArray<string>
  readonly olderReadableVersions?: ReadonlyArray<OuterSchemaVersion>
}) {
  const decode = Schema.decodeUnknownEffect(input.schema)
  return (value: unknown) =>
    refuseUnsupportedSchemaVersion({
      schemaName: input.schemaName,
      supportedVersion: input.supportedVersion,
      value,
      versionPath: input.versionPath,
      olderReadableVersions: input.olderReadableVersions,
    }).pipe(Effect.flatMap(() => decode(value, { onExcessProperty: "error" })))
}
