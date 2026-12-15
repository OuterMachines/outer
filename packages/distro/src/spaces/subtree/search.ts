import type { TaskStatus } from "@outer/gate/contracts/task"
import { deriveStoredTaskStatus } from "#outer/task/core/progress"
import {
  SpaceSubtreeSearchItemSchema,
  type SpaceSubtreeSearchItem,
} from "@outer/gate/contracts/space-subtree-command"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { AdmittedInteractionAddressingSchema } from "@outer/gate/contracts/person-addressed-interaction"
import type { SpaceMountRef } from "@outer/gate/contracts/space-refs"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { and, eq, inArray, isNull } from "drizzle-orm"
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
  type Types,
} from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { declaredRootOf, privateRootHides } from "#outer/spaces/default-root"
import {
  type TaskSearchRequest,
  type TaskTextCoverage,
  type TaskTextMatch,
  TaskSearchService,
} from "#outer/search/task-search"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import {
  isTaskShortIdText,
  makeTaskShortIds,
  type TaskName,
} from "#outer/task/short-id"
import * as NodeCrypto from "@outer/utils/node-crypto"

export type SpaceSubtreeSearchPlace = {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly depth: number
}

export type SpaceSubtreeSearchSpace = SpaceSubtreeSearchPlace & {
  readonly mountRef: SpaceMountRef
}

export class SpaceSubtreeTaskSearchError extends Data.TaggedError(
  "SpaceSubtreeTaskSearchError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type SpaceSubtreeSearchInput = {
  readonly personId: string
  readonly viewer: OwnerPrincipalRef
  readonly visibility: "space_standing"
  readonly spaces: ReadonlyArray<SpaceSubtreeSearchPlace>
  readonly query: string
  readonly rootId?: string
  readonly parentTaskId?: string
  readonly authorPersonId?: string
}

export type SpaceSubtreeTexts = ReadonlyMap<string, TaskTextMatch>

export type SpaceSubtreeTaskSearchApi = {
  readonly matchTexts: (
    input: SpaceSubtreeSearchInput,
  ) => Effect.Effect<SpaceSubtreeTexts, SpaceSubtreeTaskSearchError>
  readonly search: (
    input: SpaceSubtreeSearchInput & { readonly texts: SpaceSubtreeTexts },
  ) => Effect.Effect<SpaceSubtreeFound, SpaceSubtreeTaskSearchError>
}

function rankedRequests(input: SpaceSubtreeSearchInput) {
  const query = input.query.trim().slice(0, RANKED_QUERY_MAX)
  const readSpaces = input.spaces.map((space) => ({
    spaceId: space.spaceId,
    spaceSlug: space.spaceSlug,
  }))
  const filters: Types.Mutable<NonNullable<TaskSearchRequest["filters"]>> = {}
  if (input.rootId !== undefined) filters.rootId = input.rootId
  if (input.authorPersonId !== undefined)
    filters.authorPersonId = input.authorPersonId
  const requests: Array<{
    readonly key: string
    readonly request: TaskSearchRequest
  }> = []
  if (query.length > 0)
    for (
      let index = 0;
      index < readSpaces.length;
      index += RANKED_SPACE_CHUNK
    ) {
      const spaces = readSpaces.slice(index, index + RANKED_SPACE_CHUNK)
      requests.push({
        key: spaces.map((space) => space.spaceId).join(","),
        request: {
          personId: input.personId,
          viewer: input.viewer,
          spaces,
          query,
          filters,
          limit: RANKED_LIMIT,
        },
      })
    }
  return requests
}

export type SpaceSubtreeFound = {
  readonly items: ReadonlyArray<SpaceSubtreeSearchItem>
  readonly text?: TaskTextCoverage
}

export class SpaceSubtreeTaskSearch extends Context.Service<
  SpaceSubtreeTaskSearch,
  SpaceSubtreeTaskSearchApi
>()("@outer/distro/SpaceSubtreeTaskSearch") {}

const RANKED_QUERY_MAX = 2_000
const RANKED_SPACE_CHUNK = 64
const RANKED_LIMIT = 25
const decodeAddressing = Schema.decodeUnknownOption(
  Schema.fromJsonString(AdmittedInteractionAddressingSchema),
)
const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(SpaceSubtreeSearchItemSchema),
  { onExcessProperty: "error" },
)

function queryTerms(query: string) {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0)
  return terms.filter(
    (term, index) =>
      term !== "task" || !isTaskShortIdText(terms[index + 1] ?? ""),
  )
}

function matches(
  title: string | undefined,
  digest: string | undefined,
  terms: ReadonlyArray<string>,
) {
  const text = (title ?? "").toLowerCase()
  return terms.every(
    (term) =>
      text.includes(term) ||
      (digest !== undefined &&
        isTaskShortIdText(term) &&
        digest.startsWith(term)),
  )
}

export const spaceSubtreeTaskSearchLayer = Layer.effect(
  SpaceSubtreeTaskSearch,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const tasks = yield* OuterTaskRepository
    const ranked = yield* TaskSearchService
    const shortIds = yield* makeTaskShortIds.pipe(
      Effect.provide(NodeCrypto.layer),
    )
    return SpaceSubtreeTaskSearch.of({
      matchTexts: (input) =>
        Effect.gen(function* () {
          const texts = new Map<string, TaskTextMatch>()
          for (const { key, request } of rankedRequests(input))
            texts.set(key, yield* ranked.matchText(request))
          return texts
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SpaceSubtreeTaskSearchError({
                message: "The subtree Task search could not match text.",
                cause,
              }),
          ),
        ),
      search: (input) =>
        Effect.gen(function* () {
          const spaceById = new Map(
            input.spaces.map((space) => [space.spaceId, space]),
          )
          const spaceIds = [...spaceById.keys()]
          if (spaceIds.length === 0) return { items: [] }
          const placed = yield* database.db
            .select({
              taskId: taskRows.taskId,
              rootId: taskRows.rootId,
              spaceId: taskRows.spaceId,
            })
            .from(taskRows)
            .where(
              and(
                inArray(taskRows.spaceId, spaceIds),
                input.rootId === undefined
                  ? undefined
                  : eq(taskRows.rootId, input.rootId),
                input.parentTaskId === undefined
                  ? undefined
                  : eq(taskRows.parentId, input.parentTaskId),
              ),
            )
            .all()
          const taskPlacement = new Map<
            string,
            {
              readonly space: SpaceSubtreeSearchPlace
              readonly conversation: boolean
            }
          >()
          const rootIds = new Set<string>()
          const roots = new Map<
            string,
            { readonly conversation: boolean; readonly hidden: boolean }
          >()
          for (const row of placed) {
            const space = spaceById.get(row.spaceId)
            if (!space) continue
            const known = roots.get(row.rootId)
            const root =
              known ??
              Option.match(
                yield* declaredRootOf(row.rootId).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                ),
                {
                  onNone: () => ({ conversation: false, hidden: false }),
                  onSome: (declared) => ({
                    conversation: declared.declaration.withoutGoal === true,
                    hidden:
                      input.viewer.kind !== "context_identity" ||
                      privateRootHides({
                        root: declared,
                        viewer: input.viewer.contextIdentityId,
                      }),
                  }),
                },
              )
            roots.set(row.rootId, root)
            if (root.hidden) continue
            rootIds.add(row.rootId)
            taskPlacement.set(row.taskId, {
              space,
              conversation: root.conversation,
            })
          }
          const visibleEpoch = (task: TaskRecord) =>
            taskPlacement.has(task.taskId)
          const terms = queryTerms(input.query)
          const among = yield* shortIds.inSpaces(spaceIds)
          const names = new Map<string, TaskName>()
          const nameOf = (task: TaskRecord, spaceId: string) =>
            Effect.gen(function* () {
              const known = names.get(task.taskId)
              if (known) return known
              const name = yield* shortIds.nameOf({ task, spaceId, among })
              names.set(task.taskId, name)
              return name
            })
          const candidates =
            input.parentTaskId === undefined
              ? (yield* Effect.forEach([...rootIds], (rootId) =>
                  tasks.listTaskForRootRef({ kind: "task", taskId: rootId }),
                )).flat()
              : taskPlacement.size === 0
                ? []
                : yield* tasks.listTaskForIds([...taskPlacement.keys()])
          const scanned = new Map<string, TaskRecord>()
          for (const task of candidates) {
            const placement = taskPlacement.get(task.taskId)
            if (
              placement !== undefined &&
              matches(
                (yield* nameOf(task, placement.space.spaceId)).title,
                among.get(task.taskId)?.digest,
                terms,
              )
            )
              scanned.set(task.taskId, task)
          }
          const hits: Array<{
            readonly taskId: string
            readonly relevance: number
            readonly order: number
          }> = []
          let text: TaskTextCoverage | undefined
          for (const { key, request } of rankedRequests(input)) {
            const response = yield* ranked.search(
              request,
              input.texts.get(key) ?? {
                kind: "missing",
                reason:
                  "The Spaces this Task reads changed while it searched, so their text was not matched.",
              },
            )
            text ??= response.text
            for (const result of response.results)
              hits.push({
                taskId: result.taskId,
                relevance: result.relevance,
                order: hits.length,
              })
          }
          const rankedTasks: Array<TaskRecord> = []
          const rankedIds = new Set<string>()
          for (const hit of hits.toSorted(
            (left, right) =>
              right.relevance - left.relevance || left.order - right.order,
          )) {
            if (rankedIds.has(hit.taskId)) continue
            const task =
              scanned.get(hit.taskId) ??
              Option.getOrUndefined(yield* tasks.getTask(hit.taskId))
            if (!task || !visibleEpoch(task)) continue
            rankedIds.add(hit.taskId)
            rankedTasks.push(task)
          }
          const recent = [...scanned.values()]
            .filter((task) => !rankedIds.has(task.taskId))
            .toSorted((left, right) =>
              left.updatedAt === right.updatedAt
                ? compareCanonicalText(left.taskId, right.taskId)
                : compareCanonicalText(right.updatedAt, left.updatedAt),
            )
          const ordered = [...rankedTasks, ...recent]
          const found = [
            ...ordered.filter(
              (task) => taskPlacement.get(task.taskId)?.conversation !== true,
            ),
            ...ordered.filter(
              (task) => taskPlacement.get(task.taskId)?.conversation === true,
            ),
          ].filter(
            (task) =>
              (input.authorPersonId === undefined ||
                task.identity.personId === input.authorPersonId) &&
              (input.parentTaskId === undefined ||
                (task.lineage ?? []).some(
                  (edge) =>
                    edge.relation === "parent" &&
                    edge.taskRef.kind === "task" &&
                    edge.taskRef.taskId === input.parentTaskId,
                )),
          )
          const taskIds = found.map((task) => task.taskId)
          const asks =
            taskIds.length === 0
              ? []
              : yield* database.db
                  .select({
                    interactionId: outerRequestTaskProjection.interactionId,
                    taskId: outerRequestTaskProjection.taskId,
                    addressingJson: outerRequestTaskProjection.addressingJson,
                  })
                  .from(outerRequestTaskProjection)
                  .where(
                    and(
                      inArray(outerRequestTaskProjection.taskId, taskIds),
                      eq(outerRequestTaskProjection.status, "pending"),
                      isNull(outerRequestTaskProjection.heldByTaskId),
                    ),
                  )
                  .all()
          const asksByTask = new Map<string, Array<string>>()
          for (const ask of asks) {
            const addressing = decodeAddressing(ask.addressingJson)
            if (
              Option.isNone(addressing) ||
              !addressing.value.addressees.some((addressee) =>
                ownerPrincipalRefsEqual(addressee.principal, input.viewer),
              )
            )
              continue
            const list = asksByTask.get(ask.taskId) ?? []
            list.push(ask.interactionId)
            asksByTask.set(ask.taskId, list)
          }
          const statuses = new Map<string, TaskStatus>()
          for (const task of found) {
            statuses.set(
              task.taskId,
              (yield* deriveStoredTaskStatus({
                database,
                task,
              })).status,
            )
          }
          const items: Array<object> = []
          for (const task of found) {
            const placement = taskPlacement.get(task.taskId)
            if (placement === undefined) continue
            const name = yield* nameOf(task, placement.space.spaceId)
            items.push({
              taskRef: { kind: "task", taskId: task.taskId },
              rootRef: task.rootRef,
              spaceRef: { spaceId: placement.space.spaceId },
              spaceSlug: placement.space.spaceSlug,
              depth: placement.space.depth,
              conversation: placement.conversation,
              shortId: name.shortId,
              ...(name.title === undefined ? {} : { title: name.title }),
              status: statuses.get(task.taskId) ?? "waiting",
              settled: task.settlement?.lifecycle === "terminal",
              pendingAskRequestIds: (
                asksByTask.get(task.taskId) ?? []
              ).toSorted(compareCanonicalText),
              updatedAt: task.updatedAt,
            })
          }
          const decoded = yield* decodeItems(items)
          return text === undefined
            ? { items: decoded }
            : { items: decoded, text }
        }).pipe(
          Effect.mapError(
            (cause) =>
              new SpaceSubtreeTaskSearchError({
                message: "The subtree Task search could not read its records.",
                cause,
              }),
          ),
        ),
    })
  }),
)
