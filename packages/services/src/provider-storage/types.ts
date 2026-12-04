import { Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const ByteSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(255),
)
export const PROVIDER_STORAGE_MAX_BLOB_BYTES = 67_108_864
export const ProviderStorageBinaryBytesSchema = Schema.Array(ByteSchema).check(
  Schema.makeFilter((bytes) =>
    bytes.length <= PROVIDER_STORAGE_MAX_BLOB_BYTES
      ? undefined
      : "Provider binary blob exceeds the 64 MiB operation limit.",
  ),
)

export const ProviderStorageKindSchema = Schema.Literals(["kv", "blob"])
export type ProviderStorageKind = Schema.Schema.Type<
  typeof ProviderStorageKindSchema
>

export const ProviderStorageScopeSchema = Schema.Literals(["user", "space"])
export type ProviderStorageScope = Schema.Schema.Type<
  typeof ProviderStorageScopeSchema
>

export const ProviderStorageNeedSchema = Schema.Struct({
  kind: ProviderStorageKindSchema,
  scope: ProviderStorageScopeSchema,
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageNeed = Schema.Schema.Type<
  typeof ProviderStorageNeedSchema
>

export type ProviderStorageNeedInput = ProviderStorageNeed

export const ProviderStorageNeedsSchema = Schema.Array(
  ProviderStorageNeedSchema,
)
export type ProviderStorageNeeds = Schema.Schema.Type<
  typeof ProviderStorageNeedsSchema
>

export const ProviderStorageKvReadRequestSchema = Schema.Struct({
  key: NonEmptyTrimmedString,
  scope: Schema.optional(ProviderStorageScopeSchema),
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageKvReadRequest = Schema.Schema.Type<
  typeof ProviderStorageKvReadRequestSchema
>

export const ProviderStorageKvWriteRequestSchema = Schema.Struct({
  ...ProviderStorageKvReadRequestSchema.fields,
  value: Schema.Unknown,
})
export type ProviderStorageKvWriteRequest = Schema.Schema.Type<
  typeof ProviderStorageKvWriteRequestSchema
>

export const ProviderStorageKvValueSchema = Schema.Unknown
export type ProviderStorageKvValue = Schema.Schema.Type<
  typeof ProviderStorageKvValueSchema
>

export const ProviderStorageKvListRequestSchema = Schema.Struct({
  prefix: Schema.optional(Schema.String),
  scope: Schema.optional(ProviderStorageScopeSchema),
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageKvListRequest = Schema.Schema.Type<
  typeof ProviderStorageKvListRequestSchema
>

export const ProviderStorageKvListEntrySchema = Schema.Struct({
  key: Schema.String,
  value: Schema.Unknown,
})
export type ProviderStorageKvListEntry = Schema.Schema.Type<
  typeof ProviderStorageKvListEntrySchema
>

export const ProviderStorageBlobPutRequestSchema = Schema.Struct({
  content: Schema.String,
  mediaType: Schema.optional(NonEmptyTrimmedString),
  scope: Schema.optional(ProviderStorageScopeSchema),
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageBlobPutRequest = Schema.Schema.Type<
  typeof ProviderStorageBlobPutRequestSchema
>

export const ProviderStorageBlobPutBytesRequestSchema = Schema.Struct({
  content: ProviderStorageBinaryBytesSchema,
  mediaType: Schema.optional(NonEmptyTrimmedString),
  scope: Schema.optional(ProviderStorageScopeSchema),
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageBlobPutBytesRequest = Schema.Schema.Type<
  typeof ProviderStorageBlobPutBytesRequestSchema
>

export const ProviderStorageBlobReadRequestSchema = Schema.Struct({
  contentAddress: NonEmptyTrimmedString,
  scope: Schema.optional(ProviderStorageScopeSchema),
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageBlobReadRequest = Schema.Schema.Type<
  typeof ProviderStorageBlobReadRequestSchema
>

export const ProviderStorageBlobPutResponseSchema = Schema.Struct({
  contentAddress: NonEmptyTrimmedString,
  bytes: Schema.Number,
  mediaType: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageBlobPutResponse = Schema.Schema.Type<
  typeof ProviderStorageBlobPutResponseSchema
>

export type ProviderStorageKvApi = {
  readonly get: (
    input: string | ProviderStorageKvReadRequest,
  ) => Promise<ProviderStorageKvValue>
  readonly set: (input: ProviderStorageKvWriteRequest) => Promise<void>
  readonly delete: (
    input: string | ProviderStorageKvReadRequest,
  ) => Promise<void>
  readonly list: (
    input?: ProviderStorageKvListRequest,
  ) => Promise<ReadonlyArray<ProviderStorageKvListEntry>>
}

export type ProviderStorageBlobApi = {
  readonly put: (
    input: ProviderStorageBlobPutRequest,
  ) => Promise<ProviderStorageBlobPutResponse>
  readonly get: (
    input: string | ProviderStorageBlobReadRequest,
  ) => Promise<string | undefined>
  readonly putBytes: (
    input: ProviderStorageBlobPutBytesRequest,
  ) => Promise<ProviderStorageBlobPutResponse>
  readonly getBytes: (
    input: string | ProviderStorageBlobReadRequest,
  ) => Promise<ReadonlyArray<number> | undefined>
}

export type ProviderStorageContext = {
  readonly kv?: ProviderStorageKvApi
  readonly blob?: ProviderStorageBlobApi
}

export const ProviderStorageOperationContextSchema = Schema.Struct({
  pluginId: NonEmptyTrimmedString,
  serviceId: NonEmptyTrimmedString,
  personId: NonEmptyTrimmedString,
  spaceSlug: Schema.optional(NonEmptyTrimmedString),
  spaceId: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageOperationContext = Schema.Schema.Type<
  typeof ProviderStorageOperationContextSchema
>

export const ProviderStorageOperationScopeSchema = Schema.Struct({
  ...ProviderStorageOperationContextSchema.fields,
  scope: ProviderStorageScopeSchema,
  namespace: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageOperationScope = Schema.Schema.Type<
  typeof ProviderStorageOperationScopeSchema
>

export const ProviderStorageKvGetInputSchema = Schema.Struct({
  ...ProviderStorageOperationScopeSchema.fields,
  key: NonEmptyTrimmedString,
})
export type ProviderStorageKvGetInput = Schema.Schema.Type<
  typeof ProviderStorageKvGetInputSchema
>

export const ProviderStorageKvSetInputSchema = Schema.Struct({
  ...ProviderStorageKvGetInputSchema.fields,
  value: Schema.Unknown,
})
export type ProviderStorageKvSetInput = Schema.Schema.Type<
  typeof ProviderStorageKvSetInputSchema
>

export const ProviderStorageKvListInputSchema = Schema.Struct({
  ...ProviderStorageOperationScopeSchema.fields,
  prefix: Schema.optional(Schema.String),
})
export type ProviderStorageKvListInput = Schema.Schema.Type<
  typeof ProviderStorageKvListInputSchema
>

export const ProviderStorageBlobPutInputSchema = Schema.Struct({
  ...ProviderStorageOperationScopeSchema.fields,
  content: Schema.String,
  mediaType: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageBlobPutInput = Schema.Schema.Type<
  typeof ProviderStorageBlobPutInputSchema
>

export const ProviderStorageBlobPutBytesInputSchema = Schema.Struct({
  ...ProviderStorageOperationScopeSchema.fields,
  content: ProviderStorageBinaryBytesSchema,
  mediaType: Schema.optional(NonEmptyTrimmedString),
})
export type ProviderStorageBlobPutBytesInput = Schema.Schema.Type<
  typeof ProviderStorageBlobPutBytesInputSchema
>

export const ProviderStorageBlobGetInputSchema = Schema.Struct({
  ...ProviderStorageOperationScopeSchema.fields,
  contentAddress: NonEmptyTrimmedString,
})
export type ProviderStorageBlobGetInput = Schema.Schema.Type<
  typeof ProviderStorageBlobGetInputSchema
>

export const decodeProviderStorageNeeds = Schema.decodeUnknownSync(
  ProviderStorageNeedsSchema,
)
