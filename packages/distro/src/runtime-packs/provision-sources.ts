import {
  GatewayPluginArtifactRuntimeSourceSchema,
  type GatewayPluginArtifactRuntimeSource,
} from "#outer/plugins/runtime-source-schema"
import type { ProductDistribution } from "#outer/distribution/product-distribution"
import type { RuntimePackProvisionSource } from "#outer/runtime-packs/provision-admission"
import {
  decodeRuntimePackProductSupply,
  runtimePackProvisionFingerprint,
  RuntimeExecutableTargetArtifacts,
  validateRuntimePackProvision,
  type RuntimePackProvision,
  RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
} from "@outer/services/runtime-executable"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Config, Data, Effect, Option, Schema } from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import apiClientPackageJson from "@outer/api-client/package.json" with { type: "json" }

const releaseCoreVersion = (version: string) => version.replace(/[-+].*$/u, "")

export const bundledClientVersion = releaseCoreVersion(
  Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }))(
    apiClientPackageJson,
  ).version,
)

export const releaseCarriesBundledClient = (releaseVersion: string) =>
  releaseCoreVersion(releaseVersion) === bundledClientVersion

export class RuntimePackProvisionSourceError extends Data.TaggedError(
  "RuntimePackProvisionSourceError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const RuntimePackProvisionArtifactFingerprintSchema = Schema.TemplateLiteral([
  "sha256:",
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
])

const decodeRuntimePackProvisionArtifactFingerprint =
  Schema.decodeUnknownEffect(RuntimePackProvisionArtifactFingerprintSchema)
const isBareArtifactFingerprint = Schema.is(
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
)

function namesLocalDirectory(provision: RuntimePackProvision) {
  return provision.managedTargets.some(
    (target) => target.source.kind === "local-directory",
  )
}

export const machineLocalRuntimePackProvisionsRoot = Effect.gen(function* () {
  const path = yield* Path
  const home = (yield* Config.String("HOME").pipe(
    Config.withDefault(""),
  )).trim()
  if (process.platform === "darwin")
    return home
      ? path.join(
          home,
          "Library",
          "Application Support",
          "Outer",
          "runtime-packs",
          "provisions",
        )
      : null
  const dataHome = (yield* Config.String("XDG_DATA_HOME").pipe(
    Config.withDefault(""),
  )).trim()
  const dataRoot = dataHome || (home ? path.join(home, ".local", "share") : "")
  return dataRoot
    ? path.join(dataRoot, "outer", "runtime-packs", "provisions")
    : null
})

type MachineLocalProvisionSource = RuntimePackProvisionSource & {
  readonly provision: RuntimePackProvision
}

const decodeMachineLocalProvisionJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
)

function ignoredMachineLocalProvision(input: {
  readonly root: string
  readonly name: string
  readonly reason: string
  readonly cause?: unknown
}) {
  return Effect.logWarning(
    `Machine-local runtime-pack provision ${input.name} is ignored: ${input.reason}`,
  ).pipe(
    Effect.annotateLogs({
      provisionsRoot: input.root,
      provisionFile: input.name,
      ...(input.cause === undefined
        ? {}
        : {
            cause:
              input.cause instanceof Error
                ? String(input.cause)
                : messageFromUnknown(input.cause),
          }),
    }),
  )
}

function decodeMachineLocalRuntimePackProvisionText(
  root: string,
  name: string,
  raw: string,
) {
  return Effect.gen(function* () {
    const provision = yield* decodeMachineLocalProvisionJson(raw).pipe(
      Effect.flatMap(validateRuntimePackProvision),
    )
    if (
      provision.managedTargets.length === 0 ||
      !provision.managedTargets.every(
        (target) => target.source.kind === "local-directory",
      )
    ) {
      yield* ignoredMachineLocalProvision({
        root,
        name,
        reason: "every target must be supplied from a local directory.",
      })
      return Option.none<MachineLocalProvisionSource>()
    }
    return Option.some<MachineLocalProvisionSource>({
      sourceKind: "machine-local",
      sourceId: name,
      providerId: provision.provider.providerId,
      artifactFingerprint: runtimePackProvisionFingerprint(provision),
      provision,
    })
  }).pipe(
    Effect.catch((cause) =>
      ignoredMachineLocalProvision({
        root,
        name,
        reason: "it cannot be read or is not a valid runtime-pack provision.",
        cause,
      }).pipe(Effect.as(Option.none<MachineLocalProvisionSource>())),
    ),
  )
}

function readMachineLocalRuntimePackProvision(root: string, name: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const raw = yield* fileSystem.readFileString(path.join(root, name))
    return yield* decodeMachineLocalRuntimePackProvisionText(root, name, raw)
  }).pipe(
    Effect.catch((cause) =>
      ignoredMachineLocalProvision({
        root,
        name,
        reason: "it cannot be read or is not a valid runtime-pack provision.",
        cause,
      }).pipe(Effect.as(Option.none<MachineLocalProvisionSource>())),
    ),
  )
}

export type RetiredMachineLocalProvision = {
  readonly packId: string
  readonly providerId: string
  readonly file: string
  readonly removedDirectories: ReadonlyArray<string>
  readonly keptDirectories: ReadonlyArray<string>
}

type IgnoredMachineLocalProvision = {
  readonly packId: string
  readonly providerId: string
  readonly file: string
}

const localDirectoriesOf = (provision: RuntimePackProvision) =>
  provision.managedTargets.flatMap((target) =>
    target.source.kind === "local-directory" ? [target.source.path] : [],
  )

function releaseFilesOf(directory: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const files = new Map<string, number>()
    const pending = [""]
    let relative = pending.pop()
    while (relative !== undefined) {
      for (const entry of yield* fileSystem.readDirectoryEntries(
        path.join(directory, relative),
      )) {
        const entryPath =
          relative === "" ? entry.name : `${relative}/${entry.name}`
        if (entry.type === "Directory") pending.push(entryPath)
        else if (entry.type === "File")
          files.set(
            entryPath,
            Number(
              (yield* fileSystem.stat(path.join(directory, entryPath))).size,
            ),
          )
        else return Option.none<ReadonlyMap<string, number>>()
      }
      relative = pending.pop()
    }
    return Option.some<ReadonlyMap<string, number>>(files)
  }).pipe(
    Effect.orElseSucceed(() => Option.none<ReadonlyMap<string, number>>()),
  )
}

function holdsOnlyItsRelease(input: {
  readonly provision: RuntimePackProvision
  readonly directory: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const target = input.provision.managedTargets.find(
      (candidate) =>
        candidate.source.kind === "local-directory" &&
        path.resolve(candidate.source.path) === input.directory,
    )
    if (target === undefined || !("files" in target)) return false
    const held = yield* releaseFilesOf(input.directory)
    if (Option.isNone(held)) return false
    return (
      held.value.size === target.files.length &&
      target.files.every((file) => held.value.get(file.path) === file.bytes)
    )
  })
}

export function retireRetiredProviderMachineLocalProvisions(input: {
  readonly packIds: ReadonlySet<string>
  readonly knownProviderIds: ReadonlySet<string>
  readonly retiredProviderIds: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = yield* machineLocalRuntimePackProvisionsRoot
    const noRetired: ReadonlyArray<RetiredMachineLocalProvision> = []
    const noIgnored: ReadonlyArray<IgnoredMachineLocalProvision> = []
    const none = { retired: noRetired, ignored: noIgnored }
    if (root === null) return none
    const names = yield* fileSystem.readDirectory(root).pipe(
      Effect.map((entries) =>
        entries
          .filter((name) => name.endsWith(".json"))
          .sort(compareCanonicalText),
      ),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )
    const loaded = (yield* Effect.forEach(names, (name) =>
      readMachineLocalRuntimePackProvision(root, name).pipe(
        Effect.map(Option.map((source) => ({ name, source }))),
      ),
    )).flatMap(Option.toArray)
    const forThesePacks = loaded.filter(
      ({ source }) =>
        input.packIds.has(source.provision.packId) &&
        !input.knownProviderIds.has(source.provision.provider.providerId),
    )
    const renamed = forThesePacks.filter(({ source }) =>
      input.retiredProviderIds.has(source.provision.provider.providerId),
    )
    const ignored = forThesePacks
      .filter((entry) => !renamed.includes(entry))
      .map(
        ({ name, source }): IgnoredMachineLocalProvision => ({
          packId: source.provision.packId,
          providerId: source.provision.provider.providerId,
          file: path.join(root, name),
        }),
      )
    if (renamed.length === 0) return { ...none, ignored }
    const supportRoot = path.dirname(path.dirname(root))
    const otherDirectories = loaded
      .filter((entry) => !renamed.includes(entry))
      .flatMap(({ source }) =>
        localDirectoriesOf(source.provision).map((directory) =>
          path.resolve(directory),
        ),
      )
    const within = (outer: string, inner: string) => {
      const relative = path.relative(outer, inner)
      return (
        relative === "" ||
        (!relative.startsWith("..") && !path.isAbsolute(relative))
      )
    }
    const removable = (provision: RuntimePackProvision, directory: string) =>
      within(supportRoot, directory) &&
      directory !== supportRoot &&
      !within(directory, root) &&
      otherDirectories.every(
        (other) => !within(directory, other) && !within(other, directory),
      )
        ? holdsOnlyItsRelease({ provision, directory })
        : Effect.succeed(false)
    const retired = yield* Effect.forEach(renamed, ({ name, source }) =>
      Effect.gen(function* () {
        const file = path.join(root, name)
        yield* fileSystem.remove(file, { force: true })
        const removedDirectories: Array<string> = []
        const keptDirectories: Array<string> = []
        for (const directory of new Set(
          localDirectoriesOf(source.provision).map((named) =>
            path.resolve(named),
          ),
        )) {
          const removed = (yield* removable(source.provision, directory))
            ? yield* fileSystem
                .remove(directory, { recursive: true, force: true })
                .pipe(
                  Effect.as(true),
                  Effect.orElseSucceed(() => false),
                )
            : false
          if (removed) removedDirectories.push(directory)
          else keptDirectories.push(directory)
        }
        const retiredProvision: RetiredMachineLocalProvision = {
          packId: source.provision.packId,
          providerId: source.provision.provider.providerId,
          file,
          removedDirectories,
          keptDirectories,
        }
        yield* Effect.logWarning(
          `Machine-local runtime-pack provision ${name} is removed: it supplies ${retiredProvision.packId} for ${retiredProvision.providerId}, a provider this product retired, so it can never be used here.`,
        ).pipe(
          Effect.annotateLogs({
            provisionsRoot: root,
            removedDirectories: removedDirectories.join(","),
            keptDirectories: keptDirectories.join(","),
          }),
        )
        return retiredProvision
      }),
    )
    return { retired, ignored }
  })
}

export const releaseServerRuntimePackProvisionsFile = Effect.gen(function* () {
  const path = yield* Path
  return path.join(
    outerRuntimeRoots(path).storeRoot,
    "marketplace",
    "runtime-pack-provisions.json",
  )
})

const decodeReleaseServerProvisions = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Unknown)),
)

const fetchesFilesByDigest = (provision: RuntimePackProvision) =>
  provision.managedTargets.some(
    (target) =>
      "kind" in target.source && target.source.kind === "https-objects",
  )

const preferredReleaseServerProvisions = (
  provisions: ReadonlyArray<RuntimePackProvision>,
) => {
  const chosen = new Map<string, RuntimePackProvision>()
  for (const provision of provisions) {
    const held = chosen.get(provision.packId)
    if (
      held === undefined ||
      (fetchesFilesByDigest(provision) && !fetchesFilesByDigest(held))
    )
      chosen.set(provision.packId, provision)
  }
  return [...chosen.values()]
}

const releaseServerSourcesCache = new WeakMap<
  object,
  {
    readonly file: string
    readonly raw: string | null
    readonly sources: ReadonlyArray<RuntimePackProvisionSource>
  }
>()

type CachedMachineLocalEntry = {
  readonly name: string
  readonly raw: string | null
}

const machineLocalSourcesCache = new WeakMap<
  object,
  {
    readonly root: string
    readonly missing: boolean
    readonly entries: ReadonlyArray<CachedMachineLocalEntry>
    readonly sources: ReadonlyArray<MachineLocalProvisionSource>
  }
>()

const productSourcesCache = new WeakMap<
  object,
  {
    readonly artifacts: object | null
    readonly sources: ReadonlyArray<RuntimePackProvisionSource>
  }
>()

function sameMachineLocalEntries(
  left: ReadonlyArray<CachedMachineLocalEntry>,
  right: ReadonlyArray<CachedMachineLocalEntry>,
): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i]!.name !== right[i]!.name || left[i]!.raw !== right[i]!.raw)
      return false
  }
  return true
}

function releaseServerRuntimePackProvisionSources() {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const file = yield* releaseServerRuntimePackProvisionsFile
    const raw = yield* fileSystem.readFileString(file).pipe(Effect.option)
    const rawText = Option.isSome(raw) ? raw.value : null
    const cached = releaseServerSourcesCache.get(fileSystem)
    if (cached !== undefined && cached.file === file && cached.raw === rawText)
      return cached.sources
    if (rawText === null) {
      const empty: ReadonlyArray<RuntimePackProvisionSource> = []
      releaseServerSourcesCache.set(fileSystem, {
        file,
        raw: null,
        sources: empty,
      })
      return empty
    }
    const documents = yield* decodeReleaseServerProvisions(rawText).pipe(
      Effect.orElseSucceed(() => []),
    )
    const provisions = preferredReleaseServerProvisions(
      (yield* Effect.forEach(documents, (document) =>
        validateRuntimePackProvision(document).pipe(Effect.option),
      )).flatMap(Option.toArray),
    )
    const sources: ReadonlyArray<RuntimePackProvisionSource> = provisions.map(
      (provision) => ({
        sourceKind: "release-server" as const,
        sourceId: `release-server:${provision.packId}`,
        providerId: provision.provider.providerId,
        artifactFingerprint: runtimePackProvisionFingerprint(provision),
        provision,
      }),
    )
    releaseServerSourcesCache.set(fileSystem, {
      file,
      raw: rawText,
      sources,
    })
    return sources
  })
}

export function hostRuntimePackProvisionSources() {
  return Effect.gen(function* () {
    const machineLocal = yield* machineLocalRuntimePackProvisionSources()
    const releaseServer = yield* releaseServerRuntimePackProvisionSources()
    return [...machineLocal, ...releaseServer]
  })
}

function machineLocalRuntimePackProvisionSources() {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = yield* machineLocalRuntimePackProvisionsRoot
    if (root === null) return []
    const rootStat = yield* fileSystem.stat(root).pipe(Effect.option)
    const cached = machineLocalSourcesCache.get(fileSystem)
    if (Option.isNone(rootStat)) {
      if (cached !== undefined && cached.root === root && cached.missing)
        return cached.sources
      const empty: ReadonlyArray<MachineLocalProvisionSource> = []
      machineLocalSourcesCache.set(fileSystem, {
        root,
        missing: true,
        entries: [],
        sources: empty,
      })
      return empty
    }
    const names = yield* fileSystem.readDirectory(root).pipe(
      Effect.map((entries) =>
        entries
          .filter((name) => name.endsWith(".json"))
          .sort(compareCanonicalText),
      ),
      Effect.catch((cause) =>
        cause._tag === "PlatformError" && cause.reason._tag === "NotFound"
          ? Effect.succeed([])
          : Effect.logWarning(
              "Machine-local runtime-pack provisions are ignored because their directory cannot be listed.",
            ).pipe(
              Effect.annotateLogs({
                provisionsRoot: root,
                cause: String(cause),
              }),
              Effect.as([]),
            ),
      ),
    )
    const entries: ReadonlyArray<CachedMachineLocalEntry> =
      yield* Effect.forEach(names, (name) =>
        fileSystem.readFileString(path.join(root, name)).pipe(
          Effect.option,
          Effect.map(
            (text): CachedMachineLocalEntry => ({
              name,
              raw: Option.isSome(text) ? text.value : null,
            }),
          ),
        ),
      )
    if (
      cached !== undefined &&
      cached.root === root &&
      !cached.missing &&
      sameMachineLocalEntries(cached.entries, entries)
    )
      return cached.sources
    const loaded = (yield* Effect.forEach(entries, (entry) =>
      entry.raw === null
        ? ignoredMachineLocalProvision({
            root,
            name: entry.name,
            reason:
              "it cannot be read or is not a valid runtime-pack provision.",
          }).pipe(Effect.as(Option.none<MachineLocalProvisionSource>()))
        : decodeMachineLocalRuntimePackProvisionText(
            root,
            entry.name,
            entry.raw,
          ),
    )).flatMap((source) => (Option.isSome(source) ? [source.value] : []))
    const contested = new Set(
      loaded
        .filter(
          (source, index) =>
            loaded.findIndex(
              (other) => other.provision.packId === source.provision.packId,
            ) !== index,
        )
        .map((source) => source.provision.packId),
    )
    yield* Effect.forEach(
      loaded.filter((source) => contested.has(source.provision.packId)),
      (source) =>
        ignoredMachineLocalProvision({
          root,
          name: source.sourceId,
          reason: `another machine-local provision also supplies ${source.provision.packId}.`,
        }),
      { discard: true },
    )
    const sources = loaded.filter(
      (source) => !contested.has(source.provision.packId),
    )
    machineLocalSourcesCache.set(fileSystem, {
      root,
      missing: false,
      entries,
      sources,
    })
    return sources
  }).pipe(
    Effect.mapError(
      (cause) =>
        new RuntimePackProvisionSourceError({
          message:
            "The machine-local runtime-pack provisions root cannot be resolved.",
          cause,
        }),
    ),
  )
}

export function runtimePackProvisionSourcesFromPlugin(
  sourceValue: GatewayPluginArtifactRuntimeSource,
) {
  return Effect.gen(function* () {
    const source = yield* Schema.decodeUnknownEffect(
      GatewayPluginArtifactRuntimeSourceSchema,
      { onExcessProperty: "error" },
    )(sourceValue).pipe(
      Effect.mapError(
        (cause) =>
          new RuntimePackProvisionSourceError({
            message: "Prepared runtime-pack provision source is invalid.",
            cause,
          }),
      ),
    )
    const provisions = source.runtimePackProvisions ?? []
    if (provisions.length === 0) return []
    if (
      provisions.some((provision) =>
        provision.managedTargets.some(
          (target) => target.source.kind === "bundled-runtime-executable",
        ),
      )
    )
      return yield* Effect.fail(
        new RuntimePackProvisionSourceError({
          message:
            "Bundled runtime executables are owned by the product release, not a plugin provision.",
        }),
      )
    if (
      provisions.some((provision) =>
        provision.managedTargets.some(
          (target) =>
            "kind" in target.source && target.source.kind === "https-objects",
        ),
      )
    )
      return yield* Effect.fail(
        new RuntimePackProvisionSourceError({
          message:
            "File-object sources are published by Outer's own release feed, not a plugin provision.",
        }),
      )
    if (provisions.some(namesLocalDirectory))
      return yield* Effect.fail(
        new RuntimePackProvisionSourceError({
          message:
            "Local directories are machine-local runtime-pack sources, not plugin provisions.",
        }),
      )
    const artifactFingerprint =
      yield* decodeRuntimePackProvisionArtifactFingerprint(
        isBareArtifactFingerprint(source.artifactFingerprint)
          ? `sha256:${source.artifactFingerprint}`
          : source.artifactFingerprint,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new RuntimePackProvisionSourceError({
              message: `Plugin ${source.pluginId} has runtime-pack provisions without an exact artifact fingerprint.`,
              cause,
            }),
        ),
      )
    return provisions.map(
      (provision): RuntimePackProvisionSource => ({
        sourceKind: "prepared-bundle",
        sourceId: source.pluginKey ?? source.pluginId,
        providerId: source.pluginId,
        artifactFingerprint,
        provision,
      }),
    )
  })
}

export function runtimePackProvisionSourcesFromProduct(
  product: Pick<ProductDistribution, "identity" | "runtimePackSupply">,
) {
  return Effect.gen(function* () {
    const artifacts = yield* Effect.serviceOption(
      RuntimeExecutableTargetArtifacts,
    )
    const artifactsKey = Option.isSome(artifacts) ? artifacts.value : null
    const cached = productSourcesCache.get(product)
    if (cached !== undefined && cached.artifacts === artifactsKey)
      return cached.sources
    const supply = yield* decodeRuntimePackProductSupply(
      product.runtimePackSupply,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new RuntimePackProvisionSourceError({
            message: "Product runtime-pack provision source is invalid.",
            cause,
          }),
      ),
    )
    const sources: Array<RuntimePackProvisionSource> = []
    if (
      Option.isNone(artifacts) ||
      supply.runtimeExecutablePacks.length === 0
    ) {
      productSourcesCache.set(product, { artifacts: artifactsKey, sources })
      return sources
    }
    const identity = currentRuntimeExecutableIdentity()
    const artifact = yield* artifacts.value
      .describe({
        platform: identity.platform,
        architecture: identity.architecture,
        compatibilityTier:
          identity.compatibilityTier === "source-adapter"
            ? "native"
            : identity.compatibilityTier,
      })
      .pipe(Effect.option)
    if (Option.isNone(artifact)) {
      productSourcesCache.set(product, { artifacts: artifactsKey, sources })
      return sources
    }
    const released = artifact.value
    const productVersion = releaseCoreVersion(released.identity.releaseVersion)
    if (!releaseCarriesBundledClient(released.identity.releaseVersion))
      return yield* Effect.fail(
        new RuntimePackProvisionSourceError({
          message: "Bundled client version does not match its product release.",
        }),
      )
    for (const declaration of supply.runtimeExecutablePacks) {
      const provision = yield* validateRuntimePackProvision({
        schemaVersion: RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
        packId: declaration.packId,
        version: productVersion,
        provider: declaration.provider,
        ambientWitnesses: [],
        dependencies: [],
        manualRemediation: null,
        revoked: false,
        managedTargets: [
          {
            target: {
              platform: released.identity.platform,
              architecture: released.identity.architecture,
              compatibilityTier: released.identity.compatibilityTier,
            },
            source: {
              kind: "bundled-runtime-executable",
              bytes: released.byteCount,
              sha256: released.identity.sha256,
            },
            files: [
              {
                path: "bin/outer",
                bytes: released.byteCount,
                sha256: released.identity.sha256,
                executable: true,
              },
            ],
            entrypoints: [
              {
                name: declaration.entrypoint,
                path: "bin/outer",
                kind: "executable",
              },
            ],
            totalBytes: released.byteCount,
          },
        ],
      })
      sources.push({
        sourceKind: "product",
        sourceId: product.identity.id,
        providerId: declaration.provider.providerId,
        artifactFingerprint: runtimePackProvisionFingerprint(provision),
        provision,
      })
    }
    productSourcesCache.set(product, { artifacts: artifactsKey, sources })
    return sources
  })
}
