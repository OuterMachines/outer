import { Schema } from "effect"
import { Protocol } from "../protocol/index.js"
import {
  RuntimeProviderStorageService,
  type RuntimeProviderStorageServiceApi,
} from "./service.js"
import {
  ProviderStorageBinaryBytesSchema,
  ProviderStorageBlobGetInputSchema,
  ProviderStorageBlobPutBytesInputSchema,
  ProviderStorageBlobPutInputSchema,
  ProviderStorageBlobPutResponseSchema,
  ProviderStorageKvGetInputSchema,
  ProviderStorageKvListEntrySchema,
  ProviderStorageKvListInputSchema,
  ProviderStorageKvSetInputSchema,
} from "./types.js"

export const ProviderStorageProtocol = Protocol.make({
  id: "outer.provider-storage",
  version: "1.1.0",
  summary:
    "Provides scoped KV records and blob objects for provider-owned state.",
  operations: {
    kvGet: {
      summary: "Read one provider-scoped KV record.",
      request: ProviderStorageKvGetInputSchema,
      response: Schema.NullOr(Schema.Unknown),
    },
    kvSet: {
      summary: "Write one provider-scoped KV record.",
      request: ProviderStorageKvSetInputSchema,
      response: Schema.Void,
    },
    kvDelete: {
      summary: "Delete one provider-scoped KV record.",
      request: ProviderStorageKvGetInputSchema,
      response: Schema.Void,
    },
    kvList: {
      summary: "List provider-scoped KV records by optional key prefix.",
      request: ProviderStorageKvListInputSchema,
      response: Schema.Array(ProviderStorageKvListEntrySchema),
    },
    blobPut: {
      summary: "Write provider-scoped blob content into the object store.",
      request: ProviderStorageBlobPutInputSchema,
      response: ProviderStorageBlobPutResponseSchema,
    },
    blobGet: {
      summary: "Read provider-scoped blob content from the object store.",
      request: ProviderStorageBlobGetInputSchema,
      response: Schema.UndefinedOr(Schema.String),
    },
    blobPutBytes: {
      summary: "Write exact provider-scoped binary blob bytes.",
      request: ProviderStorageBlobPutBytesInputSchema,
      response: ProviderStorageBlobPutResponseSchema,
    },
    blobGetBytes: {
      summary: "Read exact provider-scoped binary blob bytes.",
      request: ProviderStorageBlobGetInputSchema,
      response: Schema.UndefinedOr(ProviderStorageBinaryBytesSchema),
    },
  },
  runtimeService: RuntimeProviderStorageService,
  authority: [],
})

export { RuntimeProviderStorageService, type RuntimeProviderStorageServiceApi }
