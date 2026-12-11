import { withPluginLoadPolicy } from "@outer/authoring/plugin-load-policy"
import {
  readSourcePluginManifest,
  SOURCE_PLUGIN_MANIFEST,
  SourcePluginLoadError,
  stageSourcePluginFolder,
} from "@outer/authoring/source-plugin"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Predicate, Schema, Semaphore } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { sha256Hex } from "#outer/crypto/hash"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import {
  acquirePluginHost,
  pluginHostKey,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import {
  type PluginArtifact,
  PluginArtifactManifestSchema,
  PluginContributionsSchema,
  PluginIntegritySchema,
} from "#outer/plugins/artifact-schemas"

const SOURCE_PLUGIN_BUILD = "source" as const

const sourceCopyLock = Semaphore.makeUnsafe(1)
const loadingCopies = new Map<
  string,
  { readonly readers: number; readonly pruneWhenUnused: boolean }
>()

export class SourcePluginCopyMismatch extends Data.TaggedError(
  "SourcePluginCopyMismatch",
)<{
  readonly expected: string
  readonly actual: string
}> {}

type SourceFiles = Record<
  string,
  { readonly sha256: string; readonly bytes: number }
>

export function isSourceArtifact(artifact: Pick<PluginArtifact, "integrity">) {
  const build = artifact.integrity.build
  return (
    Predicate.isObject(build) &&
    Predicate.hasProperty(build, "target") &&
    build.target === SOURCE_PLUGIN_BUILD
  )
}

export function isSourcePluginFolder(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (
      yield* fileSystem
        .exists(path.join(root, "integrity.json"))
        .pipe(Effect.orElseSucceed(() => false))
    )
      return false
    return Option.isSome(yield* readSourcePluginManifest(root))
  })
}

export function sourcePluginFingerprint(files: SourceFiles) {
  return sha256Hex([
    canonicalJson({
      algorithm: "sha256",
      build: SOURCE_PLUGIN_BUILD,
      files: Object.fromEntries(
        Object.entries(files).sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        ),
      ),
    }),
  ])
}

export function sourcePluginFiles(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const realRoot = yield* fileSystem.realPath(root)
    const files: SourceFiles = {}
    let totalBytes = 0
    for (const entry of yield* fileSystem.readDirectory(realRoot, {
      recursive: true,
    })) {
      const absolute = path.join(realRoot, entry)
      const link = yield* fileSystem.readLink(absolute).pipe(Effect.option)
      if (Option.isSome(link)) {
        return yield* Effect.fail(
          new Error(`Source plugin folder must not contain symlinks: ${entry}`),
        )
      }
      const info = yield* fileSystem.stat(absolute)
      if (info.type !== "File") continue
      const realEntry = yield* fileSystem.realPath(absolute)
      if (
        realEntry !== realRoot &&
        !realEntry.startsWith(`${realRoot}${path.sep}`)
      ) {
        return yield* Effect.fail(
          new Error(`Source plugin file escapes its folder: ${entry}`),
        )
      }
      const bytes = yield* fileSystem.readFile(realEntry)
      files[entry.split(path.sep).join("/")] = {
        sha256: yield* sha256Hex([bytes]),
        bytes: bytes.byteLength,
      }
      totalBytes += bytes.byteLength
    }
    return { files, totalBytes }
  })
}

export function verifySourceArtifact(artifact: PluginArtifact) {
  return Effect.gen(function* () {
    const held = yield* sourcePluginFiles(artifact.rootPath)
    const expected = Object.keys(artifact.integrity.files).sort()
    const actual = Object.keys(held.files).sort()
    if (expected.join("\n") !== actual.join("\n"))
      return yield* Effect.fail(
        new Error("The plugin folder's files changed after it was read."),
      )
    for (const [relativePath, file] of Object.entries(held.files))
      if (artifact.integrity.files[relativePath]?.sha256 !== file.sha256)
        return yield* Effect.fail(
          new Error(`The plugin folder's ${relativePath} changed.`),
        )
    const fingerprint = yield* sourcePluginFingerprint(held.files)
    if (fingerprint !== artifact.integrity.artifactFingerprint)
      return yield* Effect.fail(
        new Error("The plugin folder's fingerprint does not match."),
      )
    return fingerprint
  })
}

function guardedLoad(input: { readonly root: string; readonly key: string }) {
  return Effect.gen(function* () {
    const path = yield* Path
    const manifest = yield* readSourcePluginManifest(input.root)
    const pluginId = Option.match(manifest, {
      onNone: () => `source:${input.key}`,
      onSome: (held) => held.name ?? `source:${input.key}`,
    })
    const target = { kind: "source" as const, root: input.root }
    const loaded = yield* withPluginLoadPolicy({
      markerPath: path.join(
        (yield* resolveOuterRuntimeRoots).dataRoot,
        "plugin-loads",
        `source-${input.key}.json`,
      ),
      pluginId,
      load: acquirePluginHost({
        key: pluginHostKey({ target, artifactFingerprint: input.key }),
        pluginId,
        target,
        placement: "own",
      }).pipe(
        Effect.mapError(
          (failure) =>
            new SourcePluginLoadError({
              file: failure.file ?? SOURCE_PLUGIN_MANIFEST,
              message: failure.message,
            }),
        ),
        Effect.flatMap((host) =>
          host.source === undefined
            ? Effect.fail(
                new SourcePluginLoadError({
                  file: SOURCE_PLUGIN_MANIFEST,
                  message: "The plugin's process loaded no plugin definition.",
                }),
              )
            : Effect.succeed({ target, source: host.source }),
        ),
      ),
    }).pipe(
      Effect.catchTag("PluginLoadSkipped", (cause) =>
        Effect.fail(
          new SourcePluginLoadError({
            file: SOURCE_PLUGIN_MANIFEST,
            message: cause.message,
          }),
        ),
      ),
    )
    return {
      ...loaded.value,
      entry: Option.match(manifest, {
        onNone: () => SOURCE_PLUGIN_MANIFEST,
        onSome: (held) => held.entry,
      }),
    }
  })
}

function stagedSourceCopy(input: {
  readonly root: string
  readonly fingerprint: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const stage = path.join(
      (yield* resolveOuterRuntimeRoots).dataRoot,
      "plugin-sources",
    )
    const target = path.join(stage, input.fingerprint)
    const holds = (candidate: string) =>
      sourcePluginFiles(candidate).pipe(
        Effect.flatMap((held) => sourcePluginFingerprint(held.files)),
        Effect.map((fingerprint) => fingerprint === input.fingerprint),
        Effect.orElseSucceed(() => false),
      )
    if (yield* fileSystem.exists(target)) {
      if (yield* holds(target)) return target
      yield* removeSealedTree(target)
    }
    yield* fileSystem.makeDirectory(stage, { recursive: true })
    const partial = yield* Effect.acquireRelease(
      fileSystem.makeTempDirectory({
        directory: stage,
        prefix: `${input.fingerprint}.partial-`,
      }),
      (partial) =>
        removeSealedTree(partial).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("A partial plugin artifact was not removed.", {
              cause,
            }),
          ),
        ),
    )
    yield* stageSourcePluginFolder({ from: input.root, to: partial })
    const copied = yield* holds(partial)
    const placed = copied
      ? yield* fileSystem.rename(partial, target).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : false
    if (!copied)
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: SOURCE_PLUGIN_MANIFEST,
          message: "The plugin's folder changed while Outer was reading it.",
        }),
      )
    if (!placed && !(yield* holds(target)))
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: SOURCE_PLUGIN_MANIFEST,
          message:
            "Outer could not keep a checked copy of the plugin's folder.",
        }),
      )
    return target
  }).pipe(Effect.scoped)
}

export function pruneSourcePluginCopies(fingerprints: ReadonlySet<string>) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const root = path.join(
      (yield* resolveOuterRuntimeRoots).dataRoot,
      "plugin-sources",
    )
    const entries = yield* fs
      .readDirectory(root)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const entry of entries) {
      const target = path.join(root, entry)
      if (/^[a-f0-9]{64}\.partial-[A-Za-z0-9]+$/u.test(entry)) {
        yield* removeSealedTree(target)
        continue
      }
      if (!/^[a-f0-9]{64}$/u.test(entry)) continue
      const loading = loadingCopies.get(target)
      if (loading !== undefined) {
        loadingCopies.set(target, {
          ...loading,
          pruneWhenUnused: !fingerprints.has(entry),
        })
        continue
      }
      if (!fingerprints.has(entry)) yield* removeSealedTree(target)
    }
  }).pipe(Semaphore.withPermit(sourceCopyLock))
}

export function readSourcePluginArtifact(
  root: string,
  options: { readonly expectedFingerprint?: string } = {},
) {
  return Effect.gen(function* () {
    const path = yield* Path
    const held = yield* sourcePluginFiles(root)
    const fingerprint = yield* sourcePluginFingerprint(held.files)
    if (
      options.expectedFingerprint !== undefined &&
      options.expectedFingerprint !== fingerprint
    )
      return yield* Effect.fail(
        new SourcePluginCopyMismatch({
          expected: options.expectedFingerprint,
          actual: fingerprint,
        }),
      )
    const staged = yield* Effect.acquireRelease(
      stagedSourceCopy({ root, fingerprint }).pipe(
        Effect.tap((target) =>
          Effect.sync(() => {
            loadingCopies.set(target, {
              readers: (loadingCopies.get(target)?.readers ?? 0) + 1,
              pruneWhenUnused: false,
            })
          }),
        ),
        Semaphore.withPermit(sourceCopyLock),
      ),
      (target) =>
        Effect.gen(function* () {
          const loading = loadingCopies.get(target)
          if (loading === undefined) return
          if (loading.readers > 1) {
            loadingCopies.set(target, {
              ...loading,
              readers: loading.readers - 1,
            })
            return
          }
          loadingCopies.delete(target)
          if (loading.pruneWhenUnused)
            yield* removeSealedTree(target).pipe(Effect.orDie)
        }).pipe(Semaphore.withPermit(sourceCopyLock)),
    )
    const loaded = yield* guardedLoad({
      root: staged,
      key: fingerprint,
    })
    const generated = loaded.source
    const raw = {
      manifest: JSON.stringify(generated.manifest),
      contributions: JSON.stringify(generated.contributions),
    }
    const integrityValue = {
      schemaVersion: 2,
      algorithm: "sha256",
      artifactFingerprint: fingerprint,
      files: held.files,
      totalBytes: held.totalBytes,
      manifestHash: yield* sha256Hex([raw.manifest]),
      contributionsHash: yield* sha256Hex([raw.contributions]),
      ...(generated.triggerSurface === undefined
        ? {}
        : { triggerSurface: generated.triggerSurface }),
      build: { target: SOURCE_PLUGIN_BUILD },
    }
    const invalid = (cause: Schema.SchemaError) =>
      new SourcePluginLoadError({
        file: loaded.entry,
        message: `${loaded.entry} defines a plugin Outer cannot read: ${cause.message.split("\n")[0] ?? cause.message}.`,
      })
    const artifact: PluginArtifact = {
      rootPath: path.resolve(root),
      manifest: yield* Schema.decodeUnknownEffect(PluginArtifactManifestSchema)(
        generated.manifest,
      ).pipe(Effect.mapError(invalid)),
      contributions: yield* Schema.decodeUnknownEffect(
        PluginContributionsSchema,
      )(generated.contributions).pipe(Effect.mapError(invalid)),
      integrity: yield* Schema.decodeUnknownEffect(PluginIntegritySchema)(
        integrityValue,
      ).pipe(Effect.mapError(invalid)),
      raw: { ...raw, integrity: JSON.stringify(integrityValue) },
    }
    return { artifact, target: loaded.target }
  }).pipe(Effect.scoped)
}
