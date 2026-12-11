import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type ModelAccessProviderIdentity,
  ModelAccessProviderIdentitySchema,
  ModelGraphError,
  type ModelGraphSnapshot,
  type ModelIdentity,
  ModelIdentitySchema,
  ModelRegistry,
  makeModelRegistryFromGraph,
  type NormalizedModelGraph,
  type NormalizedModelRoute,
  NormalizedModelRouteSchema,
  normalizeDecodedModelGraphSnapshot,
  normalizeModelGraphSnapshot,
} from "@outer/services/model-graph"
import { eq, inArray } from "drizzle-orm"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect"
import {
  afterSqliteTransactionCommit,
  withSqliteReadSnapshot,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  outerModelGraphRevisions,
  outerModelGraphModels,
  outerModelGraphAccessProviders,
  outerModelGraphRoutes,
} from "#outer/database/model-graph-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"

export class ModelGraphRepositoryDecodeError extends Data.TaggedError(
  "ModelGraphRepositoryDecodeError",
)<{
  readonly operation: string
  readonly message: string
  readonly data?: { readonly reason: ModelGraphError["reason"] }
}> {}

export type ModelGraphRepositoryFailure = ModelGraphRepositoryDecodeError

const ModelGraphRevisionRecordSchema = Schema.Struct({
  revisionId: Schema.String,
  providerId: Schema.String,
  graphId: Schema.String,
  sourcePluginId: Schema.optional(Schema.String),
  sourceArtifactFingerprint: Schema.optional(Schema.String),
  sourceConfigurationFingerprint: Schema.optional(Schema.String),
  modelCount: Schema.Number,
  accessProviderCount: Schema.Number,
  routeCount: Schema.Number,
  refreshedAt: Schema.String,
})

export type ModelGraphRevisionRecord = Schema.Schema.Type<
  typeof ModelGraphRevisionRecordSchema
>

export type ModelGraphSnapshotSource = {
  readonly pluginId?: string
  readonly artifactFingerprint?: string
  readonly configurationFingerprint?: string
}

export type OuterModelGraphRepositoryApi = {
  readonly upsertActiveSnapshot: (input: {
    readonly snapshot: ModelGraphSnapshot
    readonly source?: ModelGraphSnapshotSource
  }) => Effect.Effect<ModelGraphRevisionRecord, ModelGraphRepositoryFailure>
  readonly listActiveSnapshots: () => Effect.Effect<
    ReadonlyArray<ModelGraphSnapshot>,
    ModelGraphRepositoryFailure
  >
  readonly listActiveRevisions: () => Effect.Effect<
    ReadonlyArray<ModelGraphRevisionRecord>,
    ModelGraphRepositoryFailure
  >
  readonly getActiveGraph: () => Effect.Effect<
    NormalizedModelGraph,
    ModelGraphRepositoryFailure
  >
}

export class OuterModelGraphRepository extends EffectContext.Service<
  OuterModelGraphRepository,
  OuterModelGraphRepositoryApi
>()("@outer/distro/OuterModelGraphRepository") {}

const MetadataJsonSchema = Schema.fromJsonString(
  Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
)
const ModelIdentityJsonSchema = Schema.fromJsonString(ModelIdentitySchema)
const ModelAccessProviderIdentityJsonSchema = Schema.fromJsonString(
  ModelAccessProviderIdentitySchema,
)
const NormalizedModelRouteJsonSchema = Schema.fromJsonString(
  NormalizedModelRouteSchema,
)

const decodeMetadataJson = Schema.decodeUnknownSync(MetadataJsonSchema)
const decodeModelIdentityJson = Schema.decodeUnknownSync(
  ModelIdentityJsonSchema,
)
const decodeModelAccessProviderIdentityJson = Schema.decodeUnknownSync(
  ModelAccessProviderIdentityJsonSchema,
)
const decodeNormalizedModelRouteJson = Schema.decodeUnknownSync(
  NormalizedModelRouteJsonSchema,
)

const sourceConfigurationFingerprintMetadataKey =
  "outer.sourceConfigurationFingerprint"

export const MODEL_GRAPH_SOURCE_PLUGIN_ID = "outer.sourcePluginId"

function nowIso() {
  return new Date().toISOString()
}

function revisionIdFor(snapshot: ModelGraphSnapshot) {
  return `${snapshot.providerId}:${snapshot.graphId}:${crypto.randomUUID()}`
}

function modelGraphDecodeError(input: {
  readonly operation: string
  readonly message: string
  readonly data?: { readonly reason: ModelGraphError["reason"] }
}) {
  return new ModelGraphRepositoryDecodeError(input)
}

function repositoryFailureAsModelGraphError(
  error: ModelGraphRepositoryFailure,
) {
  return new ModelGraphError({
    reason: "malformed_snapshot",
    message: error.message,
    cause: error,
  })
}

function parseJsonField<A>(
  operation: string,
  raw: string,
  decode: (value: unknown) => A,
): Effect.Effect<A, ModelGraphRepositoryDecodeError> {
  return Effect.try({
    try: () => decode(raw),
    catch: (error) =>
      modelGraphDecodeError({
        operation,
        message: error instanceof Error ? error.message : String(error),
      }),
  })
}

const PARSED_ROWS_PER_SLICE = 100
const INSERTED_ROWS_PER_SLICE = 100

function insertedInSlices<Row, Inserted, E, R>(
  rows: ReadonlyArray<Row>,
  insert: (slice: ReadonlyArray<Row>) => Effect.Effect<Inserted, E, R>,
): Effect.Effect<void, E, R> {
  return Effect.gen(function* () {
    for (let start = 0; start < rows.length; start += INSERTED_ROWS_PER_SLICE) {
      if (start > 0) yield* Effect.yieldNow
      yield* insert(rows.slice(start, start + INSERTED_ROWS_PER_SLICE))
    }
  })
}

function parsedRows<Row, A, E>(
  rows: ReadonlyArray<Row>,
  parse: (row: Row) => Effect.Effect<A, E>,
): Effect.Effect<ReadonlyArray<A>, E> {
  return Effect.gen(function* () {
    const parsed: A[] = []
    for (let start = 0; start < rows.length; start += PARSED_ROWS_PER_SLICE) {
      if (start > 0) yield* Effect.yieldNow
      for (const row of rows.slice(start, start + PARSED_ROWS_PER_SLICE))
        parsed.push(yield* parse(row))
    }
    return parsed
  })
}

function activeGraphSnapshot(input: {
  readonly revision: typeof outerModelGraphRevisions.$inferSelect
  readonly models: ReadonlyArray<ModelIdentity>
  readonly accessProviders: ReadonlyArray<ModelAccessProviderIdentity>
  readonly routes: ReadonlyArray<NormalizedModelRoute>
}): Effect.Effect<ModelGraphSnapshot, ModelGraphRepositoryDecodeError> {
  return Effect.gen(function* () {
    const metadata = input.revision.metadataJson
      ? yield* parseJsonField(
          "listActiveSnapshots",
          input.revision.metadataJson,
          decodeMetadataJson,
        )
      : null
    return {
      schemaVersion: 1,
      providerId: input.revision.providerId,
      graphId: input.revision.graphId,
      generatedAt: input.revision.refreshedAt,
      models: input.models,
      accessProviders: input.accessProviders.map((provider) => ({
        ...provider,
        metadata: {
          ...provider.metadata,
          [MODEL_GRAPH_SOURCE_PLUGIN_ID]: input.revision.sourcePluginId,
        },
      })),
      routes: input.routes,
      metadata,
    }
  })
}

function modelGraphRevisionRecord(
  revision: typeof outerModelGraphRevisions.$inferSelect,
): Effect.Effect<ModelGraphRevisionRecord, ModelGraphRepositoryDecodeError> {
  return Effect.gen(function* () {
    const metadata = revision.metadataJson
      ? yield* parseJsonField(
          "listActiveRevisions",
          revision.metadataJson,
          decodeMetadataJson,
        )
      : null
    const rawFingerprint = metadata?.[sourceConfigurationFingerprintMetadataKey]
    const sourceConfigurationFingerprint =
      typeof rawFingerprint === "string" ? rawFingerprint : undefined
    const record: ModelGraphRevisionRecord = {
      revisionId: revision.revisionId,
      providerId: revision.providerId,
      graphId: revision.graphId,
      modelCount: revision.modelCount,
      accessProviderCount: revision.accessProviderCount,
      routeCount: revision.routeCount,
      refreshedAt: revision.refreshedAt,
    }
    return yield* Schema.decodeUnknownEffect(ModelGraphRevisionRecordSchema)({
      ...record,
      sourcePluginId: revision.sourcePluginId ?? undefined,
      sourceArtifactFingerprint:
        revision.sourceArtifactFingerprint ?? undefined,
      sourceConfigurationFingerprint,
    }).pipe(
      Effect.mapError((error) =>
        modelGraphDecodeError({
          operation: "listActiveRevisions",
          message: error.message,
        }),
      ),
    )
  })
}

const keptGraphRevisions =
  tableReadFamily<ReadonlyArray<typeof outerModelGraphRevisions.$inferSelect>>(
    1,
  )

export const outerModelGraphRepositoryLayer = Layer.effect(
  OuterModelGraphRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    const activeGraphCache = yield* Ref.make(
      Option.none<{
        readonly revisionKey: string
        readonly graph: NormalizedModelGraph
      }>(),
    )

    const loadActiveSnapshots = (
      knownRevisions?: ReadonlyArray<
        typeof outerModelGraphRevisions.$inferSelect
      >,
    ) =>
      Effect.gen(function* () {
        const revisions = knownRevisions
          ? [...knownRevisions]
          : yield* db.select().from(outerModelGraphRevisions).all()
        const snapshots: ModelGraphSnapshot[] = []
        for (const revision of revisions) {
          const [modelRows, accessProviderRows, routeRows] = yield* Effect.all([
            db
              .select()
              .from(outerModelGraphModels)
              .where(eq(outerModelGraphModels.revisionId, revision.revisionId))
              .all(),
            db
              .select()
              .from(outerModelGraphAccessProviders)
              .where(
                eq(
                  outerModelGraphAccessProviders.revisionId,
                  revision.revisionId,
                ),
              )
              .all(),
            db
              .select()
              .from(outerModelGraphRoutes)
              .where(eq(outerModelGraphRoutes.revisionId, revision.revisionId))
              .all(),
          ])
          snapshots.push(
            yield* activeGraphSnapshot({
              revision,
              models: yield* parsedRows(modelRows, (row) =>
                parseJsonField(
                  "listActiveSnapshots",
                  row.modelJson,
                  decodeModelIdentityJson,
                ),
              ),
              accessProviders: yield* parsedRows(accessProviderRows, (row) =>
                parseJsonField(
                  "listActiveSnapshots",
                  row.accessProviderJson,
                  decodeModelAccessProviderIdentityJson,
                ),
              ),
              routes: yield* parsedRows(routeRows, (row) =>
                parseJsonField(
                  "listActiveSnapshots",
                  row.routeJson,
                  decodeNormalizedModelRouteJson,
                ),
              ),
            }),
          )
        }
        return snapshots
      }).pipe(
        Effect.mapError((error) =>
          error instanceof ModelGraphRepositoryDecodeError
            ? error
            : modelGraphDecodeError({
                operation: "listActiveSnapshots",
                message: error instanceof Error ? error.message : String(error),
              }),
        ),
      )

    const listActiveSnapshots = () => loadActiveSnapshots()

    const listActiveRevisions = () =>
      db
        .select()
        .from(outerModelGraphRevisions)
        .orderBy(outerModelGraphRevisions.providerId)
        .all()
        .pipe(
          Effect.flatMap((revisions) =>
            Effect.forEach(revisions, modelGraphRevisionRecord),
          ),
          Effect.mapError((error) =>
            error instanceof ModelGraphRepositoryDecodeError
              ? error
              : modelGraphDecodeError({
                  operation: "listActiveRevisions",
                  message:
                    error instanceof Error ? error.message : String(error),
                }),
          ),
        )

    const getActiveGraph = () =>
      Effect.gen(function* () {
        const revisions = yield* keptGraphRevisions(sqlite).read(
          "",
          "",
          db
            .select()
            .from(outerModelGraphRevisions)
            .orderBy(outerModelGraphRevisions.providerId)
            .all(),
        )
        const revisionKey = revisions
          .map((revision) => revision.revisionId)
          .join("\n")
        const cached = yield* Ref.get(activeGraphCache)
        if (Option.isSome(cached) && cached.value.revisionKey === revisionKey) {
          return cached.value.graph
        }
        const { snapshotRevisionKey, snapshots } =
          yield* withSqliteReadSnapshot(
            Effect.gen(function* () {
              const currentRevisions = yield* db
                .select()
                .from(outerModelGraphRevisions)
                .orderBy(outerModelGraphRevisions.providerId)
                .all()
              return {
                snapshotRevisionKey: currentRevisions
                  .map((revision) => revision.revisionId)
                  .join("\n"),
                snapshots: yield* loadActiveSnapshots(currentRevisions),
              }
            }),
            sqlite,
          )
        const graph = yield* normalizeDecodedModelGraphSnapshot({
          schemaVersion: 1,
          providerId: "active-model-graphs",
          graphId: "active-model-graphs",
          models: snapshots.flatMap((snapshot) => snapshot.models),
          accessProviders: snapshots.flatMap(
            (snapshot) => snapshot.accessProviders,
          ),
          routes: snapshots.flatMap((snapshot) => snapshot.routes),
          metadata: null,
        }).pipe(
          Effect.mapError((error) =>
            modelGraphDecodeError({
              operation: "getActiveGraph",
              message: error.message,
              data: { reason: error.reason },
            }),
          ),
        )
        yield* Ref.set(
          activeGraphCache,
          Option.some({ revisionKey: snapshotRevisionKey, graph }),
        )
        return graph
      }).pipe(
        Effect.mapError((error) =>
          error instanceof ModelGraphRepositoryDecodeError
            ? error
            : modelGraphDecodeError({
                operation: "getActiveGraph",
                message: error instanceof Error ? error.message : String(error),
              }),
        ),
      )

    return OuterModelGraphRepository.of({
      upsertActiveSnapshot: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const graph = yield* normalizeModelGraphSnapshot(
              input.snapshot,
            ).pipe(
              Effect.mapError((error) =>
                modelGraphDecodeError({
                  operation: "upsertActiveSnapshot",
                  message: error.message,
                  data: { reason: error.reason },
                }),
              ),
            )
            const revisionId = revisionIdFor(input.snapshot)
            const refreshedAt = nowIso()
            const sanitizedMetadata =
              input.snapshot.metadata === undefined ||
              input.snapshot.metadata === null
                ? undefined
                : Object.fromEntries(
                    Object.entries(input.snapshot.metadata).filter(
                      ([key]) =>
                        key !== sourceConfigurationFingerprintMetadataKey,
                    ),
                  )
            const metadataJson = input.source?.configurationFingerprint
              ? JSON.stringify({
                  ...sanitizedMetadata,
                  [sourceConfigurationFingerprintMetadataKey]:
                    input.source.configurationFingerprint,
                })
              : sanitizedMetadata === undefined
                ? null
                : JSON.stringify(sanitizedMetadata)
            const existingRevisions = yield* db
              .select({
                revisionId: outerModelGraphRevisions.revisionId,
                sourcePluginId: outerModelGraphRevisions.sourcePluginId,
              })
              .from(outerModelGraphRevisions)
              .where(
                eq(
                  outerModelGraphRevisions.providerId,
                  input.snapshot.providerId,
                ),
              )
              .all()
            const incomingPluginId = input.source?.pluginId ?? null
            if (
              incomingPluginId !== null &&
              existingRevisions.some(
                (existing) =>
                  existing.sourcePluginId !== null &&
                  existing.sourcePluginId !== incomingPluginId,
              )
            ) {
              return yield* Effect.fail(
                modelGraphDecodeError({
                  operation: "upsertActiveSnapshot",
                  message: `Model graph provider "${input.snapshot.providerId}" is owned by another plugin.`,
                }),
              )
            }
            const replacedRevisionIds = existingRevisions.map(
              (revision) => revision.revisionId,
            )
            if (replacedRevisionIds.length > 0) {
              yield* db
                .delete(outerModelGraphRoutes)
                .where(
                  inArray(
                    outerModelGraphRoutes.revisionId,
                    replacedRevisionIds,
                  ),
                )
                .run()
              yield* db
                .delete(outerModelGraphAccessProviders)
                .where(
                  inArray(
                    outerModelGraphAccessProviders.revisionId,
                    replacedRevisionIds,
                  ),
                )
                .run()
              yield* db
                .delete(outerModelGraphModels)
                .where(
                  inArray(
                    outerModelGraphModels.revisionId,
                    replacedRevisionIds,
                  ),
                )
                .run()
              yield* db
                .delete(outerModelGraphRevisions)
                .where(
                  inArray(
                    outerModelGraphRevisions.revisionId,
                    replacedRevisionIds,
                  ),
                )
                .run()
            }
            yield* db
              .insert(outerModelGraphRevisions)
              .values({
                revisionId,
                providerId: input.snapshot.providerId,
                graphId: input.snapshot.graphId,
                sourcePluginId: input.source?.pluginId ?? null,
                sourceArtifactFingerprint:
                  input.source?.artifactFingerprint ?? null,
                modelCount: graph.models.length,
                accessProviderCount: graph.accessProviders.length,
                routeCount: graph.routes.length,
                metadataJson,
                refreshedAt,
              })
              .run()
            yield* insertedInSlices(graph.models, (models) =>
              db
                .insert(outerModelGraphModels)
                .values(
                  models.map((model) => ({
                    revisionId,
                    modelId: model.modelId,
                    modelJson: JSON.stringify(model),
                  })),
                )
                .run(),
            )
            yield* insertedInSlices(graph.accessProviders, (providers) =>
              db
                .insert(outerModelGraphAccessProviders)
                .values(
                  providers.map((provider) => ({
                    revisionId,
                    accessProviderId: provider.accessProviderId,
                    accessProviderJson: JSON.stringify(provider),
                  })),
                )
                .run(),
            )
            yield* insertedInSlices(graph.routes, (routes) =>
              db
                .insert(outerModelGraphRoutes)
                .values(
                  routes.map((route) => ({
                    revisionId,
                    accessProviderId: route.accessProviderId,
                    routeId: route.routeId,
                    routeJson: JSON.stringify(route),
                  })),
                )
                .run(),
            )
            yield* afterSqliteTransactionCommit(
              Ref.set(activeGraphCache, Option.none()),
              sqlite,
              "model-graph-active-cache-invalidate",
            )
            return yield* Schema.decodeUnknownEffect(
              ModelGraphRevisionRecordSchema,
            )({
              revisionId,
              providerId: input.snapshot.providerId,
              graphId: input.snapshot.graphId,
              sourcePluginId: input.source?.pluginId,
              sourceArtifactFingerprint: input.source?.artifactFingerprint,
              sourceConfigurationFingerprint:
                input.source?.configurationFingerprint,
              modelCount: graph.models.length,
              accessProviderCount: graph.accessProviders.length,
              routeCount: graph.routes.length,
              refreshedAt,
            }).pipe(
              Effect.mapError((error) =>
                modelGraphDecodeError({
                  operation: "upsertActiveSnapshot",
                  message: error.message,
                }),
              ),
            )
          }),
          sqlite,
        ).pipe(
          Effect.mapError((error) =>
            error instanceof ModelGraphRepositoryDecodeError
              ? error
              : modelGraphDecodeError({
                  operation: "upsertActiveSnapshot",
                  message:
                    error instanceof Error ? error.message : String(error),
                }),
          ),
        ),
      listActiveSnapshots,
      listActiveRevisions,
      getActiveGraph,
    })
  }),
)

export const outerModelRegistryLayer = Layer.effect(
  ModelRegistry,
  Effect.gen(function* () {
    const repository = yield* OuterModelGraphRepository
    const graph = repository
      .getActiveGraph()
      .pipe(Effect.mapError(repositoryFailureAsModelGraphError))
    let registryCache: {
      readonly graph: NormalizedModelGraph
      readonly registry: ReturnType<typeof makeModelRegistryFromGraph>
    } | null = null
    const registry = graph.pipe(
      Effect.map((activeGraph) => {
        if (registryCache?.graph === activeGraph) return registryCache.registry
        const activeRegistry = makeModelRegistryFromGraph(activeGraph)
        registryCache = { graph: activeGraph, registry: activeRegistry }
        return activeRegistry
      }),
    )
    return ModelRegistry.of({
      graph,
      routes: graph.pipe(Effect.map((activeGraph) => activeGraph.routes)),
      findRoute: (ref) =>
        registry.pipe(
          Effect.flatMap((activeRegistry) => activeRegistry.findRoute(ref)),
        ),
    })
  }),
)
