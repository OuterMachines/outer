import { TASK_SHORT_ID_MIN_LENGTH } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { inArray } from "drizzle-orm"
import { Data, Effect, Option } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
} from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { forgetTaskSpaces } from "#outer/task/persistence/task-space"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import * as Crypto from "@outer/utils/crypto"

const TASK_SHORT_ID_NAMESPACE = "outer.task.short-id.v1"
const SHORT_ID_TEXT = /^[0-9a-f]{4,64}$/

export type TaskShortIdCandidate = {
  readonly taskId: string
  readonly rootId: string
  readonly spaceId: string
  readonly shortId: string
  readonly digest: string
  readonly title?: string
}

export class TaskShortIdAmbiguous extends Data.TaggedError(
  "TaskShortIdAmbiguous",
)<{
  readonly shortId: string
  readonly candidates: ReadonlyArray<TaskShortIdCandidate>
  readonly message: string
}> {}

export class TaskShortIdUnreadable extends Data.TaggedError(
  "TaskShortIdUnreadable",
)<{
  readonly message: string
  readonly cause: unknown
}> {}

const unreadable = (message: string) => (cause: unknown) =>
  new TaskShortIdUnreadable({ message, cause })

function commonPrefixLength(left: string, right: string) {
  let length = 0
  while (
    length < left.length &&
    length < right.length &&
    left[length] === right[length]
  )
    length += 1
  return length
}

function shortIdAmong(digest: string, others: Iterable<string>) {
  let length = TASK_SHORT_ID_MIN_LENGTH
  for (const other of others)
    if (other !== digest)
      length = Math.max(length, commonPrefixLength(other, digest) + 1)
  return digest.slice(0, Math.min(digest.length, length))
}

function shortIdsOf(
  digests: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const sorted = [...digests].toSorted(
    ([leftId, left], [rightId, right]) =>
      compareCanonicalText(left, right) ||
      compareCanonicalText(leftId, rightId),
  )
  const shortIds = new Map<string, string>()
  sorted.forEach(([taskId, digest], index) => {
    const before = sorted[index - 1]?.[1]
    const after = sorted[index + 1]?.[1]
    const length = Math.min(
      digest.length,
      Math.max(
        TASK_SHORT_ID_MIN_LENGTH,
        before === undefined ? 0 : commonPrefixLength(before, digest) + 1,
        after === undefined ? 0 : commonPrefixLength(after, digest) + 1,
      ),
    )
    shortIds.set(taskId, digest.slice(0, length))
  })
  return shortIds
}

function taskShortIdDigest(taskId: string) {
  return durableIdentityDigest(TASK_SHORT_ID_NAMESPACE, [taskId])
}

export function isTaskShortIdText(text: string) {
  return SHORT_ID_TEXT.test(text)
}

export type TaskName = {
  readonly shortId: string
  readonly title?: string
}

export type TaskShortIdsApi = {
  readonly inSpaces: (
    spaceIds: ReadonlyArray<string>,
  ) => Effect.Effect<
    ReadonlyMap<string, TaskShortIdCandidate>,
    TaskShortIdUnreadable
  >
  readonly nameOf: (input: {
    readonly task: {
      readonly taskId: string
      readonly title?: string | undefined
    }
    readonly spaceId: string
    readonly among?: ReadonlyMap<string, TaskShortIdCandidate>
  }) => Effect.Effect<TaskName, TaskShortIdUnreadable>
  readonly resolve: (input: {
    readonly spaceIds: ReadonlyArray<string>
    readonly text: string
    readonly readable?: (
      candidate: TaskShortIdCandidate,
    ) => Effect.Effect<boolean, TaskShortIdUnreadable>
  }) => Effect.Effect<
    Option.Option<TaskShortIdCandidate>,
    TaskShortIdAmbiguous | TaskShortIdUnreadable
  >
}

export function spacesOnce(shortIds: Pick<TaskShortIdsApi, "inSpaces">) {
  const listed = new Map<string, ReadonlyMap<string, TaskShortIdCandidate>>()
  return (spaceId: string) =>
    Effect.gen(function* () {
      const known = listed.get(spaceId)
      if (known !== undefined) return known
      const among = yield* shortIds.inSpaces([spaceId])
      listed.set(spaceId, among)
      return among
    })
}

export type SpacesOnce = ReturnType<typeof spacesOnce>

type SpaceListing = {
  readonly digests: ReadonlyMap<string, string>
  readonly taskTrees: ReadonlyMap<string, string>
  shortIds?: ReadonlyMap<string, string>
}

function cachedShortIds(space: SpaceListing): ReadonlyMap<string, string> {
  if (space.shortIds === undefined) {
    space.shortIds = shortIdsOf(space.digests)
  }
  return space.shortIds
}

type SpaceListings = {
  drops: number
  readonly spaces: Map<string, SpaceListing>
  readonly digests: WeighedCache<string, string>
}

const TASK_DIGESTS_KEPT = 4096

const spaceListings = new WeakMap<object, SpaceListings>()

function spaceListingsOf(database: SqliteGatewayDatabaseService) {
  const held = spaceListings.get(database.db)
  if (held !== undefined) return held
  const made: SpaceListings = {
    drops: 0,
    spaces: new Map(),
    digests: makeWeighedCache<string, string>({
      entries: TASK_DIGESTS_KEPT,
      bytes: Number.POSITIVE_INFINITY,
      weigh: () => 0,
    }),
  }
  spaceListings.set(database.db, made)
  return made
}

export function forgetSpaceTasks(
  database: SqliteGatewayDatabaseService,
  spaceId?: string,
) {
  const listings = spaceListingsOf(database)
  const forget = Effect.sync(() => {
    listings.drops += 1
    if (spaceId === undefined) {
      forgetTaskSpaces(database)
      listings.spaces.clear()
    } else listings.spaces.delete(spaceId)
  })
  const key = `space-tasks:${spaceId ?? "every-space"}`
  return Effect.gen(function* () {
    yield* forget
    const active = yield* SqliteTransactionContext
    if (
      Option.isSome(active) &&
      active.value.database === database.db &&
      !active.value.readOnly
    ) {
      yield* afterSqliteTransactionCommit(forget, database, key)
      yield* afterSqliteTransactionRollback(forget, database, key)
    }
  })
}

export const makeTaskShortIds = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto
  const database: SqliteGatewayDatabaseService = yield* SqliteGatewayDatabase
  const listings = spaceListingsOf(database)
  const digestOf = (taskId: string) =>
    Effect.gen(function* () {
      const held = listings.digests.get(taskId)
      if (held !== undefined) return held
      const digest = yield* taskShortIdDigest(taskId).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(unreadable("A Task id could not be digested.")),
      )
      listings.digests.set(taskId, digest)
      return digest
    })
  const titlesOf = (taskIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (taskIds.length === 0) return new Map<string, string>()
      const rows = yield* database.db
        .select({ taskId: taskRows.taskId, title: taskRows.title })
        .from(taskRows)
        .where(inArray(taskRows.taskId, [...taskIds]))
        .all()
        .pipe(Effect.mapError(unreadable("Task titles are unreadable.")))
      const titles = new Map<string, string>()
      for (const row of rows) {
        if (row.title !== null) titles.set(row.taskId, row.title)
      }
      return titles
    })
  const listSpaces = (spaceIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const bySpace = new Map<string, SpaceListing>()
      const unique = [...new Set(spaceIds)]
      const read = new Map(
        unique
          .filter((spaceId) => !listings.spaces.has(spaceId))
          .map((spaceId) => [
            spaceId,
            {
              digests: new Map<string, string>(),
              taskTrees: new Map<string, string>(),
            },
          ]),
      )
      if (read.size > 0) {
        const drops = listings.drops
        const rows = yield* database.db
          .select({
            taskId: taskRows.taskId,
            rootId: taskRows.rootId,
            spaceId: taskRows.spaceId,
          })
          .from(taskRows)
          .where(inArray(taskRows.spaceId, [...read.keys()]))
          .all()
          .pipe(Effect.mapError(unreadable("A Space's Tasks are unreadable.")))
        for (const row of rows) {
          const space = read.get(row.spaceId)
          if (space === undefined) continue
          space.digests.set(row.taskId, yield* digestOf(row.taskId))
          space.taskTrees.set(row.taskId, row.rootId)
        }
        if (listings.drops === drops)
          for (const [spaceId, space] of read)
            listings.spaces.set(spaceId, space)
      }
      for (const spaceId of unique) {
        const space = read.get(spaceId) ?? listings.spaces.get(spaceId)
        if (space !== undefined && space.digests.size > 0)
          bySpace.set(spaceId, space)
      }
      return bySpace
    })
  const inSpaces: TaskShortIdsApi["inSpaces"] = (spaceIds) =>
    listSpaces(spaceIds).pipe(
      Effect.map((bySpace) => {
        const candidates = new Map<string, TaskShortIdCandidate>()
        for (const [spaceId, space] of bySpace)
          for (const [taskId, shortId] of cachedShortIds(space))
            candidates.set(taskId, {
              taskId,
              rootId: space.taskTrees.get(taskId) ?? taskId,
              spaceId,
              shortId,
              digest: space.digests.get(taskId) ?? shortId,
            })
        return candidates
      }),
    )
  const nameOf: TaskShortIdsApi["nameOf"] = (input) =>
    Effect.gen(function* () {
      const listed = input.among?.get(input.task.taskId)
      const shortId =
        listed?.spaceId === input.spaceId
          ? listed.shortId
          : yield* Effect.gen(function* () {
              const space = (yield* listSpaces([input.spaceId])).get(
                input.spaceId,
              )
              const known = space
                ? cachedShortIds(space).get(input.task.taskId)
                : undefined
              if (known !== undefined) return known
              const digest =
                space?.digests.get(input.task.taskId) ??
                (yield* digestOf(input.task.taskId))
              return shortIdAmong(digest, space?.digests.values() ?? [])
            })
      return input.task.title === undefined
        ? { shortId }
        : { shortId, title: input.task.title }
    })
  const resolve: TaskShortIdsApi["resolve"] = (input) =>
    Effect.gen(function* () {
      const text = input.text.trim().toLowerCase()
      if (!isTaskShortIdText(text)) return Option.none()
      const tasks = yield* inSpaces(input.spaceIds)
      const readable = input.readable
      const matched: Array<TaskShortIdCandidate> = []
      for (const candidate of tasks.values())
        if (
          candidate.digest.startsWith(text) &&
          (readable === undefined || (yield* readable(candidate)))
        )
          matched.push(candidate)
      const named = matched.filter(
        (candidate) => text.length >= candidate.shortId.length,
      )
      if (named.length === 1) return Option.fromUndefinedOr(named[0])
      if (matched.length <= 1) return Option.fromUndefinedOr(matched[0])
      const ambiguous = named.length > 1 ? named : matched
      const titles = yield* titlesOf(ambiguous.map((entry) => entry.taskId))
      const candidates = ambiguous
        .map((entry) => {
          const title = titles.get(entry.taskId)
          return title === undefined ? entry : { ...entry, title }
        })
        .toSorted((left, right) =>
          compareCanonicalText(left.taskId, right.taskId),
        )
      return yield* new TaskShortIdAmbiguous({
        shortId: text,
        candidates,
        message: `Short id ${text} names more than one Task: ${candidates
          .map((entry) =>
            entry.title === undefined
              ? entry.taskId
              : `${entry.taskId} ("${entry.title}")`,
          )
          .join(", ")}. Use a longer short id or the full id.`,
      })
    })
  return { inSpaces, nameOf, resolve } satisfies TaskShortIdsApi
})
