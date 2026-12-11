import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  makeFileObjectStore,
  type ObjectStoreServiceApi,
} from "@outer/services/object-store"
import {
  type ProviderStorageBlobGetInput,
  type ProviderStorageBlobPutBytesInput,
  type ProviderStorageBlobPutInput,
  type ProviderStorageKvGetInput,
  type ProviderStorageKvListInput,
  type ProviderStorageKvSetInput,
  type ProviderStorageKvValue,
  type ProviderStorageOperationScope,
  RuntimeProviderStorageService,
} from "@outer/services/provider-storage"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { and, asc, eq, sql } from "drizzle-orm"
import { Effect, Layer, Schema } from "effect"
import { Path } from "effect/Path"
import { durableIdentityPathSegment } from "#outer/crypto/hash"
import { outerRuntimeProviderStorageKv as providerStorageKv } from "#outer/database/runtime-service-local-schema"
import {
  outerRuntimeRoots,
  durableRuntimePathSegment,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import * as Crypto from "@outer/utils/crypto"

function storageError(message: string) {
  return new Error(message)
}

function storageErrorFromCause(cause: unknown) {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

function normalizeNamespace(
  namespace: string | undefined,
  crypto: typeof Crypto.Crypto.Service,
) {
  return durableRuntimePathSegment(
    namespace ?? "default",
    "provider-storage-namespace",
  ).pipe(Effect.provideService(Crypto.Crypto, crypto))
}

function normalizeSpaceId(input: ProviderStorageOperationScope) {
  return Effect.gen(function* () {
    if (input.scope === "user") return ""
    const spaceId = input.spaceId?.trim()
    if (!spaceId) {
      return yield* Effect.fail(
        storageError("Space-scoped provider storage requires spaceId."),
      )
    }
    return spaceId
  })
}

function kvIdentity(
  input: ProviderStorageOperationScope,
  crypto: typeof Crypto.Crypto.Service,
) {
  return Effect.gen(function* () {
    const spaceId = yield* normalizeSpaceId(input)
    const namespace = yield* normalizeNamespace(input.namespace, crypto)
    return {
      personId: input.personId.trim(),
      pluginId: input.pluginId.trim(),
      serviceId: input.serviceId.trim(),
      scope: input.scope,
      spaceId,
      namespace,
    }
  })
}

function kvWhere(
  table: typeof providerStorageKv,
  input: ProviderStorageOperationScope & { readonly key?: string },
  crypto: typeof Crypto.Crypto.Service,
) {
  return Effect.gen(function* () {
    const identity = yield* kvIdentity(input, crypto)
    const filters = [
      eq(table.personId, identity.personId),
      eq(table.pluginId, identity.pluginId),
      eq(table.serviceId, identity.serviceId),
      eq(table.scope, identity.scope),
      eq(table.spaceId, identity.spaceId),
      eq(table.namespace, identity.namespace),
    ]
    return and(
      ...(input.key === undefined
        ? filters
        : [...filters, eq(table.key, input.key)]),
    )
  })
}

const ProviderStorageJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeProviderStorageJson = Schema.decodeUnknownEffect(
  ProviderStorageJsonSchema,
)
const encodeProviderStorageJson = Schema.encodeEffect(ProviderStorageJsonSchema)

function decodeValue(value: string) {
  return decodeProviderStorageJson(value).pipe(
    Effect.mapError(storageErrorFromCause),
  )
}

function encodeValue(value: ProviderStorageKvValue) {
  return encodeProviderStorageJson(value ?? null).pipe(
    Effect.mapError(storageErrorFromCause),
  )
}

function providerObjectNamespace(
  input: ProviderStorageOperationScope,
  crypto: typeof Crypto.Crypto.Service,
) {
  return Effect.gen(function* () {
    const spaceId = yield* normalizeSpaceId(input)
    const namespace = yield* normalizeNamespace(input.namespace, crypto)
    return yield* durableIdentityPathSegment(
      "provider",
      "outer.provider-storage.object-namespace.v1",
      [
        input.personId.trim(),
        input.pluginId.trim(),
        input.serviceId.trim(),
        input.scope,
        spaceId,
        namespace,
      ],
    ).pipe(Effect.provideService(Crypto.Crypto, crypto))
  })
}

function makeProviderStorageApi(input: {
  readonly sqlite: SqliteGatewayDatabaseService
  readonly objects: ObjectStoreServiceApi
  readonly crypto: typeof Crypto.Crypto.Service
}) {
  const db = input.sqlite.db
  return RuntimeProviderStorageService.of({
    kvGet: (request: ProviderStorageKvGetInput) =>
      Effect.gen(function* () {
        const where = yield* kvWhere(providerStorageKv, request, input.crypto)
        const row = yield* db
          .select()
          .from(providerStorageKv)
          .where(where)
          .limit(1)
          .get()
        return row ? yield* decodeValue(row.valueJson) : null
      }).pipe(Effect.mapError(storageErrorFromCause)),
    kvSet: (request: ProviderStorageKvSetInput) =>
      Effect.gen(function* () {
        const identity = yield* kvIdentity(request, input.crypto)
        const valueJson = yield* encodeValue(request.value)
        const row = {
          ...identity,
          key: request.key,
          valueJson,
          updatedAt: new Date().toISOString(),
        }
        yield* db
          .insert(providerStorageKv)
          .values(row)
          .onConflictDoUpdate({
            target: [
              providerStorageKv.personId,
              providerStorageKv.pluginId,
              providerStorageKv.serviceId,
              providerStorageKv.scope,
              providerStorageKv.spaceId,
              providerStorageKv.namespace,
              providerStorageKv.key,
            ],
            set: {
              valueJson: row.valueJson,
              updatedAt: row.updatedAt,
            },
          })
          .run()
      }).pipe(Effect.mapError(storageErrorFromCause)),
    kvDelete: (request: ProviderStorageKvGetInput) =>
      Effect.gen(function* () {
        const where = yield* kvWhere(providerStorageKv, request, input.crypto)
        yield* db.delete(providerStorageKv).where(where).run()
      }).pipe(Effect.mapError(storageErrorFromCause)),
    kvList: (request: ProviderStorageKvListInput) =>
      Effect.gen(function* () {
        const baseWhere = yield* kvWhere(
          providerStorageKv,
          request,
          input.crypto,
        )
        const where =
          request.prefix === undefined
            ? baseWhere
            : and(
                baseWhere,
                sql`substr(${providerStorageKv.key}, 1, ${request.prefix.length}) = ${request.prefix}`,
              )
        const rows = yield* db
          .select({
            key: providerStorageKv.key,
            valueJson: providerStorageKv.valueJson,
          })
          .from(providerStorageKv)
          .where(where)
          .orderBy(asc(providerStorageKv.key))
          .all()
        return yield* Effect.forEach(rows, (row) =>
          decodeValue(row.valueJson).pipe(
            Effect.map((value) => ({ key: row.key, value })),
          ),
        )
      }).pipe(Effect.mapError(storageErrorFromCause)),
    blobPut: (request: ProviderStorageBlobPutInput) =>
      Effect.gen(function* () {
        const namespace = yield* providerObjectNamespace(request, input.crypto)
        const ref = yield* input.objects.put({
          namespace,
          content: request.content,
          ...(request.mediaType ? { mediaType: request.mediaType } : {}),
        })
        return {
          contentAddress: ref.contentAddress,
          bytes: ref.bytes,
          ...(ref.mediaType ? { mediaType: ref.mediaType } : {}),
        }
      }).pipe(Effect.mapError(storageErrorFromCause)),
    blobGet: (request: ProviderStorageBlobGetInput) =>
      Effect.gen(function* () {
        const namespace = yield* providerObjectNamespace(request, input.crypto)
        return yield* input.objects.read({
          namespace,
          contentAddress: request.contentAddress,
        })
      }).pipe(Effect.mapError(storageErrorFromCause)),
    blobPutBytes: (request: ProviderStorageBlobPutBytesInput) =>
      Effect.gen(function* () {
        const namespace = yield* providerObjectNamespace(request, input.crypto)
        const ref = yield* input.objects.putBytes({
          namespace,
          content: Uint8Array.from(request.content),
          ...(request.mediaType ? { mediaType: request.mediaType } : {}),
        })
        return {
          contentAddress: ref.contentAddress,
          bytes: ref.bytes,
          ...(ref.mediaType ? { mediaType: ref.mediaType } : {}),
        }
      }).pipe(Effect.mapError(storageErrorFromCause)),
    blobGetBytes: (request: ProviderStorageBlobGetInput) =>
      Effect.gen(function* () {
        const namespace = yield* providerObjectNamespace(request, input.crypto)
        const bytes = yield* input.objects.readBytes({
          namespace,
          contentAddress: request.contentAddress,
        })
        return bytes ? Array.from(bytes) : undefined
      }).pipe(Effect.mapError(storageErrorFromCause)),
  })
}

export const outerProviderStorageServiceLayer = Layer.effect(
  RuntimeProviderStorageService,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    const objects = yield* makeFileObjectStore({
      root: path.join(roots.dataRoot, "provider-storage", "object-store"),
      workspaceRoots: [roots.workspacesRoot],
    })
    return makeProviderStorageApi({ sqlite, objects, crypto })
  }),
).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
