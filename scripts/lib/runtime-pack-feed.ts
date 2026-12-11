import {
  APPLE_MACOS_RUNTIME_PACK_VERSION,
  APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION,
} from "#outer-apple-virtualization-runtime-pack"
import { LOCAL_RELEASE_KEEP_COUNT } from "#outer-local-releases"
import {
  FIRECRACKER_FEED_MANIFEST,
  firecrackerBrokerProtocol,
  packageVersion,
  RUNTIME_PACK_PROVISIONS_FILE,
  RUNTIME_PACKS_FOLDER,
} from "#outer-local-release-build"
import { commandText } from "#outer-workspace-dependency-build"
import { spawnSync } from "node:child_process"
import { Effect, FileSystem, Option, Path, Schema, Stream } from "effect"

export const RUNTIME_PACK_BUILDS_FILE = "builds.json"
export const RUNTIME_PACK_INPUTS_FILE = "inputs.json"
export const RUNTIME_PACK_OBJECTS_FOLDER = "objects"
const RUNTIME_PACK_OBJECTS_INDEX_FILE = "index.json"

const RUNTIME_PACK_INPUTS_SCHEMA_VERSION =
  "outer.release-local-runtime-pack-inputs.v1"
const APPLE_VIRTUALIZATION_PLUGIN =
  "capabilities/plugins/place-apple-virtualization"
const APPLE_MACOS_PLUGIN = "capabilities/plugins/place-apple-macos"
const FIRECRACKER_PLUGIN = "capabilities/plugins/place-firecracker"
const FIRECRACKER_SHARED_DEBIAN_INDEX =
  "packages/visor/src/apple/linux-template/debian.ts"
const FIRECRACKER_VISOR_SOURCE = "packages/visor/src/firecracker"
const RELEASE_SCRIPT_INPUTS = [
  "patches",
  "scripts/lib",
  "scripts/release-local-plugins.ts",
  "products/desktop/src/shared/local-update-feed.ts",
] as const
const VM_NETWORK_BUILD_INPUTS = [
  "packages/visor/network",
  "packages/visor/scripts/build-network.ts",
  "packages/visor/src/network",
] as const
const APPLE_PACK_BUILD_INPUTS = [
  "packages/services/src/runtime-executable/runtime-pack-provision.ts",
  ...VM_NETWORK_BUILD_INPUTS,
  "scripts/release-local-plugins.ts",
] as const
const APPLE_LINUX_IMAGE_INPUTS = [
  "packages/services/src/place/vm-base-tools.ts",
  "packages/gate/src/contracts/runtime-pack-supply-target.ts",
] as const
const APPLE_VIRTUALIZATION_PACK_ENTRYPOINTS = [
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/runtime-pack-installer.ts`,
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/build-linux-guest-template.ts`,
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/build-runtime-pack-archive.ts`,
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/fetch-linux-build-inputs.ts`,
] as const
const APPLE_LINUX_TEMPLATE_ENTRYPOINTS = [
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/build-linux-guest-template.ts`,
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/fetch-linux-build-inputs.ts`,
] as const
const FIRECRACKER_IMAGE_ENTRYPOINTS = [
  `${FIRECRACKER_PLUGIN}/scripts/build-managed-guest-image.ts`,
  `${FIRECRACKER_PLUGIN}/scripts/fetch-managed-guest-inputs.ts`,
] as const
const APPLE_MACOS_TOOLS_PACK_ENTRYPOINTS = [
  `${APPLE_VIRTUALIZATION_PLUGIN}/scripts/runtime-pack-installer.ts`,
  `${APPLE_MACOS_PLUGIN}/scripts/build-tools-archive.ts`,
] as const
const VISOR_APPLE_HELPER_INPUTS = [
  "packages/visor/apple",
  "packages/visor/package.json",
] as const
const VISOR_SOURCES = "packages/visor/src"
const WORKSPACE_PACKAGES = "packages"
const FIRECRACKER_WORKER_ENTRYPOINTS = [
  `${FIRECRACKER_PLUGIN}/scripts/privileged-broker-worker.ts`,
] as const
const FIRECRACKER_PACK_INPUTS = [
  ...VM_NETWORK_BUILD_INPUTS,
  "packages/visor/firecracker/broker",
  "packages/visor/scripts/build-firecracker-broker.ts",
  "packages/visor/package.json",
  ...RELEASE_SCRIPT_INPUTS,
] as const

export type PublishedPackFile = {
  readonly path: string
  readonly sha256: string
}

export type AppleLinuxTemplate = {
  readonly key: string
  readonly files: ReadonlyArray<PublishedPackFile>
}

export type ApplePack = {
  readonly file: string
  readonly provision: unknown
  readonly template?: AppleLinuxTemplate | undefined
}

export type RuntimePackDecision<A> =
  | { readonly reason: string }
  | { readonly reuse: A }

export const rebuildRuntimePack = (
  reason: string,
): RuntimePackDecision<never> => ({ reason })

const reuseRuntimePack = <A>(reuse: A): RuntimePackDecision<A> => ({ reuse })

export type FirecrackerFile = {
  readonly role: string
  readonly name: string
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export type FirecrackerImage = {
  readonly key: string
  readonly files: ReadonlyArray<FirecrackerFile>
}

export type FirecrackerPack = {
  readonly key: string
  readonly files: ReadonlyArray<string>
  readonly images?: Readonly<Record<string, FirecrackerImage>> | undefined
}

export type RuntimePackInputKeys = {
  readonly appleVirtualization: string
  readonly appleMacosTools: string
  readonly firecracker: string
  readonly imageSources: {
    readonly appleLinuxTemplate: string
    readonly firecrackerImage: string
  }
}

const PackFileSchema = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  bytes: Schema.Number,
})
const PackProvisionSchema = Schema.StructWithRest(
  Schema.Struct({
    managedTargets: Schema.Array(
      Schema.StructWithRest(
        Schema.Struct({
          source: Schema.StructWithRest(Schema.Struct({ url: Schema.String }), [
            Schema.Record(Schema.String, Schema.Unknown),
          ]),
          files: Schema.Array(
            Schema.StructWithRest(PackFileSchema, [
              Schema.Record(Schema.String, Schema.Unknown),
            ]),
          ),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)
const FileObjectSchema = Schema.Struct({
  object: Schema.String,
  bytes: Schema.Number,
  sha256: Schema.String,
})
const ObjectsIndexSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, FileObjectSchema),
)

const RuntimePackBuildsSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      version: Schema.String,
      files: Schema.Array(Schema.String),
    }),
  ),
)
const PublishedPackFileSchema = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
})
const FirecrackerFileSchema = Schema.Struct({
  role: Schema.String,
  name: Schema.String,
  path: Schema.String,
  sha256: Schema.String,
  bytes: Schema.Number,
})
const RuntimePackInputsSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(RUNTIME_PACK_INPUTS_SCHEMA_VERSION),
    appleVirtualization: Schema.optional(
      Schema.Struct({
        key: Schema.String,
        file: Schema.String,
        provision: Schema.Unknown,
        template: Schema.optional(
          Schema.Struct({
            key: Schema.String,
            files: Schema.Array(PublishedPackFileSchema),
          }),
        ),
      }),
    ),
    appleMacosTools: Schema.optional(
      Schema.Struct({
        key: Schema.String,
        file: Schema.String,
        provision: Schema.Unknown,
      }),
    ),
    firecracker: Schema.optional(
      Schema.Struct({
        key: Schema.String,
        files: Schema.Array(Schema.String),
        images: Schema.optional(
          Schema.Record(
            Schema.String,
            Schema.Struct({
              key: Schema.String,
              files: Schema.Array(FirecrackerFileSchema),
            }),
          ),
        ),
      }),
    ),
  }),
)
type RuntimePackInputs = typeof RuntimePackInputsSchema.Type

export const firecrackerPins = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plugin = path.join(repoRoot, FIRECRACKER_PLUGIN)
    const builderImage =
      /MANAGED_GUEST_BUILDER_IMAGE =\s*"([^"]+)"/u.exec(
        yield* fs.readFileString(
          path.join(repoRoot, FIRECRACKER_VISOR_SOURCE, "guest-image.ts"),
        ),
      )?.[1] ?? ""
    const bundleSource = yield* fs.readFileString(
      path.join(plugin, "src/release-server-bundle.ts"),
    )
    const upstreamRelease = /FIRECRACKER_UPSTREAM_RELEASE = "([^"]+)"/u.exec(
      bundleSource,
    )?.[1]
    if (upstreamRelease === undefined)
      return yield* Effect.fail(
        new Error("The Firecracker release version could not be read."),
      )
    const upstreamArchive = (name: "AARCH64" | "X86_64") =>
      Effect.gen(function* () {
        const sha256 = new RegExp(
          `FIRECRACKER_UPSTREAM_${name}_SHA256 =\\s*"([0-9a-f]{64})"`,
          "u",
        ).exec(bundleSource)?.[1]
        const bytes = new RegExp(
          `FIRECRACKER_UPSTREAM_${name}_BYTES = ([0-9_]+)`,
          "u",
        ).exec(bundleSource)?.[1]
        if (sha256 === undefined || bytes === undefined)
          return yield* Effect.fail(
            new Error(
              `The pinned digest of the Firecracker ${name.toLowerCase()} release could not be read.`,
            ),
          )
        return { sha256, bytes: Number(bytes.replaceAll("_", "")) }
      })
    return {
      pluginVersion: yield* packageVersion(path.join(plugin, "package.json")),
      brokerProtocol: yield* firecrackerBrokerProtocol(repoRoot),
      builderImage,
      upstreamRelease,
      upstreamArchives: {
        arm64: yield* upstreamArchive("AARCH64"),
        x64: yield* upstreamArchive("X86_64"),
      },
    }
  })

const trackedFiles = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const listing = (yield* fs.exists(path.join(repoRoot, ".git")))
      ? yield* commandText(repoRoot, "git", [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
        ])
      : yield* commandText(repoRoot, "jj", [
          "file",
          "list",
          "--no-pager",
          "-T",
          'path ++ "\\0"',
        ])
    return [...new Set(listing.split("\0").filter(Boolean))].sort()
  })

const sha256 = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex")

const sourceDigest = (input: {
  readonly repoRoot: string
  readonly files: ReadonlyArray<string>
  readonly inputs: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const hash = new Bun.CryptoHasher("sha256")
    for (const file of input.files) {
      if (
        !input.inputs.some(
          (source) => file === source || file.startsWith(`${source}/`),
        )
      )
        continue
      const absolute = path.join(input.repoRoot, file)
      const contents = (yield* fs.exists(absolute))
        ? new Bun.CryptoHasher("sha256")
            .update(yield* fs.readFile(absolute))
            .digest("hex")
        : "missing"
      hash.update(`${file}\0${contents}\n`)
    }
    return hash.digest("hex")
  })

const pluginBuildClosure = (input: {
  readonly repoRoot: string
  readonly entrypoints: ReadonlyArray<string>
  readonly plugins: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const built = yield* Effect.tryPromise({
      try: () =>
        Bun.build({
          entrypoints: input.entrypoints.map((entry) =>
            path.join(input.repoRoot, entry),
          ),
          target: "bun",
          conditions: ["development"],
          metafile: true,
          throw: false,
        }),
      catch: (cause) =>
        new Error("The runtime pack's build scripts could not be read.", {
          cause,
        }),
    })
    if (!built.success || built.metafile === undefined)
      return yield* Effect.fail(
        new Error(
          `The runtime pack's build scripts could not be bundled: ${built.logs.map((log) => log.message).join("; ")}`,
        ),
      )
    return Object.keys(built.metafile.inputs)
      .map((file) =>
        path.relative(input.repoRoot, path.resolve(process.cwd(), file)),
      )
      .filter((file) =>
        input.plugins.some((plugin) => file.startsWith(`${plugin}/`)),
      )
      .sort()
  })

export const runtimePackInputKeys = (input: {
  readonly repoRoot: string
  readonly arch: string
}) =>
  Effect.gen(function* () {
    const files = yield* trackedFiles(input.repoRoot)
    const sources = (inputs: ReadonlyArray<string>) =>
      sourceDigest({ repoRoot: input.repoRoot, files, inputs })
    const host = [process.platform, input.arch]
    const apple = {
      schemaVersion: RUNTIME_PACK_INPUTS_SCHEMA_VERSION,
      host,
    }
    const shared = {
      schemaVersion: RUNTIME_PACK_INPUTS_SCHEMA_VERSION,
      bun: [Bun.version, Bun.revision],
      host,
    }
    return {
      appleVirtualization: sha256(
        JSON.stringify({
          ...apple,
          sources: yield* sources([
            ...(yield* pluginBuildClosure({
              repoRoot: input.repoRoot,
              entrypoints: APPLE_VIRTUALIZATION_PACK_ENTRYPOINTS,
              plugins: [APPLE_VIRTUALIZATION_PLUGIN, VISOR_SOURCES],
            })),
            ...VISOR_APPLE_HELPER_INPUTS,
            ...APPLE_LINUX_IMAGE_INPUTS,
            ...APPLE_PACK_BUILD_INPUTS,
          ]),
          pack: "apple-virtualization",
          version: APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION,
        }),
      ),
      appleMacosTools: sha256(
        JSON.stringify({
          schemaVersion: RUNTIME_PACK_INPUTS_SCHEMA_VERSION,
          host,
          sources: yield* sources([
            ...(yield* pluginBuildClosure({
              repoRoot: input.repoRoot,
              entrypoints: APPLE_MACOS_TOOLS_PACK_ENTRYPOINTS,
              plugins: [
                APPLE_VIRTUALIZATION_PLUGIN,
                APPLE_MACOS_PLUGIN,
                VISOR_SOURCES,
              ],
            })),
            ...VISOR_APPLE_HELPER_INPUTS,
            ...APPLE_PACK_BUILD_INPUTS,
          ]),
          pack: "apple-macos-tools",
          version: APPLE_MACOS_RUNTIME_PACK_VERSION,
        }),
      ),
      firecracker: sha256(
        JSON.stringify({
          ...shared,
          sources: yield* sources([
            FIRECRACKER_PLUGIN,
            FIRECRACKER_SHARED_DEBIAN_INDEX,
            ...(yield* pluginBuildClosure({
              repoRoot: input.repoRoot,
              entrypoints: FIRECRACKER_WORKER_ENTRYPOINTS,
              plugins: [WORKSPACE_PACKAGES],
            })),
            ...FIRECRACKER_PACK_INPUTS,
          ]),
          pack: "firecracker",
          ...(yield* firecrackerPins(input.repoRoot)),
        }),
      ),
      imageSources: {
        appleLinuxTemplate: yield* sources(
          yield* pluginBuildClosure({
            repoRoot: input.repoRoot,
            entrypoints: APPLE_LINUX_TEMPLATE_ENTRYPOINTS,
            plugins: [APPLE_VIRTUALIZATION_PLUGIN, VISOR_SOURCES],
          }),
        ),
        firecrackerImage: yield* sources(
          yield* pluginBuildClosure({
            repoRoot: input.repoRoot,
            entrypoints: FIRECRACKER_IMAGE_ENTRYPOINTS,
            plugins: [
              FIRECRACKER_PLUGIN,
              APPLE_VIRTUALIZATION_PLUGIN,
              VISOR_SOURCES,
            ],
          }),
        ),
      },
    } satisfies RuntimePackInputKeys
  })

export const vmImageKey = (input: {
  readonly image: string
  readonly sources: string
  readonly containerInputs: string
}) =>
  sha256(
    JSON.stringify({
      schemaVersion: RUNTIME_PACK_INPUTS_SCHEMA_VERSION,
      image: input.image,
      sources: input.sources,
      containerInputs: input.containerInputs,
    }),
  )

const publishedInputs = (releaseRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(
      releaseRoot,
      RUNTIME_PACKS_FOLDER,
      RUNTIME_PACK_INPUTS_FILE,
    )
    if (!(yield* fs.exists(file))) return Option.none<RuntimePackInputs>()
    return yield* Schema.decodeUnknownEffect(RuntimePackInputsSchema)(
      yield* fs.readFileString(file),
    ).pipe(Effect.option)
  })

const reuseOrRebuild = <A extends { readonly key: string }>(input: {
  readonly releaseRoot: string
  readonly key: string
  readonly published: A | undefined
  readonly files: (published: A) => ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (input.published === undefined)
      return rebuildRuntimePack("no earlier build is recorded")
    if (input.published.key !== input.key)
      return rebuildRuntimePack("inputs changed")
    for (const file of input.files(input.published))
      if (
        !(yield* fs.exists(
          path.join(input.releaseRoot, RUNTIME_PACKS_FOLDER, file),
        ))
      )
        return rebuildRuntimePack(`${file} is missing from the feed`)
    return reuseRuntimePack(input.published)
  })

type FileObjects = Record<string, typeof FileObjectSchema.Type>

const fileObjectsIndex = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const indexFile = path.join(
      root,
      RUNTIME_PACK_OBJECTS_FOLDER,
      RUNTIME_PACK_OBJECTS_INDEX_FILE,
    )
    const index: FileObjects = (yield* fs.exists(indexFile))
      ? {
          ...(yield* Schema.decodeUnknownEffect(ObjectsIndexSchema)(
            yield* fs.readFileString(indexFile),
          )),
        }
      : {}
    return index
  })

export const publishedAppleLinuxTemplate = (input: {
  readonly releaseRoot: string
  readonly key: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.join(input.releaseRoot, RUNTIME_PACKS_FOLDER)
    const template = Option.getOrUndefined(
      yield* publishedInputs(input.releaseRoot),
    )?.appleVirtualization?.template
    if (template === undefined || template.key !== input.key)
      return Option.none<{
        readonly template: AppleLinuxTemplate
        readonly objects: ReadonlyArray<{
          readonly path: string
          readonly object: string
        }>
      }>()
    const index = yield* fileObjectsIndex(root).pipe(
      Effect.orElseSucceed((): FileObjects => ({})),
    )
    const objects: Array<{ readonly path: string; readonly object: string }> =
      []
    for (const file of template.files) {
      const entry = index[file.sha256]
      if (entry === undefined) return Option.none()
      const object = path.join(root, entry.object)
      if (!(yield* fs.exists(object))) return Option.none()
      objects.push({ path: file.path, object })
    }
    return Option.some({ template, objects })
  })

export const publishedFirecrackerImage = (input: {
  readonly releaseRoot: string
  readonly architecture: string
  readonly key: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const image = Option.getOrUndefined(
      yield* publishedInputs(input.releaseRoot),
    )?.firecracker?.images?.[input.architecture]
    if (image === undefined || image.key !== input.key)
      return Option.none<FirecrackerImage>()
    for (const file of image.files)
      if (
        !(yield* fs.exists(
          path.join(input.releaseRoot, RUNTIME_PACKS_FOLDER, file.path),
        ))
      )
        return Option.none<FirecrackerImage>()
    return Option.some(image)
  })

export const publishedFirecrackerPack = (releaseRoot: string) =>
  publishedInputs(releaseRoot).pipe(
    Effect.map((published) =>
      Option.flatMap(published, (inputs) =>
        Option.fromUndefinedOr(inputs.firecracker),
      ),
    ),
  )

export const reusableRuntimePacks = (input: {
  readonly releaseRoot: string
  readonly keys: RuntimePackInputKeys
}) =>
  Effect.gen(function* () {
    const published = Option.getOrUndefined(
      yield* publishedInputs(input.releaseRoot),
    )
    return {
      appleVirtualization: yield* reuseOrRebuild({
        releaseRoot: input.releaseRoot,
        key: input.keys.appleVirtualization,
        published: published?.appleVirtualization,
        files: (apple) => [apple.file],
      }),
      appleMacosTools: yield* reuseOrRebuild({
        releaseRoot: input.releaseRoot,
        key: input.keys.appleMacosTools,
        published: published?.appleMacosTools,
        files: (tools) => [tools.file],
      }),
      firecracker: yield* reuseOrRebuild({
        releaseRoot: input.releaseRoot,
        key: input.keys.firecracker,
        published: published?.firecracker,
        files: (firecracker) => [
          ...firecracker.files,
          FIRECRACKER_FEED_MANIFEST,
        ],
      }),
    }
  })

const sha256OfFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const hash = new Bun.CryptoHasher("sha256")
    yield* fs
      .stream(file)
      .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))))
    return hash.digest("hex")
  })

const runQuiet = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const result = spawnSync(command, args, {
      stdio: ["ignore", "ignore", "inherit"],
    })
    if (result.error) return yield* Effect.fail(result.error)
    if (result.status !== 0)
      return yield* Effect.fail(
        new Error(
          `${command} ${args[0] ?? ""} exited with ${String(result.status)}.`,
        ),
      )
    return yield* Effect.void
  })

const gzipInto = (from: string, to: string) =>
  Effect.gen(function* () {
    const result = spawnSync(
      "/bin/sh",
      ["-c", 'gzip -n -6 -c -- "$1" > "$2"', "gzip", from, to],
      {
        stdio: ["ignore", "ignore", "inherit"],
      },
    )
    if (result.error) return yield* Effect.fail(result.error)
    if (result.status !== 0)
      return yield* Effect.fail(
        new Error(`gzip of ${from} exited with ${String(result.status)}.`),
      )
    return yield* Effect.void
  })

type PublishedFileObjects = {
  readonly objects: ReadonlyArray<string>
  readonly provision: unknown
}

const publishFileObjects = (input: {
  readonly root: string
  readonly pack: ApplePack
}): Effect.Effect<
  PublishedFileObjects,
  Error,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const provision = yield* Schema.decodeUnknownEffect(PackProvisionSchema)(
      input.pack.provision,
    )
    const objectsRoot = path.join(input.root, RUNTIME_PACK_OBJECTS_FOLDER)
    yield* fs.makeDirectory(objectsRoot, { recursive: true })
    const indexFile = path.join(objectsRoot, RUNTIME_PACK_OBJECTS_INDEX_FILE)
    const index = yield* fileObjectsIndex(input.root)
    const files = provision.managedTargets.flatMap((target) => target.files)
    const held = (file: typeof PackFileSchema.Type) =>
      Effect.gen(function* () {
        const entry = index[file.sha256]
        return (
          entry !== undefined &&
          (yield* fs.exists(path.join(input.root, entry.object)))
        )
      })
    const lacking: Array<typeof PackFileSchema.Type> = []
    for (const file of files) if (!(yield* held(file))) lacking.push(file)
    if (lacking.length > 0) {
      for (const file of lacking) {
        if (
          file.path === "" ||
          file.path.startsWith("-") ||
          file.path.startsWith("/") ||
          file.path.includes("\\") ||
          file.path
            .split("/")
            .some((seg) => seg === "" || seg === "." || seg === "..")
        ) {
          return yield* Effect.fail(
            new Error(`Refusing unsafe archive member path: ${file.path}`),
          )
        }
      }
      const unpacked = yield* fs.makeTempDirectoryScoped({
        directory: input.root,
        prefix: ".objects-",
      })
      yield* runQuiet("/usr/bin/tar", [
        "-xzf",
        path.join(input.root, input.pack.file),
        "-C",
        unpacked,
        "--",
        ...lacking.map((file) => file.path),
      ])
      for (const file of lacking) {
        const extractedPath = path.join(unpacked, file.path)
        const extractedSize = Number((yield* fs.stat(extractedPath)).size)
        const extractedSha = yield* sha256OfFile(extractedPath)
        const expectedSha = file.sha256.replace(/^sha256:/u, "")
        if (extractedSha !== expectedSha || extractedSize !== file.bytes) {
          return yield* Effect.fail(
            new Error(
              `Extracted runtime-pack member ${file.path} did not match its manifest digest or byte length.`,
            ),
          )
        }
        const staged = path.join(objectsRoot, `.${expectedSha}.staged`)
        yield* gzipInto(extractedPath, staged)
        const digest = yield* sha256OfFile(staged)
        const object = `${RUNTIME_PACK_OBJECTS_FOLDER}/${digest}.gz`
        yield* fs.rename(staged, path.join(input.root, object))
        index[file.sha256] = {
          object,
          bytes: Number((yield* fs.stat(path.join(input.root, object))).size),
          sha256: `sha256:${digest}`,
        }
      }
      yield* fs.writeFileString(
        `${indexFile}.staged`,
        `${JSON.stringify(index, null, 2)}\n`,
      )
      yield* fs.rename(`${indexFile}.staged`, indexFile)
    }
    const objectOf = (
      file: typeof PackFileSchema.Type,
    ): Effect.Effect<typeof FileObjectSchema.Type, Error> => {
      const entry = index[file.sha256]
      return entry === undefined
        ? Effect.fail(new Error(`No file object holds ${file.path}.`))
        : Effect.succeed(entry)
    }
    const managedTargets = yield* Effect.forEach(
      provision.managedTargets,
      (target) =>
        Effect.gen(function* () {
          const { url: _url, ...archive } = target.source
          return {
            ...target,
            source: {
              kind: "https-objects",
              ...("redirectOrigins" in archive
                ? { redirectOrigins: archive.redirectOrigins }
                : {}),
              objects: yield* Effect.forEach(target.files, (file) =>
                objectOf(file).pipe(
                  Effect.map((entry) => ({
                    path: file.path,
                    url: entry.object,
                    encoding: "gzip" as const,
                    bytes: entry.bytes,
                    sha256: entry.sha256,
                  })),
                ),
              ),
            },
          }
        }),
    )
    return {
      objects: yield* Effect.forEach(files, (file) =>
        objectOf(file).pipe(Effect.map((entry) => entry.object)),
      ),
      provision: { ...provision, managedTargets },
    }
  }).pipe(Effect.scoped)

export const publishRuntimePacks = (input: {
  readonly releaseRoot: string
  readonly version: string
  readonly keys: RuntimePackInputKeys
  readonly apple: ApplePack
  readonly appleMacosTools: ApplePack
  readonly firecracker: FirecrackerPack | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.join(input.releaseRoot, RUNTIME_PACKS_FOLDER)
    yield* fs.makeDirectory(root, { recursive: true })
    const buildsFile = path.join(root, RUNTIME_PACK_BUILDS_FILE)
    const previous = (yield* fs.exists(buildsFile))
      ? yield* Schema.decodeUnknownEffect(RuntimePackBuildsSchema)(
          yield* fs.readFileString(buildsFile),
        )
      : []
    const appleObjects = yield* publishFileObjects({
      root,
      pack: input.apple,
    })
    const appleMacosToolsObjects = yield* publishFileObjects({
      root,
      pack: input.appleMacosTools,
    })
    const builds = [
      {
        version: input.version,
        files: [
          input.apple.file,
          input.appleMacosTools.file,
          ...appleObjects.objects,
          ...appleMacosToolsObjects.objects,
          RUNTIME_PACK_OBJECTS_FOLDER + "/" + RUNTIME_PACK_OBJECTS_INDEX_FILE,
          ...(input.firecracker?.files ?? []),
        ],
      },
      ...previous.filter((build) => build.version !== input.version),
    ].slice(0, LOCAL_RELEASE_KEEP_COUNT)
    const staged = path.join(root, ".provisions.json.staged")
    yield* fs.writeFileString(
      staged,
      `${JSON.stringify(
        {
          schemaVersion: "outer.release-server-runtime-packs.v1",
          provisions: [
            input.apple.provision,
            appleObjects.provision,
            input.appleMacosTools.provision,
            appleMacosToolsObjects.provision,
          ],
        },
        null,
        2,
      )}\n`,
    )
    yield* fs.rename(staged, path.join(root, RUNTIME_PACK_PROVISIONS_FILE))
    const buildsStaged = path.join(root, `.${RUNTIME_PACK_BUILDS_FILE}.staged`)
    yield* fs.writeFileString(
      buildsStaged,
      `${JSON.stringify(builds, null, 2)}\n`,
    )
    yield* fs.rename(buildsStaged, buildsFile)
    const kept = new Set(builds.flatMap((build) => build.files))
    const files = (yield* fs.readDirectory(root, { recursive: true })).filter(
      (name) =>
        !name.endsWith(".json") &&
        !kept.has(name) &&
        ![...kept].some((file) => file.startsWith(`${name}/`)),
    )
    for (const name of files.sort((left, right) => right.length - left.length))
      yield* fs.remove(path.join(root, name), { recursive: true, force: true })
    const inputsStaged = path.join(root, `.${RUNTIME_PACK_INPUTS_FILE}.staged`)
    yield* fs.writeFileString(
      inputsStaged,
      `${JSON.stringify(
        {
          schemaVersion: RUNTIME_PACK_INPUTS_SCHEMA_VERSION,
          appleVirtualization: {
            key: input.keys.appleVirtualization,
            file: input.apple.file,
            provision: input.apple.provision,
            ...(input.apple.template === undefined
              ? {}
              : { template: input.apple.template }),
          },
          appleMacosTools: {
            key: input.keys.appleMacosTools,
            file: input.appleMacosTools.file,
            provision: input.appleMacosTools.provision,
          },
          ...(input.firecracker === undefined
            ? {}
            : { firecracker: input.firecracker }),
        } satisfies RuntimePackInputs,
        null,
        2,
      )}\n`,
    )
    yield* fs.rename(inputsStaged, path.join(root, RUNTIME_PACK_INPUTS_FILE))
  })
