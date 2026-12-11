import {
  Cause,
  Clock,
  Data,
  Duration,
  Effect,
  Option,
  Result,
  Schema,
  Semaphore,
} from "effect"
import type { PluginUserRuntimeContext } from "#outer-authoring/types"
import {
  ModelCatalogRefreshError,
  MODELS_DEV_CATALOG_URL,
  modelsDevModelCatalog,
  modelsDevProvider,
  ModelsDevProviderSchema,
} from "#outer-authoring/model-catalog"

import type {
  ProcessorModelDiscoveryResult,
  ProcessorNativeModel,
} from "@outer/services/processor"
import type {
  ProviderStorageContext,
  ProviderStorageKvApi,
} from "@outer/services/provider-storage"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export type ModelDiscoveryContext = Omit<
  PluginUserRuntimeContext,
  "storage"
> & { readonly storage: ProviderStorageContext }

const FRESH_MS = 60 * 60 * 1000
export const MODEL_DISCOVERY_RETRY_MS = 30 * 1000
const REFRESH_DEADLINE = Duration.seconds(10)
const gates = new Map<
  string,
  { readonly semaphore: Semaphore.Semaphore; users: number }
>()
const failedForAsksThrough = new Map<string, number>()
const MAX_FAILED_ASK_ENTRIES = 1024
const asks = { count: 0 }

function recordFailedAsk(gateKey: string, count: number) {
  failedForAsksThrough.delete(gateKey)
  failedForAsksThrough.set(gateKey, count)
  while (failedForAsksThrough.size > MAX_FAILED_ASK_ENTRIES) {
    const oldest = failedForAsksThrough.keys().next()
    if (oldest.done) break
    failedForAsksThrough.delete(oldest.value)
  }
}

export class ModelRouteNotConnected extends Data.TaggedError(
  "ModelRouteNotConnected",
)<{ readonly message: string; readonly status: number }> {}

const notConnected = (status: number) =>
  new ModelRouteNotConnected({
    message: `Model discovery was refused with HTTP ${status}, so this route is not connected.`,
    status,
  })

export function modelDiscoveryCacheKey(value: unknown) {
  return Effect.gen(function* () {
    const json = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Json),
    )(JSON.stringify(value))
    const crypto = yield* Crypto.Crypto
    return Hex.encode(
      yield* crypto.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(json)),
      ),
    )
  })
}

export function cachedModelDiscovery<A, E, R>(input: {
  readonly cacheScope: string
  readonly storage: Pick<ProviderStorageKvApi, "get" | "set"> | undefined
  readonly key: string
  readonly schema: Schema.Codec<A, unknown>
  readonly fallback?: A
  readonly refresh: Effect.Effect<A, E, R>
  readonly deadline?: Duration.Input
}) {
  return Effect.gen(function* () {
    const storage = input.storage
    if (!storage)
      return yield* new ModelCatalogRefreshError({
        message: "Model discovery requires declared provider storage.",
      })
    const key = `models-${yield* modelDiscoveryCacheKey(input.key)}`
    const gateKey = `${input.cacheScope}:${key}`
    const acquireGate = Effect.sync(() => {
      const existing = gates.get(gateKey)
      if (existing) {
        existing.users += 1
        return existing
      }
      const created = { semaphore: Semaphore.makeUnsafe(1), users: 1 }
      gates.set(gateKey, created)
      return created
    })
    const releaseGate = (entry: {
      readonly semaphore: Semaphore.Semaphore
      users: number
    }) =>
      Effect.sync(() => {
        entry.users -= 1
        if (entry.users <= 0 && gates.get(gateKey) === entry) {
          gates.delete(gateKey)
        }
      })
    const recordSchema = Schema.Struct({
      fetchedAt: Schema.Number,
      attemptedAt: Schema.Number,
      value: Schema.optional(input.schema),
      refusedStatus: Schema.optional(Schema.Number),
    })
    type CachedRecord = typeof recordSchema.Type
    const read = Effect.tryPromise(() => storage.get(key)).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(recordSchema)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed<CachedRecord>({ fetchedAt: 0, attemptedAt: 0 }),
      ),
    )
    const recent = (at: number, now: number, age: number) =>
      at > 0 && now >= at && now - at < age
    const asked = yield* Effect.sync(() => {
      asks.count += 1
      return asks.count
    })
    const update = Effect.gen(function* () {
      const previous = yield* read
      const now = yield* Clock.currentTimeMillis
      const failed = new ModelCatalogRefreshError({
        message: "Model discovery failed and is tried again shortly.",
      })
      if (
        previous.refusedStatus !== undefined &&
        recent(previous.attemptedAt, now, FRESH_MS)
      )
        return yield* notConnected(previous.refusedStatus)
      const answer = previous.value ?? input.fallback
      if (
        answer !== undefined &&
        (recent(previous.fetchedAt, now, FRESH_MS) ||
          recent(previous.attemptedAt, now, MODEL_DISCOVERY_RETRY_MS))
      )
        return answer
      if ((failedForAsksThrough.get(gateKey) ?? 0) >= asked)
        return yield* failed
      const next = yield* input.refresh.pipe(
        Effect.timeout(input.deadline ?? REFRESH_DEADLINE),
        Effect.flatMap(Schema.decodeUnknownEffect(input.schema)),
        Effect.map(
          (value): CachedRecord => ({
            fetchedAt: now,
            attemptedAt: now,
            value,
          }),
        ),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
          const refused = Cause.findErrorOption(cause).pipe(
            Option.flatMap((error) =>
              error instanceof ModelRouteNotConnected
                ? Option.some(error.status)
                : Option.none(),
            ),
          )
          return Option.isSome(refused)
            ? Effect.succeed<CachedRecord>({
                fetchedAt: 0,
                attemptedAt: now,
                refusedStatus: refused.value,
              })
            : Effect.logWarning(
                `Model catalog refresh failed for ${input.cacheScope}: ${Cause.pretty(cause)}`,
              ).pipe(
                Effect.as<CachedRecord>({
                  fetchedAt: previous.fetchedAt,
                  attemptedAt: now,
                  value: previous.value,
                }),
              )
        }),
      )
      const encoded = yield* Schema.encodeEffect(recordSchema)(next)
      yield* Effect.tryPromise(() => storage.set({ key, value: encoded }))
      if (next.refusedStatus !== undefined)
        return yield* notConnected(next.refusedStatus)
      const settled = next.value ?? input.fallback
      yield* Effect.sync(() =>
        settled === undefined
          ? recordFailedAsk(gateKey, asks.count)
          : failedForAsksThrough.delete(gateKey),
      )
      return settled ?? (yield* failed)
    })
    return yield* Effect.acquireUseRelease(
      acquireGate,
      (entry) => entry.semaphore.withPermits(1)(update),
      releaseGate,
    )
  })
}

export function discoveryJson(
  context: ModelDiscoveryContext,
  url: string,
  headers: Record<string, string> = {},
) {
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        context.hostHttp.fetch({
          url,
          method: "GET",
          headers,
          timeoutMs: 8000,
          maximumResponseBytes: 16 * 1024 * 1024,
        }),
      catch: (cause) =>
        new ModelCatalogRefreshError({
          message: "Model discovery request failed.",
          cause,
        }),
    })
    if (response.status === 401 || response.status === 403)
      return yield* notConnected(response.status)
    if (response.status !== 200)
      return yield* new ModelCatalogRefreshError({
        message: `Model discovery returned HTTP ${response.status}.`,
      })
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Unknown),
    )(Buffer.from(response.bodyBase64, "base64").toString("utf8"))
  })
}

export function refreshedModelsDevCatalog(
  context: ModelDiscoveryContext,
  bundled: unknown,
) {
  return Effect.gen(function* () {
    const provider = yield* Schema.decodeUnknownEffect(
      Schema.Record(Schema.String, Schema.Json),
    )(bundled)
    const fallback = modelsDevModelCatalog(provider)
    return yield* cachedModelDiscovery({
      cacheScope: `${context.pluginId}:${context.personId}`,
      storage: context.storage?.kv,
      key: `models.dev:${yield* modelDiscoveryCacheKey(provider)}`,
      schema: Schema.Record(Schema.String, Schema.Json).check(
        Schema.makeFilter((snapshot) =>
          Schema.is(ModelsDevProviderSchema)(snapshot) &&
          snapshot.id === fallback.catalogId
            ? undefined
            : "Invalid cached provider metadata",
        ),
      ),
      fallback: provider,
      refresh: discoveryJson(context, MODELS_DEV_CATALOG_URL).pipe(
        Effect.flatMap((document) =>
          modelsDevProvider(document, fallback.catalogId),
        ),
      ),
    }).pipe(Effect.map(modelsDevModelCatalog))
  })
}

export function discoveryCredentialHeader(
  context: ModelDiscoveryContext,
  providerId: string,
) {
  const ref = context.credentialRefs.getRef(providerId)
  return ref ? `{{OUTER_CREDENTIAL_SLOT:${ref.credentialRefId}}}` : undefined
}

export type ModelDiscoveryRoute<R> = {
  readonly routeId: string
  readonly credentialProviderId: string
  readonly offered: ReadonlyArray<ProcessorNativeModel>
  readonly discover: Effect.Effect<
    ReadonlyArray<ProcessorNativeModel>,
    unknown,
    R
  >
}

export function discoverModelRoutes<R>(input: {
  readonly bundled: ReadonlyArray<ProcessorNativeModel>
  readonly routes: ReadonlyArray<ModelDiscoveryRoute<R>>
  readonly concurrency: number
}) {
  return Effect.gen(function* () {
    const results = yield* Effect.forEach(
      input.routes,
      (route) =>
        route.discover.pipe(
          Effect.result,
          Effect.map((result) => ({ route, result })),
        ),
      { concurrency: input.concurrency },
    )
    const answered = results.flatMap(({ result }) =>
      Result.isSuccess(result) ? [...result.success] : [],
    )
    const unavailableRoutes = results.flatMap(({ route, result }) =>
      Result.isFailure(result)
        ? [
            {
              routeId: route.routeId,
              credentialProviderId: route.credentialProviderId,
              reason:
                result.failure instanceof ModelRouteNotConnected
                  ? ("not_connected" as const)
                  : ("discovery_unavailable" as const),
              models: route.offered,
            },
          ]
        : [],
    )
    if (
      unavailableRoutes.length === results.length &&
      unavailableRoutes.some(
        (route) => route.reason === "discovery_unavailable",
      )
    )
      return yield* new ModelCatalogRefreshError({
        message:
          "Model discovery failed on every route and is tried again shortly.",
      })
    return {
      models: [...input.bundled, ...answered],
      unavailableRoutes,
    } satisfies ProcessorModelDiscoveryResult
  })
}
