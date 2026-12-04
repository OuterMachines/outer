import { type FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import { TaskTenancyOwnerFailureSchema } from "@outer/gate/contracts/task-tenancy-owner"
import {
  type TaskStatus,
  TaskStatusSchema,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
  type EvidenceSearchCandidate,
  type EvidenceSearchRankedCandidate,
} from "@outer/services/evidence-search"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { and, asc, count, eq, inArray, sql } from "drizzle-orm"
import { Context, Data, Effect, Layer, Option, Result, Schema } from "effect"
import {
  conversationSearchText,
  modelCallSearchText,
  CONVERSATION_MODEL_CALL,
} from "#outer/conversation/conversation-kinds"
import { taskStateFields } from "#outer/search/task-state"
import {
  outerSearchDocuments,
  outerSearchPostings,
} from "#outer/database/search-index-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  type SearchableTaskArtifact,
  searchableTaskArtifact,
} from "#outer/evidence-search/artifact-text"
import {
  ContentObjects,
  contentObjectsLayer,
} from "#outer/content-objects/content-objects"
import {
  EvidenceSearchProviderInventory,
  EvidenceSearchProviderResolver,
} from "#outer/evidence-search/provider-resolver"
import { JournalReader } from "#outer/journal/read"
import { searchTermsOf } from "#outer/search/search-index"
import { TaskQueryService } from "#outer/task/queries/service"
import * as NodeCrypto from "@outer/utils/node-crypto"

const DEFAULT_LIMIT = 10
const SEARCHABLE_VISIBILITIES = new Set(["private", "task", "space"])
const MAX_EXCERPT_CHARACTERS = 2_000

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const IsoTimestampSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value))
      ? undefined
      : "Expected an ISO-8601 timestamp.",
  ),
)

export const TaskSearchRequestSchema = Schema.Struct({
  personId: NonEmptyStringSchema,
  viewer: OwnerPrincipalRefSchema,
  spaces: Schema.Array(
    Schema.Struct({
      spaceId: NonEmptyStringSchema,
      spaceSlug: NonEmptyStringSchema,
    }),
  ).check(Schema.isMinLength(1)),
  query: NonEmptyStringSchema.check(Schema.isMaxLength(2_000)),
  filters: Schema.optional(
    Schema.Struct({
      statuses: Schema.optional(
        Schema.Array(TaskStatusSchema).check(Schema.isMinLength(1)),
      ),
      activeAfter: Schema.optional(IsoTimestampSchema),
      activeBefore: Schema.optional(IsoTimestampSchema),
      rootId: Schema.optional(NonEmptyStringSchema),
      authorPersonId: Schema.optional(NonEmptyStringSchema),
    }),
  ),
  limit: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(100),
    ),
  ),
})
export type TaskSearchRequest = Schema.Schema.Type<
  typeof TaskSearchRequestSchema
>

type TaskSearchMatch = "task" | "conversation" | "evidence"

type TaskSearchResult = {
  readonly taskId: string
  readonly rootId: string
  readonly spaceSlug: string
  readonly status: TaskStatus
  readonly lastActivityAt: string
  readonly relevance: number
  readonly matchedBy: ReadonlyArray<TaskSearchMatch>
  readonly excerpts: ReadonlyArray<string>
}

type TaskSearchResponse = {
  readonly results: ReadonlyArray<TaskSearchResult>
  readonly degradedSpaceSlugs: ReadonlyArray<string>
}

export type SearchIndexStatus = {
  readonly personId: string
  readonly spaceId: string
  readonly providerId: string | null
  readonly readiness: "disabled" | "ready" | "unavailable"
  readonly documentCount: number
  readonly reason: string | null
}

export class TaskSearchError extends Data.TaggedError("TaskSearchError")<{
  readonly code: "request_invalid" | "store_failed"
  readonly reason: string
  readonly cause?: unknown
}> {}

type TaskSearchServiceApi = {
  readonly search: (
    request: TaskSearchRequest,
  ) => Effect.Effect<TaskSearchResponse, TaskSearchError>
  readonly status: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<SearchIndexStatus, TaskSearchError>
}

export class TaskSearchService extends Context.Service<
  TaskSearchService,
  TaskSearchServiceApi
>()("@outer/distro/TaskSearchService") {}

const decodeRequest = Schema.decodeUnknownEffect(TaskSearchRequestSchema, {
  onExcessProperty: "error",
})
const isTaskTenancyOwnerFailure = Schema.is(TaskTenancyOwnerFailureSchema)

type IndexHit = {
  readonly documentId: string
  readonly taskId: string
  readonly source: "journal" | "evidence" | "task"
  readonly kind: string
  readonly entryId: string | null
  readonly contentDigest: string | null
  readonly evidenceId: string | null
  readonly at: string
}

type Candidate = {
  readonly task: TaskView
  readonly spaceSlug: string
  readonly matchedBy: Set<TaskSearchMatch>
  readonly fields: Array<{ readonly name: string; readonly text: string }>
}

function excerpt(text: string) {
  const collapsed = text.replace(/\s+/gu, " ").trim()
  return collapsed.length <= MAX_EXCERPT_CHARACTERS
    ? collapsed
    : collapsed.slice(0, MAX_EXCERPT_CHARACTERS)
}

function containsAllTerms(text: string, terms: ReadonlyArray<string>) {
  const words = new Set(searchTermsOf(text))
  return terms.every((term) => words.has(term))
}

function fallbackRanking(input: {
  readonly terms: ReadonlyArray<string>
  readonly candidates: ReadonlyArray<EvidenceSearchCandidate>
}): ReadonlyArray<EvidenceSearchRankedCandidate> {
  const newest = Math.max(
    ...input.candidates.map((candidate) =>
      Date.parse(candidate.lastActivityAt),
    ),
  )
  return input.candidates.map((candidate) => {
    const words = new Set(
      searchTermsOf(candidate.fields.map((field) => field.text).join("\n")),
    )
    const matched =
      input.terms.length === 0
        ? 0
        : input.terms.filter((term) => words.has(term)).length /
          input.terms.length
    const ageDays =
      Math.max(0, newest - Date.parse(candidate.lastActivityAt)) / 86_400_000
    const recency = Number.isFinite(ageDays)
      ? 0.15 * Math.max(0, 1 - Math.min(365, ageDays) / 365)
      : 0
    return {
      candidateId: candidate.candidateId,
      score: Math.min(1, Number((0.85 * matched + recency).toFixed(6))),
      excerpts: [],
      highlights: [],
    }
  })
}

function indexHits(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceIds: ReadonlyArray<string>
  readonly rootId: string | undefined
  readonly terms: ReadonlyArray<string>
}) {
  const matching = input.database.db
    .select({ documentKey: outerSearchPostings.documentKey })
    .from(outerSearchPostings)
    .where(inArray(outerSearchPostings.term, [...input.terms]))
    .groupBy(outerSearchPostings.documentKey)
    .having(sql`count(*) = ${input.terms.length}`)
  return input.database.db
    .select({
      documentId: outerSearchDocuments.documentId,
      taskId: outerSearchDocuments.taskId,
      source: outerSearchDocuments.source,
      kind: outerSearchDocuments.kind,
      entryId: outerSearchDocuments.entryId,
      contentDigest: outerSearchDocuments.contentDigest,
      evidenceId: outerSearchDocuments.evidenceId,
      at: outerSearchDocuments.at,
    })
    .from(outerSearchDocuments)
    .innerJoin(taskRows, eq(taskRows.taskId, outerSearchDocuments.taskId))
    .where(
      and(
        inArray(outerSearchDocuments.documentKey, matching),
        inArray(taskRows.spaceId, [...input.spaceIds]),
        input.rootId === undefined
          ? undefined
          : eq(taskRows.rootId, input.rootId),
      ),
    )
    .orderBy(asc(outerSearchDocuments.at))
    .all()
}

export const taskSearchServiceLayer = Layer.effect(
  TaskSearchService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const tasks = yield* TaskQueryService
    const contentObjects = yield* ContentObjects
    const journal = yield* JournalReader
    const inventory = yield* EvidenceSearchProviderInventory
    const resolver = yield* EvidenceSearchProviderResolver

    const storeFailed = (reason: string) => (cause: unknown) =>
      new TaskSearchError({ code: "store_failed", reason, cause })

    const visibleTask = (taskId: string, viewer: OwnerPrincipalRef) =>
      tasks
        .getTaskForOwner({ taskId, ownerPrincipal: viewer })
        .pipe(
          Effect.catch((cause) =>
            isTaskTenancyOwnerFailure(cause) &&
            (cause.code === "owner_mismatch" ||
              cause.code === "binding_missing")
              ? Effect.succeed(Option.none<TaskView>())
              : Effect.fail(
                  storeFailed("Task visibility could not be established.")(
                    cause,
                  ),
                ),
          ),
        )

    const hitText = (hit: IndexHit, personId: string) =>
      Effect.gen(function* () {
        if (hit.source === "journal") {
          if (hit.entryId === null || hit.contentDigest === null)
            return Option.none<string>()
          const read = yield* journal
            .entry({
              reader: { kind: "person", personId },
              entryId: hit.entryId,
            })
            .pipe(
              Effect.catch((cause) =>
                cause._tag === "JournalReadRefused"
                  ? Effect.succeed(null)
                  : Effect.logWarning(
                      "A Journal search hit could not be read and is left out.",
                      cause,
                    ).pipe(Effect.as(null)),
              ),
            )
          const said: FleetFactJsonValue | undefined = read?.content.get(
            hit.contentDigest,
          )
          if (said === undefined) return Option.none<string>()
          return Option.some(
            hit.kind === CONVERSATION_MODEL_CALL
              ? modelCallSearchText(said)
              : conversationSearchText(said),
          )
        }
        if (hit.source === "task" || hit.evidenceId === null)
          return Option.none<string>()
        const searchable = yield* searchableTaskArtifact({
          database,
          taskId: hit.taskId,
          contentAddress: hit.evidenceId,
        }).pipe(
          Effect.provideService(ContentObjects, contentObjects),
          Effect.provide(NodeCrypto.layer),
          Effect.catch((cause) =>
            Effect.logWarning(
              "An Evidence search hit could not be read and is left out.",
              cause,
            ).pipe(Effect.as(Option.none<SearchableTaskArtifact>())),
          ),
        )
        return Option.isSome(searchable) &&
          searchable.value.evidence.taskId === hit.taskId &&
          SEARCHABLE_VISIBILITIES.has(searchable.value.evidence.visibility)
          ? Option.some(searchable.value.text)
          : Option.none<string>()
      })

    const rankSpace = (input: {
      readonly personId: string
      readonly spaceId: string
      readonly query: string
      readonly terms: ReadonlyArray<string>
      readonly candidates: ReadonlyArray<EvidenceSearchCandidate>
    }) =>
      Effect.gen(function* () {
        if (input.candidates.length === 0)
          return { degraded: false, ranked: [] }
        const provider = yield* inventory
          .forSpace({ personId: input.personId, spaceId: input.spaceId })
          .pipe(Effect.flatMap((source) => resolver.resolve(source)))
          .pipe(Effect.result)
        if (
          Result.isSuccess(provider) &&
          provider.success.status === "resolved"
        ) {
          const ranked = yield* provider.success.provider
            .rank({
              schemaVersion: EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
              query: input.query,
              candidates: input.candidates,
            })
            .pipe(Effect.result)
          if (Result.isSuccess(ranked))
            return { degraded: false, ranked: ranked.success.ranked }
        }
        return {
          degraded:
            Result.isFailure(provider) ||
            provider.success.status === "resolved",
          ranked: fallbackRanking(input),
        }
      })

    const search: TaskSearchServiceApi["search"] = (value) =>
      Effect.gen(function* () {
        const request = yield* decodeRequest(value).pipe(
          Effect.mapError(
            (cause) =>
              new TaskSearchError({
                code: "request_invalid",
                reason: "The Task search request does not match its schema.",
                cause,
              }),
          ),
        )
        const terms = searchTermsOf(request.query)
        if (terms.length === 0) return { results: [], degradedSpaceSlugs: [] }
        const spaceSlugs = new Map(
          request.spaces.map((space) => [space.spaceId, space.spaceSlug]),
        )
        const spaceIds = [...spaceSlugs.keys()]
        const filters = request.filters
        const scope = {
          database,
          spaceIds,
          rootId: filters?.rootId,
          terms,
        }
        const hits = yield* indexHits(scope).pipe(
          Effect.mapError(storeFailed("The search index is unreadable.")),
        )
        const hitsByTask = new Map<string, Array<IndexHit>>()
        for (const hit of hits)
          hitsByTask.set(hit.taskId, [
            ...(hitsByTask.get(hit.taskId) ?? []),
            hit,
          ])
        const taskIds = [...hitsByTask.keys()].sort(compareCanonicalText)
        const statuses =
          filters?.statuses === undefined
            ? null
            : new Set<string>(filters.statuses)
        const after = filters?.activeAfter
          ? Date.parse(filters.activeAfter)
          : null
        const before = filters?.activeBefore
          ? Date.parse(filters.activeBefore)
          : null
        const candidates: Array<Candidate> = []
        for (const taskId of taskIds) {
          const found = yield* visibleTask(taskId, request.viewer)
          if (Option.isNone(found)) continue
          const task = found.value
          const spaceSlug = spaceSlugs.get(task.spaceRef.spaceId)
          const activity = Date.parse(task.updatedAt)
          if (
            spaceSlug === undefined ||
            (filters?.authorPersonId !== undefined &&
              task.identity.personId !== filters.authorPersonId) ||
            (statuses !== null && !statuses.has(task.status)) ||
            (after !== null && activity < after) ||
            (before !== null && activity >= before)
          )
            continue
          const fields = taskStateFields(task)
          const matchedBy = new Set<TaskSearchMatch>()
          if (
            containsAllTerms(
              fields.map((field) => field.text).join("\n"),
              terms,
            )
          )
            matchedBy.add("task")
          for (const hit of hitsByTask.get(taskId) ?? []) {
            const text = yield* hitText(hit, request.personId).pipe(
              Effect.mapError(
                storeFailed("A matched entry could not be read."),
              ),
            )
            if (Option.isNone(text) || !containsAllTerms(text.value, terms))
              continue
            matchedBy.add(
              hit.source === "journal" ? "conversation" : "evidence",
            )
            fields.push({
              name: hit.source === "journal" ? hit.kind : "evidence",
              text: excerpt(text.value),
            })
          }
          if (matchedBy.size === 0) continue
          candidates.push({ task, spaceSlug, matchedBy, fields })
        }
        const degradedSpaceSlugs: Array<string> = []
        const scores = new Map<string, EvidenceSearchRankedCandidate>()
        for (const spaceId of spaceIds) {
          const inSpace = candidates.filter(
            (candidate) => candidate.task.spaceRef.spaceId === spaceId,
          )
          const ranked = yield* rankSpace({
            personId: request.personId,
            spaceId,
            query: request.query,
            terms,
            candidates: inSpace.map((candidate) => ({
              candidateId: candidate.task.taskId,
              sourceKind: [...candidate.matchedBy].sort().join(","),
              lastActivityAt: candidate.task.updatedAt,
              fields: candidate.fields.length
                ? candidate.fields
                : [{ name: "goal", text: candidate.task.taskId }],
            })),
          })
          if (ranked.degraded)
            degradedSpaceSlugs.push(spaceSlugs.get(spaceId) ?? spaceId)
          for (const entry of ranked.ranked)
            scores.set(entry.candidateId, entry)
        }
        const results = candidates
          .map(
            (candidate): TaskSearchResult => ({
              taskId: candidate.task.taskId,
              rootId: candidate.task.rootRef.taskId,
              spaceSlug: candidate.spaceSlug,
              status: candidate.task.status,
              lastActivityAt: candidate.task.updatedAt,
              relevance: scores.get(candidate.task.taskId)?.score ?? 0,
              matchedBy: [...candidate.matchedBy].sort(compareCanonicalText),
              excerpts: scores.get(candidate.task.taskId)?.excerpts ?? [],
            }),
          )
          .sort(
            (left, right) =>
              right.relevance - left.relevance ||
              compareCanonicalText(right.lastActivityAt, left.lastActivityAt) ||
              compareCanonicalText(left.taskId, right.taskId),
          )
          .slice(0, request.limit ?? DEFAULT_LIMIT)
        return { results, degradedSpaceSlugs }
      })

    const status: TaskSearchServiceApi["status"] = (input) =>
      Effect.gen(function* () {
        const documents = yield* database.db
          .select({ documents: count() })
          .from(outerSearchDocuments)
          .innerJoin(taskRows, eq(taskRows.taskId, outerSearchDocuments.taskId))
          .where(eq(taskRows.spaceId, input.spaceId))
          .get()
          .pipe(Effect.mapError(storeFailed("The search index is unreadable.")))
        const provider = yield* inventory
          .forSpace(input)
          .pipe(Effect.flatMap((source) => resolver.resolve(source)))
          .pipe(Effect.result)
        return {
          personId: input.personId,
          spaceId: input.spaceId,
          providerId:
            Result.isSuccess(provider) && provider.success.status === "resolved"
              ? provider.success.provider.providerId
              : Result.isFailure(provider)
                ? provider.failure.providerId
                : null,
          readiness: Result.isFailure(provider)
            ? ("unavailable" as const)
            : provider.success.status === "disabled"
              ? ("disabled" as const)
              : ("ready" as const),
          documentCount: documents?.documents ?? 0,
          reason: Result.isFailure(provider) ? provider.failure.reason : null,
        }
      })

    return TaskSearchService.of({ search, status })
  }),
).pipe(
  Layer.provide(contentObjectsLayer),
  Layer.provide(BunFileSystem.layer),
  Layer.provide(BunPath.layer),
)
