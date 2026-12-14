import { Effect, Schema, SchemaGetter } from "effect"
import {
  type GatewayJsonValue,
  GatewayJsonValueSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"

export const FOLDER_KIND_METADATA_SCHEMA_VERSION =
  "folder-kind-metadata.v5" as const
export const FOLDER_KIND_PROVIDER_PROTOCOL_ID =
  "outer.folder-kind-provider" as const
export const FOLDER_KIND_PROVIDER_PROTOCOL_VERSION = "15.0.0" as const
export const FOLDER_KIND_PROVIDER_PROTOCOL_RANGE = "^15.0.0" as const
export const VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION = "16.0.0" as const
export const VolumeFolderFamilySchema = Schema.Literal("volume").annotate({
  identifier: "VolumeFolderFamily",
})
export const FOLDER_DESCRIPTOR_MAX_BYTES = 64 * 1024
export const FOLDER_PROVIDER_REF_MAX_BYTES = 64 * 1024

function boundedJsonValue(maxBytes: number, label: string) {
  const check = SchemaGetter.checkEffect<GatewayJsonValue>((value) =>
    Effect.succeed(
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= maxBytes
        ? undefined
        : `${label} exceeds ${maxBytes} encoded bytes.`,
    ),
  )
  return GatewayJsonValueSchema.pipe(
    Schema.decode({ decode: check, encode: check }),
  )
}

export const FolderDescriptorValueSchema = boundedJsonValue(
  FOLDER_DESCRIPTOR_MAX_BYTES,
  "Folder descriptor",
).annotate({ identifier: "FolderDescriptorValue" })

export const FolderProviderOpaqueValueSchema = boundedJsonValue(
  FOLDER_PROVIDER_REF_MAX_BYTES,
  "Folder provider value",
).annotate({ identifier: "FolderProviderOpaqueValue" })

export const FolderFamilySchema = Schema.Literal(
  "materializable_file_tree",
).annotate({ identifier: "FolderFamily" })
export type FolderFamily = Schema.Schema.Type<typeof FolderFamilySchema>

export const FolderKindIdSchema = Schema.Trim.check(
  Schema.isMinLength(3),
  Schema.isMaxLength(160),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9][a-z0-9-]*){2,}$/u),
)
  .pipe(Schema.brand("FolderKindId"))
  .annotate({ identifier: "FolderKindId" })
export type FolderKindId = Schema.Schema.Type<typeof FolderKindIdSchema>

export const FolderDescriptorSchemaVersionSchema =
  GatewayNonEmptyStringSchema.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
  )
    .pipe(Schema.brand("FolderDescriptorSchemaVersion"))
    .annotate({ identifier: "FolderDescriptorSchemaVersion" })
export type FolderDescriptorSchemaVersion = Schema.Schema.Type<
  typeof FolderDescriptorSchemaVersionSchema
>

export const FolderProviderArtifactFingerprintSchema =
  GatewayNonEmptyStringSchema.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))
    .pipe(Schema.brand("FolderProviderArtifactFingerprint"))
    .annotate({ identifier: "FolderProviderArtifactFingerprint" })
export type FolderProviderArtifactFingerprint = Schema.Schema.Type<
  typeof FolderProviderArtifactFingerprintSchema
>

export const FolderProviderProtocolVersionSchema =
  GatewayNonEmptyStringSchema.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u))
    .pipe(Schema.brand("FolderProviderProtocolVersion"))
    .annotate({ identifier: "FolderProviderProtocolVersion" })
export type FolderProviderProtocolVersion = Schema.Schema.Type<
  typeof FolderProviderProtocolVersionSchema
>

export const FolderStatePathPrefixSchema = GatewayNonEmptyStringSchema.check(
  Schema.isMaxLength(512),
  Schema.makeFilter((value) => {
    if (
      value.startsWith("/") ||
      value.endsWith("/") ||
      value.includes("\\") ||
      value.includes("\0")
    ) {
      return "A Folder state path prefix must be a normalized relative POSIX path."
    }
    const segments = value.split("/")
    return segments.length > 32 ||
      segments.some(
        (segment) =>
          segment.length === 0 || segment === "." || segment === "..",
      )
      ? "A Folder state path prefix must contain only bounded normalized segments."
      : undefined
  }),
).annotate({ identifier: "FolderStatePathPrefix" })
export type FolderStatePathPrefix = Schema.Schema.Type<
  typeof FolderStatePathPrefixSchema
>

export const FolderWorkspaceObservationMetadataSchema = Schema.Struct({
  folderStatePathPrefixes: Schema.Array(FolderStatePathPrefixSchema).check(
    Schema.isMaxLength(64),
    Schema.makeFilter((prefixes) => {
      const ordered = [...prefixes].sort((left, right) =>
        left.localeCompare(right),
      )
      for (let index = 0; index < ordered.length; index += 1) {
        const prefix = ordered[index]!
        const successor = ordered[index + 1]
        if (
          successor &&
          (successor === prefix || successor.startsWith(`${prefix}/`))
        ) {
          return "Folder state path prefixes must be unique and non-overlapping."
        }
      }
      return undefined
    }),
  ),
}).annotate({ identifier: "FolderWorkspaceObservationMetadata" })
export type FolderWorkspaceObservationMetadata = Schema.Schema.Type<
  typeof FolderWorkspaceObservationMetadataSchema
>

export const FolderProviderAttestationSchema = Schema.Struct({
  complete: Schema.Boolean,
  conflictFree: Schema.Boolean,
  writableContentAccountedFor: Schema.Boolean,
  providerRefFormatVersion: GatewayNonEmptyStringSchema,
  digest: GatewayNonEmptyStringSchema.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  details: Schema.Record(Schema.String, GatewayJsonValueSchema),
}).annotate({ identifier: "FolderProviderAttestation" })
export type FolderProviderAttestation = Schema.Schema.Type<
  typeof FolderProviderAttestationSchema
>

export const FolderKindAvailabilitySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("available") }),
  Schema.Struct({
    kind: Schema.Literal("kind_unavailable"),
    requiredKindId: FolderKindIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("provider_unhealthy"),
    message: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("protocol_incompatible"),
    requiredVersion: FolderProviderProtocolVersionSchema,
    installedVersion: Schema.NullOr(FolderProviderProtocolVersionSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("descriptor_incompatible"),
    descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  }),
]).annotate({ identifier: "FolderKindAvailability" })
export type FolderKindAvailability = Schema.Schema.Type<
  typeof FolderKindAvailabilitySchema
>

export const FolderKindRegistrationOptionSchema = Schema.Struct({
  value: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
}).annotate({ identifier: "FolderKindRegistrationOption" })

export const FolderKindRegistrationFieldSchema = Schema.Struct({
  field: GatewayNonEmptyStringSchema.check(
    Schema.isPattern(/^[A-Za-z][A-Za-z0-9_.-]*$/u),
  ),
  label: GatewayNonEmptyStringSchema,
  description: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  control: Schema.Literals(["text", "url", "boolean", "select"]),
  required: Schema.Boolean,
  defaultValue: Schema.NullOr(
    Schema.Union([
      Schema.String.check(Schema.isMaxLength(65_536)),
      Schema.Boolean,
    ]),
  ),
  options: Schema.Array(FolderKindRegistrationOptionSchema).check(
    Schema.isMaxLength(256),
  ),
}).annotate({ identifier: "FolderKindRegistrationField" })

export const FolderKindProviderIdSchema = GatewayNonEmptyStringSchema.annotate({
  identifier: "FolderKindProviderId",
})
export const FolderKindProviderServiceIdSchema =
  GatewayNonEmptyStringSchema.annotate({
    identifier: "FolderKindProviderServiceId",
  })

export const FolderKindMetadataSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_KIND_METADATA_SCHEMA_VERSION),
  kindId: FolderKindIdSchema,
  family: FolderFamilySchema,
  displayName: GatewayNonEmptyStringSchema,
  description: GatewayNonEmptyStringSchema,
  icon: Schema.NullOr(GatewayNonEmptyStringSchema),
  descriptorSchemaVersion: FolderDescriptorSchemaVersionSchema,
  readableDescriptorSchemaVersions: Schema.NonEmptyArray(
    FolderDescriptorSchemaVersionSchema,
  ),
  credentialPolicy: Schema.Literals(["required", "optional", "forbidden"]),
  defaultAccess: Schema.Literals(["read_only", "read_write", "declared_tools"]),
  writerPolicy: Schema.Literals(["serial", "optimistic_cas", "none"]),
  registrationFields: Schema.Array(FolderKindRegistrationFieldSchema).check(
    Schema.isMaxLength(256),
  ),
  registration: Schema.optionalKey(Schema.Literals(["form", "connection"])),
  supportsLiveDiff: Schema.Boolean,
  supportsFetch: Schema.Boolean,
  workspaceObservation: FolderWorkspaceObservationMetadataSchema,
  requiredRuntimePacks: Schema.Array(GatewayNonEmptyStringSchema).check(
    Schema.isMaxLength(64),
  ),
  ownerFolder: Schema.optionalKey(
    Schema.Struct({
      precedence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
  providerId: FolderKindProviderIdSchema,
  providerProtocolVersion: FolderProviderProtocolVersionSchema,
  providerArtifactFingerprint: FolderProviderArtifactFingerprintSchema,
  providerRefFormatVersion: GatewayNonEmptyStringSchema,
  readableProviderRefFormatVersions: Schema.NonEmptyArray(
    GatewayNonEmptyStringSchema,
  ),
  trustRequirement: Schema.Literal("product_signed_first_party"),
})
  .check(
    Schema.makeFilter((metadata) => {
      if (
        !metadata.readableDescriptorSchemaVersions.includes(
          metadata.descriptorSchemaVersion,
        )
      ) {
        return "A Folder kind must be able to read its current descriptor schema version."
      }
      if (
        !metadata.readableProviderRefFormatVersions.includes(
          metadata.providerRefFormatVersion,
        )
      ) {
        return "A Folder kind must be able to read its current provider-ref format."
      }
      if (
        new Set(metadata.requiredRuntimePacks).size !==
        metadata.requiredRuntimePacks.length
      ) {
        return "A Folder kind cannot require the same execution-cell runtime pack more than once."
      }
      return undefined
    }),
  )
  .annotate({ identifier: "FolderKindMetadata" })
export type FolderKindMetadata = Schema.Schema.Type<
  typeof FolderKindMetadataSchema
>

export const FolderKindProviderCapabilitySchema = Schema.Struct({
  type: Schema.Literal("folder_kind_provider"),
  providerId: FolderKindProviderIdSchema,
  serviceId: FolderKindProviderServiceIdSchema,
  protocol: Schema.Struct({
    id: Schema.Literal(FOLDER_KIND_PROVIDER_PROTOCOL_ID),
    version: Schema.Literal(FOLDER_KIND_PROVIDER_PROTOCOL_VERSION),
    range: Schema.Literal(FOLDER_KIND_PROVIDER_PROTOCOL_RANGE),
  }),
  lifecycleScope: Schema.Literal("space"),
  metadata: FolderKindMetadataSchema,
}).annotate({ identifier: "FolderKindProviderCapability" })
export type FolderKindProviderCapability = Schema.Schema.Type<
  typeof FolderKindProviderCapabilitySchema
>

export const FolderKindListResultSchema = Schema.Struct({
  kinds: Schema.Array(
    Schema.Struct({
      metadata: FolderKindMetadataSchema,
      availability: FolderKindAvailabilitySchema,
    }),
  ).check(Schema.isMaxLength(256)),
}).annotate({ identifier: "FolderKindListResult" })
export type FolderKindListResult = Schema.Schema.Type<
  typeof FolderKindListResultSchema
>

export type FolderProviderOpaqueValue = Schema.Schema.Type<
  typeof FolderProviderOpaqueValueSchema
>
