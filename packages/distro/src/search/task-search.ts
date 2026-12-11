import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  type TaskStatus,
  TaskStatusSchema,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
  type EvidenceSearchCandidate,
  type EvidenceSearchRankedCandidate,
} from "@outer/services/evidence-search"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import {
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect"
import {
  EvidenceSearchProviderInventory,
  EvidenceSearchProviderResolver,
} from "#outer/evidence-search/provider-resolver"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { historyArtifactOf } from "#outer/history/history-artifacts"
import { historyMatch } from "#outer/history/history-callables"
import { HistoryQuery } from "#outer/history/history-query"
import type { HistoryProgress } from "#outer/history/history-service"
import { readTaskArtifactListings } from "#outer/task/artifacts/task-artifacts"
import { TaskQueryService } from "#outer/task/queries/service"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm"
import { privateRootHiddenFromPerson } from "#outer/spaces/private-root-reader"
import { outerRecords, recordTakesEffect } from "#outer/lead/records-schema"
import { JournalReader } from "#outer/journal/read"
import {
  type EarlierIndexHit,
  earlierHitText,
  earlierIndexHits,
  earlierIndexState,
} from "#outer/search/earlier-search-index"

type TaskStateSource = Pick<
  TaskView,
  "title" | "goalContent" | "settlement" | "currentRevision"
> & {
  readonly content: Pick<TaskView["content"], "outputs">
}

function taskStateFieldParts(task: TaskStateSource) {
  const result =
    task.content.outputs.find((output) => output.status === "current") ??
    task.content.outputs.at(-1)
  return [
    { name: "title", parts: [task.title ?? ""] },
    {
      name: "goal",
      parts: [task.goalContent.statement, task.goalContent.details].filter(
        (part) => part !== null,
      ),
    },
    {
      name: "outcome",
      parts: [
        task.settlement?.terminalOutcome?.summary ??
          task.currentRevision?.settlement.terminalOutcome?.summary ??
          "",
      ],
    },
    {
      name: "result",
      parts: [result?.title, result?.summary, result?.body].filter(
        (part): part is string => part !== undefined,
      ),
    },
  ].filter(
    (field) => field.parts.length > 1 || (field.parts[0]?.length ?? 0) > 0,
  )
}

function taskStateFields(task: TaskStateSource) {
  return taskStateFieldParts(task).map((field) => ({
    name: field.name,
    text: redactCredentialTextForModel(field.parts.join("\n")),
  }))
}

const DEFAULT_LIMIT = 10
const MAX_EXCERPT_CHARACTERS = 2_000
const HITS_PER_RESULT = 5
const SEARCH_DEADLINE = Duration.seconds(10)
const WORD_PATTERN = /[\p{L}\p{N}]+/gu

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

export type TaskTextCoverage =
  | { readonly kind: "missing"; readonly reason: string }
  | { readonly kind: "partial"; readonly tasksLeft: number }

type TaskSearchResponse = {
  readonly results: ReadonlyArray<TaskSearchResult>
  readonly degradedSpaceSlugs: ReadonlyArray<string>
  readonly text?: TaskTextCoverage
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

export type TaskTextMatch =
  | { readonly kind: "none" }
  | { readonly kind: "missing"; readonly reason: string }
  | {
      readonly kind: "matched"
      readonly rows: ReadonlyArray<ReadonlyArray<Schema.Json>>
      readonly progress: HistoryProgress
    }

type TaskSearchServiceApi = {
  readonly matchText: (
    request: TaskSearchRequest,
  ) => Effect.Effect<TaskTextMatch, TaskSearchError>
  readonly search: (
    request: TaskSearchRequest,
    text: TaskTextMatch,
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

function searchTermsOf(text: string) {
  return [
    ...new Set(
      text.normalize("NFKC").toLocaleLowerCase("und").match(WORD_PATTERN) ?? [],
    ),
  ]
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

export const taskSearchServiceLayer = Layer.effect(
  TaskSearchService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const contentObjects = yield* ContentObjects
    const tasks = yield* TaskQueryService
    const history = yield* HistoryQuery
    const journal = yield* JournalReader
    const inventory = yield* EvidenceSearchProviderInventory
    const resolver = yield* EvidenceSearchProviderResolver

    const storeFailed = (reason: string) => (cause: unknown) =>
      new TaskSearchError({ code: "store_failed", reason, cause })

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

    const decoded = (value: TaskSearchRequest) =>
      decodeRequest(value).pipe(
        Effect.mapError(
          (cause) =>
            new TaskSearchError({
              code: "request_invalid",
              reason: "The Task search request does not match its schema.",
              cause,
            }),
        ),
      )

    const storedArtifactMatch = (
      taskId: string,
      terms: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const listings = yield* readTaskArtifactListings({ database, taskId })
        for (const listing of listings) {
          const artifact = yield* historyArtifactOf(listing).pipe(
            Effect.provideService(ContentObjects, contentObjects),
          )
          const text = `${artifact.summary}\n${artifact.text}`
          if (containsAllTerms(text, terms))
            return { match: "evidence" as const, text }
        }
        return null
      }).pipe(
        Effect.mapError(
          storeFailed("A matched Task's artifacts are unreadable."),
        ),
      )

    const earlierHitMatch = (input: {
      readonly hit: EarlierIndexHit
      readonly personId: string
      readonly terms: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const hit = input.hit
        if (hit.source === "evidence") {
          if (hit.evidenceId === null) return null
          const listing = (yield* readTaskArtifactListings({
            database,
            taskId: hit.taskId,
          })).find((candidate) => candidate.contentAddress === hit.evidenceId)
          if (listing === undefined) return null
          const artifact = yield* historyArtifactOf(listing).pipe(
            Effect.provideService(ContentObjects, contentObjects),
          )
          const text = `${artifact.summary}\n${artifact.text}`
          return containsAllTerms(text, input.terms)
            ? { match: "evidence" as const, text }
            : null
        }
        if (
          hit.source !== "journal" ||
          hit.entryId === null ||
          hit.contentDigest === null
        )
          return null
        const read = yield* journal
          .entry({
            reader: { kind: "person", personId: input.personId },
            entryId: hit.entryId,
          })
          .pipe(
            Effect.catch((cause) =>
              cause._tag === "JournalReadRefused"
                ? Effect.succeed(null)
                : Effect.logWarning(
                    "An entry the earlier search index names could not be read, so it matches nothing.",
                    cause,
                  ).pipe(Effect.as(null)),
            ),
          )
        const said = read?.content.get(hit.contentDigest)
        if (said === undefined) return null
        const text = redactCredentialTextForModel(
          earlierHitText(hit.kind, said),
        )
        return containsAllTerms(text, input.terms)
          ? { match: "conversation" as const, text }
          : null
      }).pipe(
        Effect.mapError(
          storeFailed("A Task matched by the earlier index is unreadable."),
        ),
      )

    const storedMatch = (input: {
      readonly taskId: string
      readonly earlierHits: ReadonlyArray<EarlierIndexHit> | undefined
      readonly personId: string
      readonly terms: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        for (const hit of input.earlierHits ?? []) {
          const matched = yield* earlierHitMatch({
            hit,
            personId: input.personId,
            terms: input.terms,
          })
          if (matched !== null) return matched
        }
        return yield* storedArtifactMatch(input.taskId, input.terms)
      })

    const earlierMatches = (input: {
      readonly personId: string
      readonly spaceIds: ReadonlyArray<string>
      readonly rootId: string | null
      readonly terms: ReadonlyArray<string>
      readonly progress: HistoryProgress
      readonly tasks: number
    }) =>
      Effect.gen(function* () {
        const after = input.progress.undrawnAfter
        const byTask = new Map<string, Array<EarlierIndexHit>>()
        if (after === null) return { byTask, whole: true }
        const state = yield* earlierIndexState(database).pipe(
          Effect.mapError(
            storeFailed("The earlier search index is unreadable."),
          ),
        )
        if (state === "absent") return { byTask, whole: false }
        const hits = yield* earlierIndexHits({
          database,
          spaceIds: input.spaceIds,
          rootId: input.rootId,
          terms: input.terms,
          after,
          tasks: input.tasks,
        }).pipe(
          Effect.mapError(
            storeFailed("The earlier search index is unreadable."),
          ),
        )
        for (const hit of hits)
          byTask.set(hit.taskId, [...(byTask.get(hit.taskId) ?? []), hit])
        return { byTask, whole: state === "whole" }
      })

    const matchText: TaskSearchServiceApi["matchText"] = (value) =>
      Effect.gen(function* () {
        const request = yield* decoded(value)
        const match = historyMatch(request.query)
        if (searchTermsOf(request.query).length === 0 || match.length === 0)
          return { kind: "none" } satisfies TaskTextMatch
        const limit = request.limit ?? DEFAULT_LIMIT
        const searched = yield* history
          .run({
            personId: request.personId,
            ask: {
              mode: "tasks",
              spaces: request.spaces.map((space) => space.spaceId),
              audience: "person",
              match,
              rootId: request.filters?.rootId ?? null,
              limit: Math.min(100, limit * HITS_PER_RESULT),
            },
            deadline: SEARCH_DEADLINE,
            waitForFill: false,
          })
          .pipe(Effect.result)
        if (Result.isFailure(searched))
          return {
            kind: "missing",
            reason: searched.failure.message,
          } satisfies TaskTextMatch
        if (!searched.success.answer.ok)
          return {
            kind: "missing",
            reason: searched.success.answer.reason,
          } satisfies TaskTextMatch
        return {
          kind: "matched",
          rows: searched.success.answer.rows,
          progress: searched.success.progress,
        } satisfies TaskTextMatch
      })

    const search: TaskSearchServiceApi["search"] = (value, text) =>
      Effect.gen(function* () {
        const request = yield* decoded(value)
        const terms = searchTermsOf(request.query)
        if (terms.length === 0 || text.kind === "none")
          return { results: [], degradedSpaceSlugs: [] }
        if (text.kind === "missing")
          return {
            results: [],
            degradedSpaceSlugs: [],
            text: { kind: "missing", reason: text.reason },
          }
        const spaceSlugs = new Map(
          request.spaces.map((space) => [space.spaceId, space.spaceSlug]),
        )
        const spaceIds = [...spaceSlugs.keys()]
        const filters = request.filters
        const limit = request.limit ?? DEFAULT_LIMIT
        const run = { rows: text.rows, progress: text.progress }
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
        const fresh = yield* database.db
          .selectDistinct({ taskId: outerRecords.recordRef })
          .from(outerRecords)
          .where(
            and(
              gt(sql`${outerRecords}.rowid`, run.progress.cursor),
              eq(outerRecords.scopeKind, "space"),
              inArray(outerRecords.scopeIdentityId, spaceIds),
              recordTakesEffect,
            ),
          )
          .orderBy(desc(sql`${outerRecords}.rowid`))
          .limit(limit * HITS_PER_RESULT)
          .all()
          .pipe(Effect.mapError(storeFailed("The Journal is unreadable.")))
        const earlier = yield* earlierMatches({
          personId: request.personId,
          spaceIds,
          rootId: filters?.rootId ?? null,
          terms,
          progress: run.progress,
          tasks: limit * HITS_PER_RESULT,
        })
        const ranked = new Set<string>()
        const rows = [
          ...run.rows,
          ...[
            ...fresh.map((row) => row.taskId),
            ...run.progress.held,
            ...earlier.byTask.keys(),
          ].map((taskId) => [taskId, null, null, null] as const),
        ]
        const privateHiddenByRoot = new Map<string, boolean>()
        const isPrivateHidden = (rootId: string) =>
          Effect.gen(function* () {
            const known = privateHiddenByRoot.get(rootId)
            if (known !== undefined) return known
            const hidden = yield* privateRootHiddenFromPerson({
              personId: request.personId,
              rootId,
            }).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.orElseSucceed(() => true),
            )
            privateHiddenByRoot.set(rootId, hidden)
            return hidden
          })
        for (const [taskId, , excerptValue, sources] of rows) {
          if (!Predicate.isString(taskId) || ranked.has(taskId)) continue
          ranked.add(taskId)
          const found = yield* tasks
            .getTask(taskId)
            .pipe(
              Effect.mapError(storeFailed("A matched Task could not be read.")),
            )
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
            (before !== null && activity >= before) ||
            (filters?.rootId !== undefined &&
              task.rootRef.taskId !== filters.rootId) ||
            (yield* isPrivateHidden(task.rootRef.taskId))
          )
            continue
          const stored =
            sources === null &&
            !containsAllTerms(
              taskStateFields(task)
                .map((field) => field.text)
                .join("\n"),
              terms,
            )
              ? yield* storedMatch({
                  taskId: task.taskId,
                  earlierHits: earlier.byTask.get(task.taskId),
                  personId: request.personId,
                  terms,
                })
              : undefined
          if (stored === null) continue
          const matchedBy = new Set<TaskSearchMatch>(
            stored !== undefined
              ? [stored.match]
              : (Predicate.isString(sources) ? sources : "task")
                  .split(",")
                  .flatMap((source) =>
                    source === "task" ||
                    source === "conversation" ||
                    source === "evidence"
                      ? [source]
                      : [],
                  ),
          )
          const matchedText = stored?.text ?? excerptValue
          const fields = [
            ...taskStateFields(task),
            ...(Predicate.isString(matchedText) && matchedText.length > 0
              ? [{ name: "excerpt", text: excerpt(matchedText) }]
              : []),
          ]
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
          const allowedCandidateIds = new Set(
            inSpace.map((candidate) => candidate.task.taskId),
          )
          for (const entry of ranked.ranked) {
            if (allowedCandidateIds.has(entry.candidateId))
              scores.set(entry.candidateId, entry)
          }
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
          .slice(0, limit)
        return run.progress.filled || earlier.whole
          ? { results, degradedSpaceSlugs }
          : {
              results,
              degradedSpaceSlugs,
              text: {
                kind: "partial" as const,
                tasksLeft: run.progress.tasksLeft,
              },
            }
      })

    const status: TaskSearchServiceApi["status"] = (input) =>
      Effect.gen(function* () {
        const counted = yield* history
          .run({
            personId: input.personId,
            ask: {
              mode: "query",
              spaces: [input.spaceId],
              audience: "person",
              sql: "SELECT count(*) FROM entries",
              maxRows: 1,
              maxBytes: 64,
            },
            deadline: SEARCH_DEADLINE,
            waitForFill: false,
          })
          .pipe(Effect.mapError(storeFailed("The history is unreadable.")))
        const documentCount =
          counted.answer.ok && typeof counted.answer.rows[0]?.[0] === "number"
            ? counted.answer.rows[0][0]
            : 0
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
          documentCount,
          reason: Result.isFailure(provider) ? provider.failure.reason : null,
        }
      })

    return TaskSearchService.of({ matchText, search, status })
  }),
)
