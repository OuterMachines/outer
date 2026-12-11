import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  makeFileObjectStore,
  type ObjectStoreServiceApi,
} from "@outer/services/object-store"
import {
  ProviderStorageBinaryBytesSchema,
  type ProviderStorageBlobPutResponse,
  type ProviderStorageKvListEntry,
} from "@outer/services/provider-storage"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { and, asc, eq, sql } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import { Path } from "effect/Path"
import { outerTaskProviderStorageKv as providerStorageKv } from "#outer/database/task-service-local-schema"
import { outerRuntimeRoots } from "../../runtime/services/plugin-runtime/runtime-paths.js"
import type { TaskAuthorityContext } from "#outer/task/authority/context"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const ProviderStorageScope = Schema.Literals(["user", "space", "task"])

export const PROVIDER_STORAGE_SCOPE = "provider_storage" as const
export const PROVIDER_STORAGE_FOLDER = "provider-storage-v2" as const

const ProviderStorageAuthoritySchema = Schema.Struct({
  providerId: NonEmptyString,
  pluginId: NonEmptyString,
  serviceId: NonEmptyString,
  personId: NonEmptyString,
  profileId: Schema.optional(NonEmptyString),
  spaceId: NonEmptyString,
  taskId: NonEmptyString,
  attemptId: NonEmptyString,
  scope: ProviderStorageScope,
  namespace: Schema.optional(NonEmptyString),
  authorityScope: NonEmptyString,
  authorityContext: Schema.Unknown,
  grantedScopes: Schema.Array(NonEmptyString),
  decisionAffecting: Schema.optional(Schema.Boolean),
})
export type ProviderStorageAuthority = Omit<
  Schema.Schema.Type<typeof ProviderStorageAuthoritySchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export const ProviderStorageKvGetInputSchema = Schema.Struct({
  ...ProviderStorageAuthoritySchema.fields,
  key: NonEmptyString,
})
export type ProviderStorageKvGetInput = Omit<
  Schema.Schema.Type<typeof ProviderStorageKvGetInputSchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export const ProviderStorageKvSetInputSchema = Schema.Struct({
  ...ProviderStorageKvGetInputSchema.fields,
  value: Schema.Unknown,
})
export type ProviderStorageKvSetInput = Omit<
  Schema.Schema.Type<typeof ProviderStorageKvSetInputSchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export const ProviderStorageKvListInputSchema = Schema.Struct({
  ...ProviderStorageAuthoritySchema.fields,
  prefix: Schema.optional(Schema.String),
})
export type ProviderStorageKvListInput = Omit<
  Schema.Schema.Type<typeof ProviderStorageKvListInputSchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export const ProviderStorageBlobPutInputSchema = Schema.Struct({
  ...ProviderStorageAuthoritySchema.fields,
  content: Schema.String,
  mediaType: Schema.optional(NonEmptyString),
})
export type ProviderStorageBlobPutInput = Omit<
  Schema.Schema.Type<typeof ProviderStorageBlobPutInputSchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export const ProviderStorageBlobPutBytesInputSchema = Schema.Struct({
  ...ProviderStorageAuthoritySchema.fields,
  content: ProviderStorageBinaryBytesSchema,
  mediaType: Schema.optional(NonEmptyString),
})
export type ProviderStorageBlobPutBytesInput = Omit<
  Schema.Schema.Type<typeof ProviderStorageBlobPutBytesInputSchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export const ProviderStorageBlobGetInputSchema = Schema.Struct({
  ...ProviderStorageAuthoritySchema.fields,
  contentAddress: NonEmptyString,
})
export type ProviderStorageBlobGetInput = Omit<
  Schema.Schema.Type<typeof ProviderStorageBlobGetInputSchema>,
  "authorityContext"
> & {
  readonly authorityContext: TaskAuthorityContext
}

export class ProviderStorageV2Error extends Data.TaggedError(
  "ProviderStorageV2Error",
)<{
  readonly reason: string
}> {}

export type TaskProviderStorageServiceApi = {
  readonly kvGet: (
    input: ProviderStorageKvGetInput,
  ) => Effect.Effect<{ readonly value: unknown }, ProviderStorageV2Error>
  readonly kvSet: (
    input: ProviderStorageKvSetInput,
  ) => Effect.Effect<Record<string, never>, ProviderStorageV2Error>
  readonly kvDelete: (
    input: ProviderStorageKvGetInput,
  ) => Effect.Effect<Record<string, never>, ProviderStorageV2Error>
  readonly kvList: (input: ProviderStorageKvListInput) => Effect.Effect<
    {
      readonly entries: ReadonlyArray<ProviderStorageKvListEntry>
    },
    ProviderStorageV2Error
  >
  readonly blobPut: (
    input: ProviderStorageBlobPutInput,
  ) => Effect.Effect<ProviderStorageBlobPutResponse, ProviderStorageV2Error>
  readonly blobGet: (
    input: ProviderStorageBlobGetInput,
  ) => Effect.Effect<
    { readonly content: string | undefined },
    ProviderStorageV2Error
  >
  readonly blobPutBytes: (
    input: ProviderStorageBlobPutBytesInput,
  ) => Effect.Effect<ProviderStorageBlobPutResponse, ProviderStorageV2Error>
  readonly blobGetBytes: (input: ProviderStorageBlobGetInput) => Effect.Effect<
    {
      readonly content: ReadonlyArray<number> | undefined
    },
    ProviderStorageV2Error
  >
}

/**
 * TaskProviderStorageService is the Task-rooted provider private-state boundary.
 * Providers may keep opaque state, but any state access that can influence Task
 * must prove invocation/provider authority and leaves a receipt that never
 * serializes the stored value.
 */
export class TaskProviderStorageService extends EffectContext.Service<
  TaskProviderStorageService,
  TaskProviderStorageServiceApi
>()("@outer/distro/TaskProviderStorageService") {}

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
)

function nowIso() {
  return new Date().toISOString()
}

function profileId(input: ProviderStorageAuthority) {
  return input.profileId ?? ""
}

function namespace(input: ProviderStorageAuthority) {
  return input.namespace ?? "default"
}

function hasAttemptSubject(input: ProviderStorageAuthority) {
  return input.authorityContext.subjects.some(
    (subject) =>
      subject.kind === "attempt" &&
      subject.taskId === input.taskId &&
      subject.attemptId === input.attemptId,
  )
}

function hasProviderSubject(input: ProviderStorageAuthority) {
  return input.authorityContext.subjects.some(
    (subject) =>
      subject.kind === "provider_code" &&
      subject.providerId === input.providerId,
  )
}

function matchingAuthorityScopes(input: ProviderStorageAuthority) {
  return input.grantedScopes.filter(
    (scope) =>
      scope === PROVIDER_STORAGE_SCOPE || scope === input.authorityScope,
  )
}

function providerStorageFailure(error: unknown) {
  return Schema.is(Schema.instanceOf(ProviderStorageV2Error))(error)
    ? error
    : new ProviderStorageV2Error({
        reason: error instanceof Error ? error.message : String(error),
      })
}

function validateAuthority(input: ProviderStorageAuthority) {
  if (input.authorityContext.taskId !== input.taskId) {
    return Effect.fail(
      new ProviderStorageV2Error({
        reason: "Provider storage authority context does not match Task.",
      }),
    )
  }
  if (input.authorityContext.attemptId !== input.attemptId) {
    return Effect.fail(
      new ProviderStorageV2Error({
        reason:
          "Provider storage requires the active invocation authority context.",
      }),
    )
  }
  if (!hasAttemptSubject(input)) {
    return Effect.fail(
      new ProviderStorageV2Error({
        reason: "Provider storage requires an invocation authority subject.",
      }),
    )
  }
  if (!hasProviderSubject(input)) {
    return Effect.fail(
      new ProviderStorageV2Error({
        reason:
          "Provider storage requires a matching provider authority subject.",
      }),
    )
  }
  if (matchingAuthorityScopes(input).length === 0) {
    return Effect.fail(
      new ProviderStorageV2Error({
        reason: "Provider storage requires an approved provider_storage grant.",
      }),
    )
  }
  return Effect.void
}

function kvWhere(input: ProviderStorageAuthority & { readonly key?: string }) {
  const filters = [
    eq(providerStorageKv.providerId, input.providerId),
    eq(providerStorageKv.pluginId, input.pluginId),
    eq(providerStorageKv.serviceId, input.serviceId),
    eq(providerStorageKv.personId, input.personId),
    eq(providerStorageKv.profileId, profileId(input)),
    eq(providerStorageKv.spaceId, input.spaceId),
    eq(providerStorageKv.taskId, input.taskId),
    eq(providerStorageKv.scope, input.scope),
    eq(providerStorageKv.namespace, namespace(input)),
    eq(providerStorageKv.authorityScope, input.authorityScope),
  ]
  return and(
    ...(input.key === undefined
      ? filters
      : [...filters, eq(providerStorageKv.key, input.key)]),
  )
}

function encodeNamespaceSegment(value: string) {
  return [...new TextEncoder().encode(value)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

function objectNamespace(input: ProviderStorageAuthority) {
  return `task_provider_${[
    input.providerId,
    input.pluginId,
    input.serviceId,
    input.personId,
    profileId(input),
    input.spaceId,
    input.taskId,
    input.scope,
    namespace(input),
    input.authorityScope,
  ]
    .map(encodeNamespaceSegment)
    .join("_")}`
}

export const taskProviderStorageServiceLayer = Layer.effect(
  TaskProviderStorageService,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    const path = yield* Path
    const roots = outerRuntimeRoots(path)
    const objects = yield* makeFileObjectStore({
      root: path.join(roots.dataRoot, PROVIDER_STORAGE_FOLDER, "object-store"),
      workspaceRoots: [roots.workspacesRoot],
    })

    const withAuthority = <A, E>(
      input: ProviderStorageAuthority,
      effect: Effect.Effect<A, E>,
    ) =>
      validateAuthority(input).pipe(
        Effect.andThen(effect),
        Effect.mapError(providerStorageFailure),
      )

    const blobPut = (
      objectStore: ObjectStoreServiceApi,
      request: ProviderStorageBlobPutInput,
    ) =>
      objectStore
        .put({
          namespace: objectNamespace(request),
          content: request.content,
          ...(request.mediaType ? { mediaType: request.mediaType } : {}),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new ProviderStorageV2Error({
                reason: error.message,
              }),
          ),
        )

    const blobGet = (
      objectStore: ObjectStoreServiceApi,
      request: ProviderStorageBlobGetInput,
    ) =>
      objectStore
        .read({
          namespace: objectNamespace(request),
          contentAddress: request.contentAddress,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new ProviderStorageV2Error({
                reason: error.message,
              }),
          ),
        )

    const blobPutBytes = (
      objectStore: ObjectStoreServiceApi,
      request: ProviderStorageBlobPutBytesInput,
    ) =>
      objectStore
        .putBytes({
          namespace: objectNamespace(request),
          content: Uint8Array.from(request.content),
          ...(request.mediaType ? { mediaType: request.mediaType } : {}),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new ProviderStorageV2Error({
                reason: error.message,
              }),
          ),
        )

    const blobGetBytes = (
      objectStore: ObjectStoreServiceApi,
      request: ProviderStorageBlobGetInput,
    ) =>
      objectStore
        .readBytes({
          namespace: objectNamespace(request),
          contentAddress: request.contentAddress,
        })
        .pipe(
          Effect.map((bytes) => (bytes ? Array.from(bytes) : undefined)),
          Effect.mapError(
            (error) =>
              new ProviderStorageV2Error({
                reason: error.message,
              }),
          ),
        )

    return TaskProviderStorageService.of({
      kvGet: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            const row = yield* db
              .select()
              .from(providerStorageKv)
              .where(kvWhere(request))
              .limit(1)
              .get()
            const value = row ? decodeJson(row.valueJson) : null
            return { value }
          }),
        ),
      kvSet: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            yield* db
              .insert(providerStorageKv)
              .values({
                providerId: request.providerId,
                pluginId: request.pluginId,
                serviceId: request.serviceId,
                personId: request.personId,
                profileId: profileId(request),
                spaceId: request.spaceId,
                taskId: request.taskId,
                scope: request.scope,
                namespace: namespace(request),
                authorityScope: request.authorityScope,
                key: request.key,
                valueJson: JSON.stringify(request.value ?? null),
                updatedAt: nowIso(),
              })
              .onConflictDoUpdate({
                target: [
                  providerStorageKv.providerId,
                  providerStorageKv.pluginId,
                  providerStorageKv.serviceId,
                  providerStorageKv.personId,
                  providerStorageKv.profileId,
                  providerStorageKv.spaceId,
                  providerStorageKv.taskId,
                  providerStorageKv.scope,
                  providerStorageKv.namespace,
                  providerStorageKv.authorityScope,
                  providerStorageKv.key,
                ],
                set: {
                  valueJson: JSON.stringify(request.value ?? null),
                  updatedAt: nowIso(),
                },
              })
              .run()
            return {}
          }),
        ),
      kvDelete: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            yield* db.delete(providerStorageKv).where(kvWhere(request)).run()
            return {}
          }),
        ),
      kvList: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            const baseWhere = kvWhere(request)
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
            return {
              entries: rows.map((row) => ({
                key: row.key,
                value: decodeJson(row.valueJson),
              })),
            }
          }),
        ),
      blobPut: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            const ref = yield* blobPut(objects, request)
            return {
              contentAddress: ref.contentAddress,
              bytes: ref.bytes,
              ...(ref.mediaType ? { mediaType: ref.mediaType } : {}),
            }
          }),
        ),
      blobGet: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            const content = yield* blobGet(objects, request)
            return { content }
          }),
        ),
      blobPutBytes: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            const ref = yield* blobPutBytes(objects, request)
            return {
              contentAddress: ref.contentAddress,
              bytes: ref.bytes,
              ...(ref.mediaType ? { mediaType: ref.mediaType } : {}),
            }
          }),
        ),
      blobGetBytes: (request) =>
        withAuthority(
          request,
          Effect.gen(function* () {
            const content = yield* blobGetBytes(objects, request)
            return { content }
          }),
        ),
    })
  }),
).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
