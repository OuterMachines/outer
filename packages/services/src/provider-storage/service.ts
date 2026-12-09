import type { Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  ProviderStorageBlobGetInput,
  ProviderStorageBlobPutBytesInput,
  ProviderStorageBlobPutInput,
  ProviderStorageBlobPutResponse,
  ProviderStorageKvGetInput,
  ProviderStorageKvListEntry,
  ProviderStorageKvListInput,
  ProviderStorageKvSetInput,
  ProviderStorageKvValue,
} from "./types.js"

export type RuntimeProviderStorageServiceApi = {
  readonly kvGet: (
    input: ProviderStorageKvGetInput,
  ) => Effect.Effect<ProviderStorageKvValue, Error>
  readonly kvSet: (
    input: ProviderStorageKvSetInput,
  ) => Effect.Effect<void, Error>
  readonly kvDelete: (
    input: ProviderStorageKvGetInput,
  ) => Effect.Effect<void, Error>
  readonly kvList: (
    input: ProviderStorageKvListInput,
  ) => Effect.Effect<ReadonlyArray<ProviderStorageKvListEntry>, Error>
  readonly blobPut: (
    input: ProviderStorageBlobPutInput,
  ) => Effect.Effect<ProviderStorageBlobPutResponse, Error>
  readonly blobGet: (
    input: ProviderStorageBlobGetInput,
  ) => Effect.Effect<string | undefined, Error>
  readonly blobPutBytes: (
    input: ProviderStorageBlobPutBytesInput,
  ) => Effect.Effect<ProviderStorageBlobPutResponse, Error>
  readonly blobGetBytes: (
    input: ProviderStorageBlobGetInput,
  ) => Effect.Effect<ReadonlyArray<number> | undefined, Error>
}

export class RuntimeProviderStorageService extends EffectContext.Service<
  RuntimeProviderStorageService,
  RuntimeProviderStorageServiceApi
>()("@outer/services/RuntimeProviderStorageService") {}
