import { Schema } from "effect"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeNumber = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)

/**
 * A namespace names the owning subsystem of a set of objects (`bundles`,
 * `declarations`, `plans`, ...). Retention and GC policy belong
 * to the namespace owner; the store never reasons across namespaces.
 */
const ObjectStoreNamespace = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isPattern(/^[a-z][a-z0-9_-]*$/),
)
type ObjectStoreNamespace = Schema.Schema.Type<typeof ObjectStoreNamespace>

/** The unified addressing scheme: `sha256:<64 hex>`. */
export const ObjectStoreContentAddress = Schema.Trim.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
export type ObjectStoreContentAddress = Schema.Schema.Type<
  typeof ObjectStoreContentAddress
>

export const ObjectStoreObjectRef = Schema.Struct({
  namespace: ObjectStoreNamespace,
  contentAddress: ObjectStoreContentAddress,
  bytes: NonNegativeNumber,
  mediaType: Schema.optional(NonEmptyString),
})
export type ObjectStoreObjectRef = Schema.Schema.Type<
  typeof ObjectStoreObjectRef
>

export const ObjectStorePutRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  content: Schema.String,
  mediaType: Schema.optional(NonEmptyString),
})
export type ObjectStorePutRequest = Schema.Schema.Type<
  typeof ObjectStorePutRequest
>

/** Binary object input; bytes are hashed and persisted without text coercion. */
export const ObjectStorePutBytesRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  content: Schema.instanceOf(Uint8Array),
  mediaType: Schema.optional(NonEmptyString),
})
export type ObjectStorePutBytesRequest = Schema.Schema.Type<
  typeof ObjectStorePutBytesRequest
>

export const ObjectStorePutAllRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  objects: Schema.Array(
    Schema.Struct({
      contentAddress: ObjectStoreContentAddress,
      content: Schema.instanceOf(Uint8Array),
    }),
  ),
})
export type ObjectStorePutAllRequest = Schema.Schema.Type<
  typeof ObjectStorePutAllRequest
>

export const ObjectStoreReadRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  contentAddress: ObjectStoreContentAddress,
})
export type ObjectStoreReadRequest = Schema.Schema.Type<
  typeof ObjectStoreReadRequest
>

export const ObjectStorePutFileRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  sourcePath: NonEmptyString,
  mediaType: Schema.optional(NonEmptyString),
})
export type ObjectStorePutFileRequest = Schema.Schema.Type<
  typeof ObjectStorePutFileRequest
>

export const ObjectStoreCopyToRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  contentAddress: ObjectStoreContentAddress,
  targetPath: NonEmptyString,
})
export type ObjectStoreCopyToRequest = Schema.Schema.Type<
  typeof ObjectStoreCopyToRequest
>

export const ObjectStoreReadRangeRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  contentAddress: ObjectStoreContentAddress,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  maxBytes: Schema.Int.check(Schema.isGreaterThan(0)),
})
export type ObjectStoreReadRangeRequest = Schema.Schema.Type<
  typeof ObjectStoreReadRangeRequest
>

export const ObjectStoreOpenWriterRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  mediaType: Schema.optional(NonEmptyString),
})
export type ObjectStoreOpenWriterRequest = Schema.Schema.Type<
  typeof ObjectStoreOpenWriterRequest
>

export const ObjectStoreListRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  among: Schema.optional(Schema.Array(ObjectStoreContentAddress)),
  writtenBeforeMs: Schema.optional(NonNegativeNumber),
})
export type ObjectStoreListRequest = Schema.Schema.Type<
  typeof ObjectStoreListRequest
>

/**
 * Per-object metadata for retention decisions: `storedAtMs` is the epoch
 * millisecond timestamp of the object's first write (content-addressed
 * objects are written once; later identical puts never rewrite).
 */
export const ObjectStoreObjectStat = Schema.Struct({
  namespace: ObjectStoreNamespace,
  contentAddress: ObjectStoreContentAddress,
  bytes: NonNegativeNumber,
  storedAtMs: NonNegativeNumber,
})
export type ObjectStoreObjectStat = Schema.Schema.Type<
  typeof ObjectStoreObjectStat
>

/**
 * Garbage collection is namespace-scoped by construction: a sweep names
 * exactly one namespace and the set of addresses its owner considers live.
 * Objects in any other namespace are structurally out of reach.
 */
export const ObjectStoreGcRequest = Schema.Struct({
  namespace: ObjectStoreNamespace,
  live: Schema.Array(ObjectStoreContentAddress),
  keepWrittenSinceMs: Schema.optional(NonNegativeNumber),
  onlyContentAddresses: Schema.optional(
    Schema.Array(ObjectStoreContentAddress),
  ),
})
export type ObjectStoreGcRequest = Schema.Schema.Type<
  typeof ObjectStoreGcRequest
>

export const ObjectStoreGcReport = Schema.Struct({
  namespace: ObjectStoreNamespace,
  scanned: NonNegativeNumber,
  retained: NonNegativeNumber,
  reclaimed: Schema.Array(ObjectStoreContentAddress),
})
export type ObjectStoreGcReport = Schema.Schema.Type<typeof ObjectStoreGcReport>

export const ObjectStoreError = Schema.Struct({
  code: NonEmptyString,
  message: Schema.String,
  details: Schema.optional(UnknownRecord),
})
export type ObjectStoreError = Schema.Schema.Type<typeof ObjectStoreError>
