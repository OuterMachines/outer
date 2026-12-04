import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, isNull, like } from "drizzle-orm"
import { Cause, Clock, Duration, Effect, Option, Queue, Stream } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { outerSpaceFolderVersions } from "#outer/database/space-folder-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { openFleetChanges } from "#outer/fleet/fleet-changes"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  heldBasesOf,
  openTaskVersionHub,
  SEALED_VERSION_PREFIX,
  type TaskVersionChange,
} from "#outer/folders/task-version-changes"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"

const BRANCHES_WANTED = 256
const BRING_WITHIN = Duration.minutes(1)
const RETRY_MILLIS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000]
const LONGEST_RETRY_MILLIS = 300_000

type Wanted = {
  readonly change: TaskVersionChange
  readonly tries: number
  readonly dueAt: number
}

const branchKey = (branch: {
  readonly taskId: string
  readonly folderId: string
}) => `${branch.taskId}\u0000${branch.folderId}`

const openBranches = (limit: number) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        taskId: taskRows.taskId,
        folderId: outerSpaceFolderVersions.folderId,
        versionId: outerSpaceFolderVersions.versionId,
        createdAt: outerSpaceFolderVersions.createdAt,
      })
      .from(outerSpaceFolderVersions)
      .innerJoin(
        taskRows,
        eq(taskRows.taskId, outerSpaceFolderVersions.producerTaskId),
      )
      .where(
        and(
          isNull(taskRows.settlementJson),
          like(outerSpaceFolderVersions.versionId, `${SEALED_VERSION_PREFIX}%`),
        ),
      )
      .orderBy(desc(outerSpaceFolderVersions.createdAt))
      .all()
    const newest = new Map<string, TaskVersionChange>()
    for (const row of rows) {
      if (newest.size >= limit) break
      const key = branchKey(row)
      if (!newest.has(key))
        newest.set(key, { ...row, admittedByComputerId: null })
    }
    return [...newest.values()]
  })

const newestOf = (change: TaskVersionChange) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        versionId: outerSpaceFolderVersions.versionId,
        baseVersionId: outerSpaceFolderVersions.parentVersionId,
        personId: taskRows.personId,
        settlementJson: taskRows.settlementJson,
      })
      .from(outerSpaceFolderVersions)
      .innerJoin(
        taskRows,
        eq(taskRows.taskId, outerSpaceFolderVersions.producerTaskId),
      )
      .where(
        and(
          eq(outerSpaceFolderVersions.producerTaskId, change.taskId),
          eq(outerSpaceFolderVersions.folderId, change.folderId),
          like(outerSpaceFolderVersions.versionId, `${SEALED_VERSION_PREFIX}%`),
        ),
      )
      .orderBy(desc(outerSpaceFolderVersions.createdAt))
      .limit(1)
      .get()
    return row === undefined || row.settlementJson !== null ? undefined : row
  })

const heldBaseVersionsOf = (
  folders: SpaceFolderRuntimeService["Service"],
  folderId: string,
  newest: { readonly versionId: string; readonly baseVersionId: string | null },
) =>
  folders.branchVersion(folderId, newest.versionId).pipe(
    Effect.map((sealed) => [
      ...new Set(
        heldBasesOf(sealed.ref)
          .map((held) => held.versionId)
          .filter((versionId) => versionId !== newest.baseVersionId),
      ),
    ]),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

const bringBranch = (
  folders: SpaceFolderRuntimeService["Service"],
  change: TaskVersionChange,
) =>
  Effect.gen(function* () {
    const newest = yield* newestOf(change)
    if (newest === undefined || newest.versionId !== change.versionId)
      return "passed" as const
    const pairs =
      yield* (yield* OuterComputerPairingRepository).listActivePairedComputers({
        personId: newest.personId,
      })
    if (pairs.length === 0) return "passed" as const
    const wanted = [
      ...(newest.baseVersionId === null ? [] : [newest.baseVersionId]),
      newest.versionId,
    ]
    const startedAt = yield* Clock.currentTimeMillis
    const arrived =
      (yield* folders.versionsArrive({
        folderId: change.folderId,
        versionIds: wanted,
        preferPairId: null,
        within: BRING_WITHIN,
      })) &&
      (yield* folders.versionsArrive({
        folderId: change.folderId,
        versionIds: yield* heldBaseVersionsOf(folders, change.folderId, newest),
        preferPairId: null,
        within: BRING_WITHIN,
      }))
    if (arrived)
      yield* Effect.logInfo(
        "This computer holds a Task's newest branch that another computer sealed, so the Task can go on here with it.",
        {
          ...change,
          elapsedMillis: (yield* Clock.currentTimeMillis) - startedAt,
        },
      )
    return arrived ? ("here" as const) : ("missing" as const)
  })

export const followTaskVersions = Effect.gen(function* () {
  const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
  if (Option.isNone(folders)) return yield* Effect.void
  const database = yield* SqliteGatewayDatabase
  const here = (yield* (yield* LocalComputerIdentity).current()).computerId
  const wanted = new Map<string, Wanted>()
  const nudged = yield* Queue.sliding<void>(1)
  const want = (change: TaskVersionChange) =>
    Effect.gen(function* () {
      const key = branchKey(change)
      const held = wanted.get(key)
      if (held !== undefined && held.change.createdAt > change.createdAt) return
      wanted.delete(key)
      if (change.admittedByComputerId === here) return
      wanted.set(key, { change, tries: 0, dueAt: 0 })
      for (const oldest of wanted.keys()) {
        if (wanted.size <= BRANCHES_WANTED) break
        wanted.delete(oldest)
      }
      yield* Queue.offer(nudged, undefined)
    })
  const announced = Stream.fromPubSub(yield* openTaskVersionHub(database)).pipe(
    Stream.runForEach(want),
  )
  const heardAgain = Stream.fromPubSub(yield* openFleetChanges(database)).pipe(
    Stream.filter((change) => change === "reachability"),
    Stream.runForEach(() =>
      Effect.gen(function* () {
        for (const [key, held] of wanted) wanted.set(key, { ...held, dueAt: 0 })
        yield* Queue.offer(nudged, undefined)
      }),
    ),
  )
  const opened = openBranches(BRANCHES_WANTED).pipe(
    Effect.flatMap((branches) => Effect.forEach(branches, want)),
    afterGatewayStarted,
  )
  const bringing = Effect.gen(function* () {
    for (;;) {
      const now = yield* Clock.currentTimeMillis
      const due = [...wanted].find(([, held]) => held.dueAt <= now)
      if (due === undefined) {
        const next = Math.min(...[...wanted.values()].map((held) => held.dueAt))
        yield* Number.isFinite(next)
          ? Queue.take(nudged).pipe(
              Effect.timeoutOption(Duration.millis(next - now)),
            )
          : Queue.take(nudged)
        continue
      }
      const [key, held] = due
      const outcome = yield* bringBranch(folders.value, held.change).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logInfo(
                "A Task's newest branch could not be brought to this computer yet; it is asked for again.",
                { ...held.change, cause: Cause.pretty(cause) },
              ).pipe(Effect.as("missing" as const)),
        ),
      )
      if (wanted.get(key) !== held) continue
      if (outcome !== "missing") {
        wanted.delete(key)
        continue
      }
      const tries = held.tries + 1
      wanted.set(key, {
        change: held.change,
        tries,
        dueAt:
          (yield* Clock.currentTimeMillis) +
          (RETRY_MILLIS[tries - 1] ?? LONGEST_RETRY_MILLIS),
      })
    }
  })
  return yield* Effect.all([announced, heardAgain, opened, bringing], {
    concurrency: "unbounded",
    discard: true,
  })
})
