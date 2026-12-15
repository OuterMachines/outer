import {
  makeHostProcessEnvironment,
  projectHostProcessEnvironment,
} from "@outer/process-environment/host"
import {
  Cause,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Schema,
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

const RUNTIME_RELEASES_KEPT = 3
const PLUGIN_VERSIONS_KEPT = 2
const STAGED_ENTRY =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\..+)?$/u
const CONTENT_DIGEST = /^[a-f0-9]{64}$/u
const COMPLETED_RELEASE = "desktop-development.complete"

const PreparedDistribution = Schema.fromJsonString(
  Schema.Struct({ marketplaceCatalog: Schema.NullOr(Schema.String) }),
)
const MarketplaceCatalog = Schema.fromJsonString(
  Schema.Struct({
    bundles: Schema.Array(Schema.Struct({ path: Schema.String })),
  }),
)
const PluginAuthorityReport = Schema.fromJsonString(
  Schema.Struct({
    artifacts: Schema.Array(Schema.Struct({ relativePath: Schema.String })),
  }),
)
const ArtifactIntegrity = Schema.fromJsonString(
  Schema.Struct({ artifactFingerprint: Schema.String }),
)

interface CacheEntry {
  readonly id: string
  readonly paths: ReadonlyArray<string>
  readonly modified: number
}

const runningProcesses = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const env = yield* makeHostProcessEnvironment({
    purpose: "artifact_builder",
    managedPlatform: process.env,
  }).pipe(Effect.flatMap(projectHostProcessEnvironment))
  const listing = yield* spawner.string(
    ChildProcess.make("ps", ["axwwe", "-o", "lstart=,command="], {
      env,
      extendEnv: false,
      stdin: "ignore",
    }),
  )
  const processes = listing.split("\n").flatMap((line) => {
    const startedAt = Date.parse(line.slice(0, 24))
    return Number.isNaN(startedAt) ? [] : [{ startedAt, line }]
  })
  if (processes.length === 0)
    return yield* Effect.fail(new Error("The running process list is empty."))
  return {
    names: (target: string) => listing.includes(target),
    startTimesNaming: (target: string) =>
      processes
        .filter((entry) => entry.line.includes(target))
        .map((entry) => entry.startedAt),
  }
})

const newestModification = (paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    let newest = 0
    for (const target of paths) {
      const info = yield* fs.stat(target).pipe(Effect.option)
      if (Option.isSome(info) && Option.isSome(info.value.mtime))
        newest = Math.max(newest, info.value.mtime.value.getTime())
    }
    return newest
  })

const cacheEntry = (id: string, paths: ReadonlyArray<string>) =>
  Effect.map(
    newestModification(paths),
    (modified): CacheEntry => ({ id, paths, modified }),
  )

const removeEntries = (
  description: string,
  entries: ReadonlyArray<ReadonlyArray<string>>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    let removed = 0
    for (const paths of entries) {
      let complete = true
      for (const target of paths) {
        const result = yield* fs
          .remove(target, { recursive: true, force: true })
          .pipe(Effect.result)
        if (result._tag === "Failure") {
          complete = false
          yield* Effect.logWarning(
            `Could not remove ${target}; it stays in the build cache.`,
            result.failure,
          )
        }
      }
      if (complete) removed += 1
    }
    if (removed > 0) yield* Effect.log(`Pruned ${removed} ${description}.`)
  })

const bestEffort =
  (description: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              `Skipped pruning ${description}; the build continues.`,
              Cause.squash(cause),
            ),
      ),
    )

export const pruneStagedDesktopBackends = (input: {
  readonly cacheRoot: string
  readonly current: string
  readonly previous: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const members = new Map<string, Array<string>>()
    for (const name of yield* fs.readDirectory(input.cacheRoot)) {
      const id = STAGED_ENTRY.exec(name)?.[1]
      if (id)
        members.set(id, [
          ...(members.get(id) ?? []),
          path.join(input.cacheRoot, name),
        ])
    }
    const others = (yield* Effect.forEach(
      [...members].filter(([id]) => id !== input.current),
      ([id, paths]) => cacheEntry(id, paths),
    )).sort((left, right) => right.modified - left.modified)
    const previous =
      others.find((entry) => entry.id === input.previous) ?? others[0]
    if (!previous) return
    const running = yield* runningProcesses
    yield* removeEntries(
      `older staged desktop backends from ${input.cacheRoot}`,
      others
        .filter(
          (entry) =>
            entry.modified < previous.modified &&
            !entry.paths.some((target) => running.names(target)),
        )
        .map((entry) => entry.paths),
    )
  }).pipe(bestEffort("staged desktop backends"))

const processLives = (pid: number) =>
  Effect.try({
    try: () => process.kill(pid, 0),
    catch: (error) => error,
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.succeed(
        Predicate.hasProperty(error, "code") && error.code === "EPERM",
      ),
    ),
  )

const liveHolds = (release: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const holders = path.join(release, "holders")
    const held = new Set<string>()
    let unnamed = false
    if (!(yield* fs.exists(holders))) return { held, unnamed }
    for (const name of yield* fs.readDirectory(holders)) {
      const holder = path.join(holders, name)
      const pid = Number.parseInt(name, 10)
      if (!Number.isInteger(pid) || pid <= 0 || !(yield* processLives(pid))) {
        yield* fs.remove(holder, { force: true })
        continue
      }
      const directory = (yield* fs
        .readFileString(holder)
        .pipe(Effect.orElseSucceed(() => ""))).trim()
      if (STAGED_ENTRY.exec(directory)?.[1] === directory) held.add(directory)
      else unnamed = true
    }
    return { held, unnamed }
  })

const releaseBuilds = (release: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const builds = new Map<string, Array<string>>()
    for (const name of yield* fs.readDirectory(release)) {
      const id = STAGED_ENTRY.exec(name)?.[1]
      if (id)
        builds.set(id, [...(builds.get(id) ?? []), path.join(release, name)])
    }
    return builds
  })

const completedBuild = (release: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(path.join(release, COMPLETED_RELEASE)).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => null),
    )
  })

const supersededBuilds = (
  release: string,
  running: Effect.Success<typeof runningProcesses>,
) =>
  Effect.gen(function* () {
    const builds = yield* releaseBuilds(release)
    if (builds.size === 0) return []
    const completed = yield* completedBuild(release)
    const holds = yield* liveHolds(release)
    if (holds.unnamed) return []
    return [...builds]
      .filter(
        ([id, paths]) =>
          id !== completed &&
          !holds.held.has(id) &&
          !paths.some((target) => running.names(target)),
      )
      .map(([, paths]) => paths)
  })

export const pruneDevelopmentRuntimeReleases = (input: {
  readonly cacheRoot: string
  readonly current: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const releases = (yield* Effect.forEach(
      (yield* fs.readDirectory(input.cacheRoot)).filter((name) =>
        CONTENT_DIGEST.test(name),
      ),
      (id) =>
        Effect.map(
          newestModification([
            path.join(input.cacheRoot, id),
            path.join(input.cacheRoot, id, COMPLETED_RELEASE),
          ]),
          (modified): CacheEntry => ({
            id,
            paths: [path.join(input.cacheRoot, id)],
            modified,
          }),
        ),
    )).sort((left, right) => right.modified - left.modified)
    const running = yield* runningProcesses
    const older = releases
      .slice(RUNTIME_RELEASES_KEPT)
      .filter(
        (release) =>
          release.id !== input.current &&
          !release.paths.some((target) => running.names(target)),
      )
    const held = yield* Effect.forEach(older, (release) =>
      Effect.map(Effect.forEach(release.paths, liveHolds), (holds) =>
        holds.some((hold) => hold.held.size > 0 || hold.unnamed),
      ),
    )
    const removed = older.filter((_, index) => !held[index])
    yield* removeEntries(
      `older development Gateway releases from ${input.cacheRoot}`,
      removed.map((release) => release.paths),
    )
    const kept = releases.filter((release) => !removed.includes(release))
    yield* removeEntries(
      `superseded builds of development Gateway releases from ${input.cacheRoot}`,
      (yield* Effect.forEach(kept, (release) =>
        Effect.forEach(release.paths, (target) =>
          supersededBuilds(target, running),
        ),
      )).flat(2),
    )
  }).pipe(bestEffort("development Gateway releases"))

const referencedPluginVersions = (workspaceRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const cache = path.join(workspaceRoot, ".cache", "outer")
    const referenced = new Set<string>()
    const products = path.join(cache, "prepared-products")
    if (yield* fs.exists(products)) {
      for (const relative of yield* fs.readDirectory(products, {
        recursive: true,
      })) {
        if (path.basename(relative) !== "distribution.json") continue
        const document = yield* fs
          .readFileString(path.join(products, relative))
          .pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(PreparedDistribution)),
          )
        if (document.marketplaceCatalog === null) continue
        const catalog = yield* fs
          .readFileString(
            path.resolve(workspaceRoot, document.marketplaceCatalog),
          )
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(MarketplaceCatalog)))
        for (const bundle of catalog.bundles)
          referenced.add(path.resolve(workspaceRoot, bundle.path))
      }
    }
    for (const builds of [
      "desktop-staged-backend",
      "desktop-runtime-releases",
    ]) {
      const root = path.join(cache, builds)
      if (!(yield* fs.exists(root))) continue
      for (const group of yield* fs.readDirectory(root)) {
        const directory = path.join(root, group)
        if ((yield* fs.stat(directory)).type !== "Directory") continue
        for (const name of yield* fs.readDirectory(directory)) {
          if (!name.endsWith(".prepared-product-plugins.json")) continue
          const report = yield* fs
            .readFileString(path.join(directory, name))
            .pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(PluginAuthorityReport)),
            )
          for (const artifact of report.artifacts)
            referenced.add(path.resolve(workspaceRoot, artifact.relativePath))
        }
      }
    }
    return referenced
  })

const artifactFingerprint = (versionRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const integrity = yield* fs
      .readFileString(path.join(versionRoot, "integrity.json"))
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(ArtifactIntegrity)))
    return integrity.artifactFingerprint
  })

export const prunePreparedPluginVersions = (input: {
  readonly workspaceRoot: string
  readonly outputDirectory: string
  readonly sourceMapsDirectory: string
  readonly current: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const versions = (yield* Effect.forEach(
      (yield* fs.readDirectory(input.outputDirectory)).filter((name) =>
        CONTENT_DIGEST.test(name),
      ),
      (id) => cacheEntry(id, [path.join(input.outputDirectory, id)]),
    )).sort((left, right) => right.modified - left.modified)
    if (versions.length <= PLUGIN_VERSIONS_KEPT) return
    const referenced = yield* referencedPluginVersions(input.workspaceRoot)
    const running = yield* runningProcesses
    const kept = new Set([
      input.current,
      ...versions.slice(0, PLUGIN_VERSIONS_KEPT).map((version) => version.id),
      ...running
        .startTimesNaming(
          `${path.join(input.workspaceRoot, ".cache", "outer")}${path.sep}`,
        )
        .flatMap(
          (startedAt) =>
            versions.find((version) => version.modified <= startedAt)?.id ?? [],
        ),
    ])
    const removed = versions.filter(
      (version) =>
        !kept.has(version.id) &&
        !version.paths.some(
          (target) => referenced.has(target) || running.names(target),
        ),
    )
    if (removed.length === 0) return
    const versionRoot = (version: CacheEntry) =>
      path.join(input.outputDirectory, version.id)
    const retainedFingerprints = new Set(
      yield* Effect.forEach(
        versions.filter((version) => !removed.includes(version)),
        (version) => artifactFingerprint(versionRoot(version)),
      ),
    )
    const removedFingerprints = yield* Effect.forEach(removed, (version) =>
      artifactFingerprint(versionRoot(version)).pipe(
        Effect.option,
        Effect.map(Option.toArray),
      ),
    )
    yield* removeEntries(
      `older prepared versions of ${path.relative(input.workspaceRoot, input.outputDirectory)}`,
      removed.map((version) => version.paths),
    )
    yield* removeEntries(
      "plugin source maps of pruned versions",
      [...new Set(removedFingerprints.flat())]
        .filter((fingerprint) => !retainedFingerprints.has(fingerprint))
        .map((fingerprint) => [
          path.join(input.sourceMapsDirectory, fingerprint),
        ]),
    )
  }).pipe(bestEffort("prepared plugin versions"))
