import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  type Scope,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  removeSealedTree,
  removeSealedTreeAtLowPriority,
} from "#outer/folders/current-tree-files"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { moveIntoPlace } from "#outer/folders/staging-folders"
import * as Crypto from "@outer/utils/crypto"

export const SERVED_VIEW_GRACE = Duration.seconds(10)
const REMOVAL_AT_SHUTDOWN = Duration.seconds(2)
const QUIET_BEFORE_COLLECTION_MILLIS = 3000
const WRITE_RATE_WINDOW = Duration.minutes(1)
export const TREES_FOLDER = ".trees"

export type ProviderActivity = {
  running: number
  lastEnded: number
}

export type TreesInUse = Effect.Effect<ReadonlyArray<string>>

type ViewRelease = {
  readonly paths: ReadonlyArray<string> | "all"
  readonly next: Deferred.Deferred<ViewRelease>
}

export type ViewReleases = { current: Deferred.Deferred<ViewRelease> }

export function makeViewReleases(): ViewReleases {
  return { current: Deferred.makeUnsafe<ViewRelease>() }
}

export function viewsReleased(
  releases: ViewReleases,
  paths: ReadonlyArray<string> | "all" = "all",
) {
  const fired = releases.current
  const next = Deferred.makeUnsafe<ViewRelease>()
  releases.current = next
  Deferred.doneUnsafe(fired, Effect.succeed({ paths, next }))
}

export function releasedFromNow(
  releases: ReadonlyArray<ViewReleases>,
  concerns: (path: string) => boolean,
): Effect.Effect<void> {
  const follow = (
    waiting: Deferred.Deferred<ViewRelease>,
  ): Effect.Effect<void> =>
    Deferred.await(waiting).pipe(
      Effect.flatMap((release) =>
        release.paths === "all" || release.paths.some(concerns)
          ? Effect.void
          : follow(release.next),
      ),
    )
  const waiting = releases.map((release) => follow(release.current))
  return waiting.length === 0
    ? Effect.never
    : Effect.raceAll(waiting).pipe(Effect.asVoid)
}

type CollectingState = { again: boolean; readonly asked: ViewReleases }

export type VersionTreeKeeping = {
  readonly permits: ReturnType<typeof makeKeyedPermits>
  readonly served: Map<string, number>
  readonly reading: Map<string, number>
  readonly holders: Array<TreesInUse>
  readonly releases: Array<ViewReleases>
  readonly heldAtLastPass: Set<string>
  readonly collecting: Map<string, CollectingState>
  readonly unpublished: Set<string>
  readonly removing: Set<string>
  readonly written: Map<string, WrittenVersions>
}

type WrittenVersions = { count: number }

export function makeVersionTreeKeeping(): VersionTreeKeeping {
  return {
    permits: makeKeyedPermits(),
    served: new Map(),
    reading: new Map(),
    holders: [],
    releases: [makeViewReleases()],
    heldAtLastPass: new Set(),
    collecting: new Map(),
    unpublished: new Set(),
    removing: new Set(),
    written: new Map(),
  }
}

export function wroteTree(
  keeping: VersionTreeKeeping,
  directory: string,
  background: Scope.Scope,
) {
  return Effect.suspend(() => {
    const held = keeping.written.get(directory)
    if (held !== undefined) {
      held.count += 1
      return Effect.void
    }
    const window: WrittenVersions = { count: 1 }
    keeping.written.set(directory, window)
    return Effect.sleep(WRITE_RATE_WINDOW).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          keeping.written.delete(directory)
          return Effect.logInfo(
            `Put ${window.count} ${window.count === 1 ? "version" : "versions"} of a folder on disk in the last minute.`,
            { directory, versionsPerMinute: window.count },
          )
        }),
      ),
      Effect.forkIn(background),
      Effect.asVoid,
    )
  })
}

export function readingTree(keeping: VersionTreeKeeping, tree: string) {
  keeping.reading.set(tree, (keeping.reading.get(tree) ?? 0) + 1)
}

export function readTree(keeping: VersionTreeKeeping, tree: string) {
  const left = (keeping.reading.get(tree) ?? 1) - 1
  if (left > 0) {
    keeping.reading.set(tree, left)
    return
  }
  keeping.reading.delete(tree)
  if (!keeping.heldAtLastPass.delete(tree)) return
  for (const releases of keeping.releases) viewsReleased(releases, [tree])
}

export function placedTree(tree: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const linked = yield* fileSystem.readLink(tree).pipe(Effect.option)
    return Option.isSome(linked)
      ? path.resolve(path.dirname(tree), linked.value)
      : tree
  })
}

export function newTreePlace(directory: string, crypto: Crypto.Crypto) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const trees = path.join(directory, TREES_FOLDER)
    yield* fileSystem.makeDirectory(trees, { recursive: true })
    return path.join(trees, yield* crypto.randomUUIDv4)
  })
}

export function publishTree(built: string, target: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const relative = path.relative(path.dirname(target), built)
    for (const retry of [false, true]) {
      const linked = yield* fileSystem.symlink(relative, target).pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          retry ? Effect.fail(cause) : Effect.succeed(false),
        ),
      )
      if (linked) return true
      if (yield* fileSystem.exists(target)) return false
      yield* fileSystem.remove(target, { force: true })
    }
    return false
  })
}

type VersionTreeCollection = {
  readonly background: Scope.Scope
  readonly keeping: VersionTreeKeeping
  readonly activity: ProviderActivity
  readonly digestCrypto: Crypto.Crypto
  readonly stagingFolder: string
  readonly directory: string
  readonly kept: () => ReadonlySet<string>
}

export function removedWithinShutdown(trees: ReadonlyArray<string>) {
  return Effect.forEach(trees, (tree) => removeSealedTree(tree), {
    discard: true,
  }).pipe(
    Effect.interruptible,
    Effect.timeout(REMOVAL_AT_SHUTDOWN),
    Effect.ignore,
  )
}

export function untilQuiet(activity: ProviderActivity) {
  return Effect.gen(function* () {
    while (true) {
      const since = (yield* Clock.currentTimeMillis) - activity.lastEnded
      if (activity.running === 0 && since >= QUIET_BEFORE_COLLECTION_MILLIS)
        return
      yield* Effect.sleep(
        Duration.millis(Math.max(QUIET_BEFORE_COLLECTION_MILLIS - since, 250)),
      )
    }
  })
}

function heldTrees(keeping: VersionTreeKeeping) {
  return Effect.forEach(keeping.holders, (holder) => holder).pipe(
    Effect.map((lists) => new Set(lists.flat())),
  )
}

function collectionPass(input: VersionTreeCollection) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const { keeping } = input
    const graceMillis = Duration.toMillis(SERVED_VIEW_GRACE)
    yield* untilQuiet(input.activity)
    const taken = yield* keeping.permits.withPermit(
      input.directory,
      Effect.gen(function* () {
        for (const tree of keeping.heldAtLastPass)
          if (tree.startsWith(input.directory))
            keeping.heldAtLastPass.delete(tree)
        const names = yield* fileSystem
          .readDirectory(input.directory)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const now = yield* Clock.currentTimeMillis
        const kept = input.kept()
        const held = yield* heldTrees(keeping)
        const moved: Array<string> = []
        let soonest: number | undefined
        let holding = false
        const lookAgainIn = (millis: number) => {
          soonest = soonest === undefined ? millis : Math.min(soonest, millis)
        }
        const placements = new Map<string, string>()
        for (const name of names)
          if (name !== TREES_FOLDER) {
            const tree = path.join(input.directory, name)
            placements.set(tree, yield* placedTree(tree))
          }
        const placed = new Set(placements.values())
        const inUse = (tree: string, place: string) =>
          held.has(tree) ||
          held.has(place) ||
          (keeping.reading.get(tree) ?? 0) > 0 ||
          (keeping.reading.get(place) ?? 0) > 0
        if (input.activity.running === 0) {
          const folderPath = path.join(input.directory, TREES_FOLDER)
          for (const name of yield* fileSystem
            .readDirectory(folderPath)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
            const tree = path.join(folderPath, name)
            if (
              placed.has(tree) ||
              keeping.unpublished.has(tree) ||
              keeping.removing.has(tree) ||
              inUse(tree, tree)
            )
              continue
            moved.push(tree)
          }
        }
        for (const [tree, place] of placements) {
          if (kept.has(tree)) continue
          if (inUse(tree, place)) {
            holding = true
            keeping.heldAtLastPass.add(tree)
            keeping.heldAtLastPass.add(place)
            continue
          }
          const servedAt = keeping.served.get(tree)
          const graceLeft =
            servedAt === undefined ? 0 : servedAt + graceMillis - now
          if (graceLeft > 0) {
            lookAgainIn(graceLeft)
            continue
          }
          if (input.activity.running > 0) {
            lookAgainIn(QUIET_BEFORE_COLLECTION_MILLIS)
            continue
          }
          if (place !== tree) {
            const unlinked = yield* fileSystem.remove(tree).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
            if (!unlinked) continue
            keeping.served.delete(tree)
            moved.push(place)
            continue
          }
          const aside = path.join(
            input.stagingFolder,
            `collected-${yield* input.digestCrypto.randomUUIDv4}`,
          )
          const out = yield* moveIntoPlace(tree, aside).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )
          if (!out) continue
          keeping.served.delete(tree)
          moved.push(aside)
        }
        for (const tree of moved) keeping.removing.add(tree)
        return { moved, soonest, holding }
      }),
    )
    const left = new Set(taken.moved)
    yield* Effect.forEach(
      taken.moved,
      (aside) =>
        removeSealedTreeAtLowPriority(aside).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A version of a folder taken off disk could not be deleted from the staging folder.",
                  { aside, cause },
                ),
          ),
          Effect.tap(() =>
            Effect.sync(() => {
              left.delete(aside)
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              keeping.removing.delete(aside)
            }),
          ),
        ),
      { discard: true },
    ).pipe(
      Effect.andThen(
        taken.moved.length === 0
          ? Effect.void
          : Effect.logDebug(
              `Removed ${taken.moved.length} versions of a folder kept on disk that no Task uses and that are not the newest.`,
              { directory: input.directory },
            ),
      ),
      Effect.onInterrupt(() => removedWithinShutdown([...left])),
      Effect.forkIn(input.background),
    )
    return { soonest: taken.soonest, held: taken.holding }
  })
}

export function collectVersionTrees(
  input: VersionTreeCollection,
): Effect.Effect<void, never, FileSystem | Path> {
  return Effect.suspend(() => {
    const running = input.keeping.collecting.get(input.directory)
    if (running !== undefined) {
      running.again = true
      viewsReleased(running.asked)
      return Effect.void
    }
    const state: CollectingState = { again: false, asked: makeViewReleases() }
    input.keeping.collecting.set(input.directory, state)
    return Effect.gen(function* () {
      while (true) {
        state.again = false
        const released = releasedFromNow(
          [state.asked, ...input.keeping.releases],
          (path) => path.startsWith(input.directory),
        )
        const pass = yield* collectionPass(input)
        if (pass.soonest !== undefined)
          yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(pass.soonest)),
            released,
          )
        else if (pass.held && !state.again) yield* released
        else if (!state.again) return
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Old versions of a folder kept on disk were not removed; the next version tries again.",
              { directory: input.directory, cause },
            ),
      ),
      Effect.ensuring(
        Effect.sync(() => input.keeping.collecting.delete(input.directory)),
      ),
      Effect.forkIn(input.background),
      Effect.asVoid,
    )
  })
}
