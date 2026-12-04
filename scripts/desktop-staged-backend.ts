import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { pruneStagedDesktopBackends } from "#outer-build-cache-pruning"
import { commandText, runBuildCommand } from "#outer-workspace-dependency-build"
import {
  gatewayExecutableTargetFor,
  verifyGatewayExecutableReleaseTarget,
} from "#outer-gateway-executable-release"
import * as Crypto from "@outer/utils/crypto"

const Selection = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal("outer.desktop-staged-backend.v1"),
    directory: Schema.NonEmptyString,
    commit: Schema.NonEmptyString,
    dirty: Schema.Boolean,
    fingerprint: Schema.NonEmptyString,
  }),
)

const checkoutIdentity = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const [commit, diff, untracked] = yield* Effect.all(
      [
        commandText(repoRoot, "git", ["rev-parse", "HEAD"]),
        commandText(repoRoot, "git", ["diff", "--binary", "HEAD", "--"]),
        commandText(repoRoot, "git", [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z",
        ]),
      ],
      { concurrency: "unbounded" },
    )
    const hasher = new Bun.CryptoHasher("sha256")
    hasher.update(commit).update(diff).update(Bun.version)
    for (const file of untracked.split("\0").filter(Boolean).sort()) {
      hasher.update(file).update(yield* fs.readFile(path.join(repoRoot, file)))
    }
    return {
      commit: commit.trim(),
      dirty: diff.length > 0 || untracked.length > 0,
      fingerprint: hasher.digest("hex"),
    }
  })

export const selectStagedDesktopBackend = <A, E, R>(input: {
  cacheRoot: string
  rebuild: boolean
  source: { commit: string; dirty: boolean; fingerprint: string }
  build: (releaseRoot: string) => Effect.Effect<void, E, R>
  verify: (releaseRoot: string) => Effect.Effect<A, E, R>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const selectionFile = path.join(input.cacheRoot, "current.json")
    const readSelection = fs
      .readFileString(selectionFile)
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Selection)),
        Effect.option,
      )
    if (!input.rebuild) {
      const decoded = yield* readSelection
      if (decoded._tag === "Some") {
        const selection = decoded.value
        if (
          /^[0-9a-f-]{36}$/.test(selection.directory) &&
          selection.fingerprint === input.source.fingerprint
        ) {
          const verified = yield* input
            .verify(path.join(input.cacheRoot, selection.directory))
            .pipe(Effect.option)
          if (verified._tag === "Some") return verified.value
        }
      }
    }
    yield* fs.makeDirectory(input.cacheRoot, { recursive: true })
    const directory = yield* Crypto.Crypto.use((crypto) => crypto.randomUUIDv4)
    const releaseRoot = path.join(input.cacheRoot, directory)
    yield* input.build(releaseRoot)
    const verified = yield* input.verify(releaseRoot)
    const temporary = path.join(input.cacheRoot, `${directory}.json`)
    yield* fs.writeFileString(
      temporary,
      yield* Schema.encodeEffect(Selection)({
        schemaVersion: "outer.desktop-staged-backend.v1",
        directory,
        ...input.source,
      }),
    )
    const previous = yield* readSelection
    yield* fs.rename(temporary, selectionFile)
    yield* pruneStagedDesktopBackends({
      cacheRoot: input.cacheRoot,
      current: directory,
      previous: Option.getOrUndefined(
        Option.map(previous, (selection) => selection.directory),
      ),
    })
    return verified
  })

export const prepareStagedDesktopBackend = (input: {
  repoRoot: string
  rebuild?: boolean
  releaseRootOverride?: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const target = yield* Effect.try(() =>
      gatewayExecutableTargetFor({
        platform: process.platform,
        arch: process.arch,
      }),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.NonEmptyString)))
    const verify = (releaseRoot: string) =>
      Effect.try(() =>
        verifyGatewayExecutableReleaseTarget({ releaseRoot, target }),
      ).pipe(
        Effect.mapError(
          () =>
            new Error(
              "Staged backend verification failed; run bun run dev:desktop:rebuild",
            ),
        ),
      )
    const source = yield* checkoutIdentity(input.repoRoot)
    if (input.releaseRootOverride?.trim()) {
      if (input.rebuild)
        return yield* Effect.fail(
          new Error(
            "Unset OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT before rebuilding the default staged backend.",
          ),
        )
      const release = yield* verify(
        path.resolve(input.releaseRootOverride.trim()),
      )
      if (release.catalog.sourceRevision !== source.commit || source.dirty)
        return yield* Effect.fail(
          new Error(
            "Override does not match this checkout; unset OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT and rerun bun run dev:desktop",
          ),
        )
      return release
    }
    const runtimeTargets = [
      ...new Set([
        target,
        `bun-linux-${process.arch}`,
        `bun-linux-${process.arch}-musl`,
      ]),
    ]
    return yield* selectStagedDesktopBackend({
      cacheRoot: path.join(
        input.repoRoot,
        ".cache",
        "outer",
        "desktop-staged-backend",
        target,
      ),
      rebuild: input.rebuild ?? false,
      source,
      verify,
      build: (releaseRoot) =>
        Effect.gen(function* () {
          yield* Effect.log(
            `Building the staged desktop backend from ${source.commit.slice(0, 10)} (dirty=${source.dirty}).`,
          )
          yield* runBuildCommand({
            name: "Staged backend build",
            recoveryCommand: "bun run dev:desktop:rebuild",
            repoRoot: input.repoRoot,
            args: [
              path.join(
                input.repoRoot,
                "products/outer/scripts/build-runtime-executable.mjs",
              ),
              "--targets",
              target,
              "--runtime-targets",
              runtimeTargets.join(","),
              "--bundle-optional-plugins",
              "--output-root",
              releaseRoot,
            ],
          })
          const after = yield* checkoutIdentity(input.repoRoot)
          if (after.fingerprint !== source.fingerprint)
            yield* Effect.fail(
              new Error(
                "Checkout changed during backend build; rerun bun run dev:desktop:rebuild",
              ),
            )
        }),
    })
  })
