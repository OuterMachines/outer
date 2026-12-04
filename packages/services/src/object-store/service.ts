import type { Effect, Scope } from "effect"
import * as EffectContext from "effect/Context"
import type { StreamingHash } from "#services/streaming-hash/index"
import type {
  ObjectStoreContentAddress,
  ObjectStoreCopyToRequest,
  ObjectStoreError,
  ObjectStoreGcReport,
  ObjectStoreGcRequest,
  ObjectStoreListRequest,
  ObjectStoreObjectRef,
  ObjectStoreObjectStat,
  ObjectStoreOpenWriterRequest,
  ObjectStorePutAllRequest,
  ObjectStorePutBytesRequest,
  ObjectStorePutFileRequest,
  ObjectStorePutRequest,
  ObjectStoreReadRangeRequest,
  ObjectStoreReadRequest,
} from "#services/object-store/types"

export type ObjectStoreWriter = {
  readonly append: (bytes: Uint8Array) => Effect.Effect<void, ObjectStoreError>
  readonly commit: Effect.Effect<ObjectStoreObjectRef, ObjectStoreError>
}

/**
 * The kernel object store: one content-addressed facility with namespaced
 * ownership. Every operation is scoped to a single namespace; garbage
 * collection can never cross a namespace boundary by construction.
 */
export interface ObjectStoreServiceApi {
  readonly put: (
    input: ObjectStorePutRequest,
  ) => Effect.Effect<ObjectStoreObjectRef, ObjectStoreError>
  readonly putBytes: (
    input: ObjectStorePutBytesRequest,
  ) => Effect.Effect<ObjectStoreObjectRef, ObjectStoreError>
  readonly putFile: (
    input: ObjectStorePutFileRequest,
  ) => Effect.Effect<ObjectStoreObjectRef, ObjectStoreError, StreamingHash>
  readonly putAll: (
    input: ObjectStorePutAllRequest,
  ) => Effect.Effect<void, ObjectStoreError, StreamingHash>
  readonly openWriter: (
    input: ObjectStoreOpenWriterRequest,
  ) => Effect.Effect<
    ObjectStoreWriter,
    ObjectStoreError,
    StreamingHash | Scope.Scope
  >
  readonly copyTo: (
    input: ObjectStoreCopyToRequest,
  ) => Effect.Effect<void, ObjectStoreError>
  readonly readRange: (
    input: ObjectStoreReadRangeRequest,
  ) => Effect.Effect<Uint8Array, ObjectStoreError>
  readonly availableBytes: Effect.Effect<number, ObjectStoreError>
  readonly get: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<string, ObjectStoreError>
  readonly read: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<string | undefined, ObjectStoreError>
  readonly getBytes: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<Uint8Array, ObjectStoreError>
  readonly readBytes: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<Uint8Array | undefined, ObjectStoreError>
  readonly has: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<boolean, ObjectStoreError>
  readonly hold: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<boolean, ObjectStoreError>
  readonly list: (
    input: ObjectStoreListRequest,
  ) => Effect.Effect<readonly ObjectStoreContentAddress[], ObjectStoreError>
  readonly stat: (
    input: ObjectStoreReadRequest,
  ) => Effect.Effect<ObjectStoreObjectStat | undefined, ObjectStoreError>
  readonly collectGarbage: (
    input: ObjectStoreGcRequest,
  ) => Effect.Effect<ObjectStoreGcReport, ObjectStoreError>
}

export class ObjectStoreService extends EffectContext.Service<
  ObjectStoreService,
  ObjectStoreServiceApi
>()("@outer/services/ObjectStoreService") {}
