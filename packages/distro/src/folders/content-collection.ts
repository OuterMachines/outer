import {
  outerLeadContent,
  outerLeadContentHolders,
} from "#outer/lead/lead-schema"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import {
  type FolderLogicalMaterializationEntry,
  SpaceFolderError,
} from "@outer/gate/contracts/space-folders"
import type {
  ObjectStoreError,
  ObjectStoreServiceApi,
} from "@outer/services/object-store"
import { and, eq, inArray, isNotNull, like, notExists } from "drizzle-orm"
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors"
import type { SqlError } from "effect/sql/SqlError"
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Option,
  Predicate,
  Schedule,
  Schema,
  type Scope,
  Semaphore,
} from "effect"
import {
  outerFolderCommitOperationItems,
  outerFolderCommitOperations,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE } from "#outer/folders/managed-file-tree"
import {
  MANAGED_FILE_TREE_OBJECT_NAMESPACE,
  type ManagedTrees,
} from "#outer/folders/managed-tree-objects"
import {
  type ProviderActivity,
  untilQuiet,
} from "#outer/folders/version-tree-collection"

const CONTENT_COLLECTION_GRACE = Duration.minutes(10)
const FIRST_SWEEP_AFTER_START = Duration.minutes(2)
const SWEEP_EVERY = Duration.hours(24)
const CONTENT_GATE_PERMITS = 1_000_000
const MARK_ROUNDS_BEFORE_REMOVAL = 4
const VISITS_BETWEEN_YIELDS = 64
const OBJECTS_REMOVED_PER_HOLD = 256
const DIFFS_CHECKED_PER_HOLD = 32
const ERASURES_SETTLE = Duration.seconds(2)

type ContentCollectionReport = {
  readonly namespace: string
  readonly scanned: number
  readonly reachable: number
  readonly reclaimed: number
  readonly millis: number
  readonly heldMillis: number
  readonly holds: number
  readonly longestHoldMillis: number
}

type Holds = {
  readonly millis: number
  readonly count: number
  readonly longest: number
}

const NO_HOLDS: Holds = { millis: 0, count: 0, longest: 0 }

const withHold = (holds: Holds, millis: number): Holds => ({
  millis: holds.millis + millis,
  count: holds.count + 1,
  longest: Math.max(holds.longest, millis),
})

function inPieces<A>(items: ReadonlyArray<A>, size: number) {
  const pieces: Array<ReadonlyArray<A>> = []
  for (let at = 0; at < items.length; at += size)
    pieces.push(items.slice(at, at + size))
  return pieces
}

export type FolderContentCollectorApi = {
  readonly afterErasure: (erased: {
    readonly diffArtifactIds: ReadonlyArray<string>
  }) => Effect.Effect<void>
}

export class FolderContentCollector extends Context.Service<
  FolderContentCollector,
  FolderContentCollectorApi
>()("@outer/distro/FolderContentCollector") {}

export function makeContentGate() {
  const gate = Semaphore.makeUnsafe(CONTENT_GATE_PERMITS)
  const activity: ProviderActivity = { running: 0, lastEnded: 0 }
  const collecting = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    untilQuiet(activity).pipe(
      Effect.andThen(gate.withPermitsIfAvailable(CONTENT_GATE_PERMITS)(effect)),
      Effect.flatMap(
        Option.match({
          onSome: Effect.succeed,
          onNone: () => Effect.suspend(() => collecting(effect)),
        }),
      ),
    )
  const active = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      activity.running += 1
      return effect.pipe(
        Effect.ensuring(
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              activity.running -= 1
              activity.lastEnded = now
            }),
          ),
        ),
      )
    })
  const writingIfAvailable = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    active(gate.withPermitsIfAvailable(1)(effect))
  return {
    writing: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | SpaceFolderError, R> =>
      Effect.flatMap(SqliteTransactionContext, (open) =>
        Option.isNone(open)
          ? active(gate.withPermits(1)(effect))
          : writingIfAvailable(effect).pipe(
              Effect.flatMap(
                Option.match({
                  onSome: (value) => Effect.succeed(value),
                  onNone: () =>
                    Effect.fail(
                      new SpaceFolderError({
                        code: "provider_unavailable",
                        message:
                          "Folder content is being collected, and that collection reads the database this open transaction holds, so the transaction does not wait for it; it can be tried again once the collection's turn ends.",
                      }),
                    ),
                }),
              ),
            ),
      ),
    writingIfAvailable,
    collecting,
  }
}

type ContentGate = ReturnType<typeof makeContentGate>

export function makeHeldContent() {
  const byTask = new Map<string, Set<string>>()
  return {
    holdFor: (taskId: string, digests: Iterable<string>) =>
      Effect.sync(() => {
        const held = byTask.get(taskId) ?? new Set<string>()
        for (const digest of digests) held.add(digest)
        byTask.set(taskId, held)
      }),
    replaceFor: (taskId: string, digests: Iterable<string>) =>
      Effect.sync(() => {
        byTask.set(taskId, new Set(digests))
      }),
    releaseFor: (taskId: string) =>
      Effect.sync(() => {
        byTask.delete(taskId)
      }),
    all: Effect.sync(() => {
      const held = new Set<string>()
      for (const digests of byTask.values())
        for (const digest of digests) held.add(digest)
      return held
    }),
  }
}

type HeldContent = ReturnType<typeof makeHeldContent>

export function fileDigestsOf(
  pages: ReadonlyArray<{
    readonly entries: ReadonlyArray<FolderLogicalMaterializationEntry>
  }>,
) {
  return pages.flatMap((page) =>
    page.entries.flatMap((entry) =>
      entry.kind === "file" ? [entry.contentDigest] : [],
    ),
  )
}

const ManifestRefSchema = Schema.Struct({
  kind: Schema.Literal("managed_file_tree_manifest"),
  manifestAddress: Schema.NonEmptyString,
})
const decodeManifestRef = Schema.decodeUnknownOption(ManifestRefSchema)
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayJsonValueSchema),
)

function manifestsIn(value: GatewayJsonValue, into: Set<string>): void {
  const ref = decodeManifestRef(value)
  if (ref._tag === "Some") {
    into.add(ref.value.manifestAddress)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) manifestsIn(item, into)
    return
  }
  if (value !== null && typeof value === "object")
    for (const item of Object.values(value)) manifestsIn(item, into)
}

export function diffArtifactIdsIn(changeSetJson: string) {
  const found = new Set<string>()
  const visit = (value: GatewayJsonValue): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (value === null || typeof value !== "object") return
    for (const [key, item] of Object.entries(value))
      if (key === "fullDiffArtifactId" && Predicate.isString(item))
        found.add(item)
      else visit(item)
  }
  const parsed = decodeJson(changeSetJson)
  if (parsed._tag === "Some") visit(parsed.value)
  return found
}

export function makeContentCollection(deps: {
  readonly objects: ObjectStoreServiceApi
  readonly trees: ManagedTrees
  readonly database: SqliteGatewayDatabaseService
  readonly gate: ContentGate
  readonly held: HeldContent
  readonly background: Scope.Scope
  readonly removing: <A, E, R>(
    removal: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly reclaimed: (reachable: ReadonlySet<string>) => Effect.Effect<void>
}) {
  const { db } = deps.database
  const sweeping = Semaphore.makeUnsafe(1)

  const markedSoFar = () => ({
    folded: new Set<string>(),
    walked: new Set<string>(),
    missing: new Set<string>(),
    reachable: new Set<string>(),
  })
  type Marked = ReturnType<typeof markedSoFar>

  const foldManifestRoots = (marked: Marked) =>
    Effect.gen(function* () {
      const fresh = new Set<string>()
      const fold = (json: string) => {
        if (marked.folded.has(json)) return
        marked.folded.add(json)
        const parsed = decodeJson(json)
        if (parsed._tag === "Some") manifestsIn(parsed.value, fresh)
      }
      for (const row of yield* db
        .select({ json: outerSpaceFolderVersions.providerRefJson })
        .from(outerSpaceFolderVersions)
        .all())
        fold(row.json)
      for (const row of yield* db
        .select({ json: outerSpaceFolderVersions.leadBundleJson })
        .from(outerSpaceFolderVersions)
        .where(isNotNull(outerSpaceFolderVersions.leadBundleJson))
        .all()) {
        if (row.json === null || marked.folded.has(row.json)) continue
        marked.folded.add(row.json)
        const parsed = decodeJson(row.json)
        if (
          parsed._tag === "Some" &&
          Predicate.isObject(parsed.value) &&
          typeof parsed.value["address"] === "string" &&
          parsed.value["address"].length > 0
        )
          marked.reachable.add(parsed.value["address"])
      }
      for (const row of yield* db
        .select({ json: outerFolderCommitOperations.operationJson })
        .from(outerFolderCommitOperations)
        .all())
        fold(row.json)
      return fresh
    })

  const markFrom = (marked: Marked, roots: ReadonlySet<string>) =>
    Effect.gen(function* () {
      let visits = 0
      const visit = (
        address: string,
      ): Effect.Effect<void, ObjectStoreError | SpaceFolderError> =>
        Effect.gen(function* () {
          if (marked.walked.has(address)) return
          visits += 1
          if (visits % VISITS_BETWEEN_YIELDS === 0) yield* Effect.yieldNow
          marked.reachable.add(address)
          const held = yield* deps.objects.has({
            namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
            contentAddress: address,
          })
          if (!held) {
            marked.missing.add(address)
            return
          }
          marked.missing.delete(address)
          marked.walked.add(address)
          for (const entry of (yield* deps.trees.read(address)).entries) {
            if (entry.kind === "file") marked.reachable.add(entry.blobAddress)
            if (entry.kind === "directory") yield* visit(entry.tree)
          }
        })
      for (const root of roots) yield* visit(root)
    })

  const removePiece = (
    marked: Marked,
    piece: ReadonlyArray<string>,
    keepWrittenSinceMs: number,
    round: number,
    holds: Holds,
  ): Effect.Effect<
    { readonly reclaimed: number; readonly holds: Holds },
    ObjectStoreError | SpaceFolderError | SqlError | EffectDrizzleQueryError
  > =>
    deps.gate
      .collecting(
        Effect.gen(function* () {
          const heldAt = yield* Clock.currentTimeMillis
          const held = Clock.currentTimeMillis.pipe(
            Effect.map((now) => withHold(holds, now - heldAt)),
          )
          const fresh = yield* foldManifestRoots(marked)
          if (fresh.size > 0 && round < MARK_ROUNDS_BEFORE_REMOVAL)
            return {
              kind: "unmarked" as const,
              fresh,
              holds: yield* held,
            }
          yield* markFrom(marked, fresh)
          if (marked.missing.size > 0)
            yield* markFrom(marked, new Set(marked.missing))
          for (const digest of yield* deps.held.all)
            marked.reachable.add(digest)
          const report = yield* deps.removing(
            deps.objects
              .collectGarbage({
                namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
                live: [],
                onlyContentAddresses: piece.filter(
                  (address) => !marked.reachable.has(address),
                ),
                keepWrittenSinceMs,
              })
              .pipe(
                Effect.tap((report) =>
                  report.reclaimed.length > 0
                    ? deps.reclaimed(marked.reachable)
                    : Effect.void,
                ),
              ),
          )
          if (report.reclaimed.length > 0)
            yield* db
              .delete(outerLeadContentHolders)
              .where(
                and(
                  inArray(outerLeadContentHolders.address, [
                    ...report.reclaimed,
                  ]),
                  notExists(
                    db
                      .select({ address: outerLeadContent.address })
                      .from(outerLeadContent)
                      .where(
                        eq(
                          outerLeadContent.address,
                          outerLeadContentHolders.address,
                        ),
                      ),
                  ),
                ),
              )
              .run()
          return {
            kind: "removed" as const,
            reclaimed: report.reclaimed.length,
            holds: yield* held,
          }
        }),
      )
      .pipe(
        Effect.flatMap((outcome) =>
          outcome.kind === "removed"
            ? Effect.succeed(outcome)
            : markFrom(marked, outcome.fresh).pipe(
                Effect.andThen(
                  removePiece(
                    marked,
                    piece,
                    keepWrittenSinceMs,
                    round + 1,
                    outcome.holds,
                  ),
                ),
              ),
        ),
      )

  const removeUnmarked = (
    marked: Marked,
    listed: ReadonlyArray<string>,
    keepWrittenSinceMs: number,
  ) =>
    Effect.gen(function* () {
      let reclaimed = 0
      let holds = NO_HOLDS
      for (const piece of inPieces(listed, OBJECTS_REMOVED_PER_HOLD)) {
        const removed = yield* removePiece(
          marked,
          piece,
          keepWrittenSinceMs,
          1,
          holds,
        )
        reclaimed += removed.reclaimed
        holds = removed.holds
      }
      return { reclaimed, holds }
    })

  const sweepFiles = Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const marked = markedSoFar()
    yield* markFrom(marked, yield* foldManifestRoots(marked))
    const keepWrittenSinceMs =
      startedAt - Duration.toMillis(CONTENT_COLLECTION_GRACE)
    const stored = yield* deps.objects.list({
      namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
    })
    const listed = yield* deps.objects.list({
      namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
      among: stored.filter((address) => !marked.reachable.has(address)),
      writtenBeforeMs: keepWrittenSinceMs,
    })
    const { reclaimed, holds } = yield* removeUnmarked(
      marked,
      listed,
      keepWrittenSinceMs,
    )
    const finished: ContentCollectionReport = {
      namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
      scanned: stored.length,
      reachable: marked.reachable.size,
      reclaimed,
      millis: (yield* Clock.currentTimeMillis) - startedAt,
      heldMillis: holds.millis,
      holds: holds.count,
      longestHoldMillis: holds.longest,
    }
    return finished
  })

  const stillReferenced = (artifactId: string) =>
    Effect.gen(function* () {
      const pattern = `%${artifactId}%`
      const item = yield* db
        .select({ id: outerFolderCommitOperationItems.itemId })
        .from(outerFolderCommitOperationItems)
        .where(like(outerFolderCommitOperationItems.changeSetJson, pattern))
        .limit(1)
        .get()
      return item !== undefined
    })

  const removeDiffPiece = (
    piece: ReadonlyArray<string>,
    keepWrittenSinceMs: number,
  ) =>
    deps.gate.collecting(
      Effect.gen(function* () {
        const heldAt = yield* Clock.currentTimeMillis
        const erased: Array<string> = []
        for (const artifactId of piece)
          if (!(yield* stillReferenced(artifactId))) erased.push(artifactId)
        const report = yield* deps.objects.collectGarbage({
          namespace: MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
          live: [],
          onlyContentAddresses: erased,
          keepWrittenSinceMs,
        })
        return {
          erased: erased.length,
          reclaimed: report.reclaimed.length,
          heldMillis: (yield* Clock.currentTimeMillis) - heldAt,
        }
      }),
    )

  const sweepDiffs = (artifactIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis
      const keepWrittenSinceMs =
        startedAt - Duration.toMillis(CONTENT_COLLECTION_GRACE)
      const held = new Set(
        yield* deps.objects.list({
          namespace: MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
        }),
      )
      const candidates = [...new Set(artifactIds)]
      let erased = 0
      let reclaimed = 0
      let holds = NO_HOLDS
      for (const piece of inPieces(
        candidates.filter((artifactId) => held.has(artifactId)),
        DIFFS_CHECKED_PER_HOLD,
      )) {
        const removed = yield* removeDiffPiece(piece, keepWrittenSinceMs)
        erased += removed.erased
        reclaimed += removed.reclaimed
        holds = withHold(holds, removed.heldMillis)
      }
      const finished: ContentCollectionReport = {
        namespace: MANAGED_FILE_TREE_DIFF_OBJECT_NAMESPACE,
        scanned: erased,
        reachable: candidates.length - erased,
        reclaimed,
        millis: (yield* Clock.currentTimeMillis) - startedAt,
        heldMillis: holds.millis,
        holds: holds.count,
        longestHoldMillis: holds.longest,
      }
      return finished
    })

  const logged = <E, R>(
    reason: string,
    sweep: Effect.Effect<ContentCollectionReport, E, R>,
  ) =>
    sweep.pipe(
      Effect.tap((report) =>
        Effect.logInfo(
          `Folder content no version references was collected (${reason}): ${report.reclaimed} of ${report.scanned} ${report.namespace} objects removed, ${report.reachable} reachable, in ${report.millis} ms, holding new writes for ${report.heldMillis} ms in ${report.holds} holds, the longest ${report.longestHoldMillis} ms.`,
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Folder content was not collected; the next collection tries again.",
              { reason, cause },
            ),
      ),
      Effect.asVoid,
    )

  const sweep = (reason: string) =>
    sweeping.withPermits(1)(logged(reason, sweepFiles))

  const erasures = {
    waiting: false,
    lastAskedAt: 0,
    erased: 0,
    erasedDiffs: new Set<string>(),
    again: 0,
    againDiffs: new Set<string>(),
  }

  const untilErasuresSettle: Effect.Effect<void> = Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => {
      const since = now - erasures.lastAskedAt
      return since >= Duration.toMillis(ERASURES_SETTLE)
        ? Effect.void
        : Effect.sleep(
            Duration.millis(Duration.toMillis(ERASURES_SETTLE) - since),
          ).pipe(Effect.andThen(Effect.suspend(() => untilErasuresSettle)))
    }),
  )

  const erasureReason = (erased: number, again: number) =>
    [
      ...(erased === 0
        ? []
        : [erased === 1 ? "erasure" : `${erased} erasures`]),
      ...(again === 0
        ? []
        : [again === 1 ? "erasure, again" : `${again} erasures, again`]),
    ].join(" and ")

  const erasurePass: Effect.Effect<void> = untilErasuresSettle.pipe(
    Effect.andThen(
      sweeping.withPermits(1)(
        Effect.suspend(() => {
          const erasedDiffs = [...erasures.erasedDiffs]
          const reason = erasureReason(erasures.erased, erasures.again)
          const later = erasures.erased > 0
          const diffArtifactIds = [
            ...new Set([...erasedDiffs, ...erasures.againDiffs]),
          ]
          erasures.waiting = false
          erasures.erased = 0
          erasures.erasedDiffs.clear()
          erasures.again = 0
          erasures.againDiffs.clear()
          return Effect.gen(function* () {
            if (diffArtifactIds.length > 0)
              yield* logged(reason, sweepDiffs(diffArtifactIds))
            yield* logged(reason, sweepFiles)
            return later ? Option.some(erasedDiffs) : Option.none()
          })
        }),
      ),
    ),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (erasedDiffs) =>
          Effect.sleep(CONTENT_COLLECTION_GRACE).pipe(
            Effect.andThen(
              Effect.suspend(() => askForErasurePass(erasedDiffs, "again")),
            ),
          ),
      }),
    ),
  )

  const askForErasurePass = (
    diffArtifactIds: ReadonlyArray<string>,
    round: "erased" | "again",
  ): Effect.Effect<void> =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        erasures.lastAskedAt = now
        const diffs =
          round === "erased" ? erasures.erasedDiffs : erasures.againDiffs
        if (round === "erased") erasures.erased += 1
        else erasures.again += 1
        for (const artifactId of diffArtifactIds) diffs.add(artifactId)
        if (erasures.waiting) return Effect.void
        erasures.waiting = true
        return erasurePass.pipe(Effect.forkIn(deps.background), Effect.asVoid)
      }),
    )

  const afterErasure: FolderContentCollectorApi["afterErasure"] = (erased) =>
    askForErasurePass(erased.diffArtifactIds, "erased")

  const start = sweep("schedule").pipe(
    Effect.delay(FIRST_SWEEP_AFTER_START),
    Effect.andThen(
      sweep("schedule").pipe(
        Effect.repeat(Schedule.spaced(SWEEP_EVERY)),
        Effect.delay(SWEEP_EVERY),
      ),
    ),
    Effect.forkIn(deps.background),
    Effect.asVoid,
  )

  return { afterErasure, start, sweep }
}
