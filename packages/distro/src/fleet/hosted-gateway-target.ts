import type {
  InfrastructureHostGatewayFile,
  InfrastructureHostGatewayTarget,
} from "@outer/fleet-computer-provider"
import { decodeBoundedArchive } from "@outer/utils/bounded-archive"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Config, Data, Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { isCompiledRuntimeExecutable } from "#outer/runtime-executable/identity"
import { currentRuntimeExecutablePath } from "#outer/runtime-executable/platform"
import {
  type GatewayExecutableReleaseCatalog,
  GatewayExecutableReleaseCatalogSchema,
} from "#outer/runtime-executable/release"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import { GATEWAY_HOST_TARGET_SCHEMA_VERSION } from "@outer/gate/contracts/gateway-host-target"
import { networkInterfaces } from "node:os"
import {
  MARKETPLACE_CATALOG_URL_ENV,
  privateMarketplaceHost,
  releaseFeedOf,
  tailscaleIpv4,
} from "#outer/distribution/hosted-marketplace"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const HOSTED_GATEWAY_ARCHIVE_MAXIMUM_BYTES = 1_073_741_824
const HOSTED_GATEWAY_ARCHIVE_MAXIMUM_FILES = 4096
export const HOST_TARGET_MANIFEST = "manifest/host-target.json"

const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const CountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

const HostedGatewayTargetManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_HOST_TARGET_SCHEMA_VERSION),
  hostKind: Schema.Literal("hosted"),
  target: NonEmptyStringSchema,
  platform: Schema.Literal("linux"),
  architecture: Schema.Literals(["arm64", "x64"]),
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  executableRelativePath: Schema.Literal("bin/outer"),
  executableSha256: Sha256Schema,
  releaseManifestRelativePath: Schema.Literal("manifest/release.json"),
  releaseManifestSha256: Sha256Schema,
  releaseCatalogRelativePath: Schema.Literal("manifest/release-catalog.json"),
  releaseCatalogSha256: Sha256Schema,
  builtInBundleCatalogSha256: Sha256Schema,
  marketplaceCatalogSha256: Schema.NullOr(Sha256Schema),
  marketplaceRosterSha256: Schema.NullOr(Sha256Schema),
  executionCellCatalogSha256: Schema.Null,
  databaseBaselineSha256: Sha256Schema,
  databaseCatalogFingerprint: Sha256Schema,
  requiredExternalResourceRoots: Schema.Array(NonEmptyStringSchema),
  fileCount: CountSchema,
  logicalBytes: CountSchema,
  rosterSha256: Sha256Schema,
  files: Schema.Array(
    Schema.Struct({
      path: NonEmptyStringSchema,
      bytes: CountSchema,
      mode: CountSchema,
      sha256: Sha256Schema,
    }),
  ),
})
const ReleaseManifestBindingSchema = Schema.Struct({
  builtInBundles: Schema.Array(
    Schema.Struct({
      artifactFingerprint: Sha256Schema,
      integritySha256: Sha256Schema,
    }),
  ),
  terminalCompanion: Schema.optional(
    Schema.Struct({
      releaseRelativeRoot: NonEmptyStringSchema,
      assets: Schema.Array(
        Schema.Struct({
          relativePath: NonEmptyStringSchema,
          sha256: Sha256Schema,
        }),
      ),
    }),
  ),
  databaseBaseline: Schema.Struct({
    relativePath: NonEmptyStringSchema,
    sha256: Sha256Schema,
  }),
  execServer: Schema.optional(
    Schema.Struct({
      relativePath: NonEmptyStringSchema,
      sha256: Sha256Schema,
    }),
  ),
  nativeHelpers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        rootRelativePath: NonEmptyStringSchema,
        inventory: Schema.Array(
          Schema.Struct({
            relativePath: Schema.String,
            sha256: Schema.NullOr(Sha256Schema),
          }),
        ),
      }),
    ),
  ),
})
const decodeReleaseManifestBinding = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ReleaseManifestBindingSchema),
)
const BundleIntegritySchema = Schema.Struct({
  files: Schema.Record(
    Schema.String,
    Schema.Struct({
      sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  ),
})
const decodeBundleIntegrity = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BundleIntegritySchema),
)
type HostedGatewayTargetManifest = Schema.Schema.Type<
  typeof HostedGatewayTargetManifestSchema
>
export const decodeHostedGatewayTargetManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HostedGatewayTargetManifestSchema),
  { onExcessProperty: "error" },
)
const decodeReleaseCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatewayExecutableReleaseCatalogSchema),
  { onExcessProperty: "error" },
)

export class HostedGatewayTargetRefused extends Data.TaggedError(
  "HostedGatewayTargetRefused",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const refused = (message: string, cause?: unknown) =>
  new HostedGatewayTargetRefused({
    message,
    ...(cause === undefined ? {} : { cause }),
  })

export type ThisComputerGatewayRelease = {
  readonly catalog: GatewayExecutableReleaseCatalog
}

const sha256Of = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const crypto = yield* Crypto.Crypto
  return `sha256:${Hex.encode(yield* crypto.digest("SHA-256", bytes))}`
})

export const hostedGatewayTargetRosterHolds = Effect.fnUntraced(function* (
  manifest: HostedGatewayTargetManifest,
) {
  const rosterSha256 = yield* sha256Of(
    new TextEncoder().encode(canonicalJson(manifest.files)),
  )
  return (
    manifest.fileCount === manifest.files.length &&
    manifest.logicalBytes ===
      manifest.files.reduce((total, file) => total + file.bytes, 0) &&
    manifest.rosterSha256 === rosterSha256
  )
})

export const thisComputerGatewayRelease = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const configured = yield* Config.String(
    "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
  ).pipe(Config.option)
  const root = isCompiledRuntimeExecutable()
    ? path.dirname(path.dirname(currentRuntimeExecutablePath()))
    : Option.getOrUndefined(configured)
  if (root === undefined)
    return yield* refused(
      "This computer runs Outer from source with no release beside it, so it has no release to install on another computer.",
    )
  const catalog = yield* decodeReleaseCatalog(
    yield* fs.readFileString(
      path.join(root, "manifest", "release-catalog.json"),
    ),
  )
  return { catalog } satisfies ThisComputerGatewayRelease
}).pipe(
  Effect.mapError((cause) =>
    cause instanceof HostedGatewayTargetRefused
      ? cause
      : refused(
          "This computer's own release catalog could not be read, so it names no release to install.",
          cause,
        ),
  ),
)

export const releaseAssetsAddress = (
  distribution:
    | {
        readonly releaseAssetsUrl?: string
        readonly marketplaceCatalogUrl?: string | null
      }
    | undefined,
) =>
  Effect.gen(function* () {
    if (distribution?.releaseAssetsUrl !== undefined)
      return distribution.releaseAssetsUrl
    const configured = Option.getOrUndefined(
      yield* Config.option(Config.String(MARKETPLACE_CATALOG_URL_ENV)),
    )?.trim()
    const catalog = configured || distribution?.marketplaceCatalogUrl || ""
    return URL.canParse(catalog)
      ? releaseFeedOf(catalog).releaseFolder
      : undefined
  }).pipe(Effect.orElseSucceed((): string | undefined => undefined))

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
])

const thisComputerTailnetAddress = Effect.sync(() =>
  Option.fromNullishOr(
    Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .find((entry) => entry.family === "IPv4" && tailscaleIpv4(entry.address))
      ?.address,
  ),
)

export const hostedMarketplaceSetting: Effect.Effect<
  Readonly<Record<string, string>>
> = Effect.gen(function* () {
  const configured = Option.getOrUndefined(
    yield* Config.option(Config.String(MARKETPLACE_CATALOG_URL_ENV)),
  )?.trim()
  const none: Readonly<Record<string, string>> = {}
  if (configured === undefined || !URL.canParse(configured)) return none
  const address = new URL(configured)
  if (address.protocol === "file:") return none
  if (!LOOPBACK_HOSTS.has(address.hostname.toLowerCase()))
    return { [MARKETPLACE_CATALOG_URL_ENV]: address.href }
  const tailnet = yield* thisComputerTailnetAddress
  if (Option.isNone(tailnet)) return none
  address.hostname = tailnet.value
  return { [MARKETPLACE_CATALOG_URL_ENV]: address.href }
}).pipe(Effect.orElseSucceed((): Readonly<Record<string, string>> => ({})))

const hostedGatewayArchiveName = (input: {
  readonly releaseVersion: string
  readonly target: string
}) => `outer-hosted-gateway-${input.releaseVersion}-${input.target}.tar.gz`

function fetchArchive(url: string) {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, { signal, credentials: "omit" })
      if (!response.ok || !response.body)
        throw new Error(
          `The release download answered HTTP ${response.status}.`,
        )
      const reader = response.body.getReader()
      const chunks: Array<Uint8Array> = []
      let size = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > HOSTED_GATEWAY_ARCHIVE_MAXIMUM_BYTES)
            throw new Error("The release download exceeded its size bound.")
          chunks.push(chunk.value)
        }
      } finally {
        await reader.cancel()
      }
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return bytes
    },
    catch: (cause) =>
      refused(
        `The Linux Gateway target could not be fetched from ${url}.`,
        cause,
      ),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 minutes",
      orElse: () =>
        Effect.fail(
          refused(
            `The Linux Gateway target from ${url} did not arrive within 10 minutes.`,
          ),
        ),
    }),
  )
}

export function fetchHostedGatewayTarget(input: {
  readonly releaseAssetsUrl: string
  readonly release: ThisComputerGatewayRelease
  readonly target: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const catalog = input.release.catalog
    const named = catalog.hostedTargets?.find(
      (candidate) => candidate.target === input.target,
    )
    if (named === undefined)
      return yield* refused(
        `This computer's release ${catalog.releaseVersion} names no hosted ${input.target} Gateway to install.`,
      )
    const url = `${input.releaseAssetsUrl.replace(/\/$/u, "")}/${hostedGatewayArchiveName({ releaseVersion: catalog.releaseVersion, target: input.target })}`
    const archiveBytes = yield* fetchArchive(url)
    const fetchable =
      new URL(url).protocol === "https:" &&
      !privateMarketplaceHost(new URL(url).hostname)
    const files = yield* decodeBoundedArchive({
      bytes: archiveBytes,
      mediaType: "application/gzip",
      stripRoot: null,
      maximumExpandedBytes: HOSTED_GATEWAY_ARCHIVE_MAXIMUM_BYTES,
      maximumFiles: HOSTED_GATEWAY_ARCHIVE_MAXIMUM_FILES,
    }).pipe(
      Effect.mapError((cause) =>
        refused(
          `The Linux Gateway target from ${url} is not a valid archive.`,
          cause,
        ),
      ),
    )
    const manifestFile = files.find(
      (file) => file.path === HOST_TARGET_MANIFEST,
    )
    if (manifestFile === undefined)
      return yield* refused(
        `The Linux Gateway target from ${url} carries no host target manifest.`,
      )
    const manifest = yield* decodeHostedGatewayTargetManifest(
      new TextDecoder().decode(manifestFile.bytes),
    ).pipe(
      Effect.mapError((cause) =>
        refused(
          `The host target manifest of the Linux Gateway target from ${url} is invalid.`,
          cause,
        ),
      ),
    )
    const payloads = files.filter((file) => file.path !== HOST_TARGET_MANIFEST)
    const declared = new Map(manifest.files.map((file) => [file.path, file]))
    const digests = new Map<string, string>()
    for (const file of payloads) {
      const listed = declared.get(file.path)
      const digest = yield* sha256Of(file.bytes)
      if (
        listed === undefined ||
        listed.bytes !== file.bytes.byteLength ||
        listed.sha256 !== digest ||
        ((listed.mode & 0o111) !== 0) !== file.executable
      )
        return yield* refused(
          `The file ${file.path} of the Linux Gateway target does not match its host target manifest.`,
        )
      digests.set(file.path, digest)
    }
    if (
      payloads.length !== manifest.files.length ||
      !(yield* hostedGatewayTargetRosterHolds(manifest))
    )
      return yield* refused(
        "The Linux Gateway target's files do not match the roster of its host target manifest.",
      )
    for (const relativeRoot of manifest.requiredExternalResourceRoots)
      if (
        !manifest.files.some((file) =>
          file.path.startsWith(`${relativeRoot.replace(/\/$/u, "")}/`),
        )
      )
        return yield* refused(
          `The Linux Gateway target lacks its required resource root ${relativeRoot}.`,
        )
    if (
      manifest.target !== input.target ||
      manifest.releaseVersion !== catalog.releaseVersion ||
      manifest.sourceRevision !== catalog.sourceRevision ||
      manifest.executableSha256 !== named.executableSha256 ||
      digests.get(manifest.executableRelativePath) !== named.executableSha256 ||
      manifest.releaseManifestSha256 !== named.manifestSha256 ||
      digests.get(manifest.releaseManifestRelativePath) !==
        named.manifestSha256 ||
      manifest.releaseCatalogSha256 !== named.releaseCatalogSha256 ||
      digests.get(manifest.releaseCatalogRelativePath) !==
        named.releaseCatalogSha256
    )
      return yield* refused(
        `The Linux Gateway target from ${url} is not the hosted ${input.target} Gateway of this computer's release ${catalog.releaseVersion}: its executable, release manifest or release catalog digest differs from the one this computer's release names.`,
      )
    const bytesOf = (relativePath: string) =>
      new TextDecoder().decode(
        payloads.find((file) => file.path === relativePath)?.bytes,
      )
    const binding = yield* decodeReleaseManifestBinding(
      bytesOf(manifest.releaseManifestRelativePath),
    ).pipe(
      Effect.mapError((cause) =>
        refused(
          "The release manifest of the Linux Gateway target names no resources this computer can check.",
          cause,
        ),
      ),
    )
    const bound = new Map<string, string>([
      [manifest.executableRelativePath, named.executableSha256],
      [manifest.releaseManifestRelativePath, named.manifestSha256],
      [manifest.releaseCatalogRelativePath, named.releaseCatalogSha256],
      [binding.databaseBaseline.relativePath, binding.databaseBaseline.sha256],
      ...(binding.execServer === undefined
        ? []
        : [
            [
              binding.execServer.relativePath,
              binding.execServer.sha256,
            ] as const,
          ]),
      ...(binding.terminalCompanion === undefined
        ? []
        : binding.terminalCompanion.assets.map((asset): [string, string] => [
            `${binding.terminalCompanion!.releaseRelativeRoot}/${asset.relativePath}`,
            asset.sha256,
          ])),
      ...(binding.nativeHelpers ?? []).flatMap((helper) =>
        helper.inventory.flatMap(({ relativePath, sha256 }) =>
          sha256 === null
            ? []
            : [[`${helper.rootRelativePath}/${relativePath}`, sha256] as const],
        ),
      ),
    ])
    for (const bundle of binding.builtInBundles) {
      const folderPath = `resources/bundles/${bundle.artifactFingerprint.slice("sha256:".length)}`
      bound.set(`${folderPath}/integrity.json`, bundle.integritySha256)
      if (
        digests.get(`${folderPath}/integrity.json`) !== bundle.integritySha256
      )
        return yield* refused(
          `The bundle ${folderPath} of the Linux Gateway target is not the one its release manifest names.`,
        )
      const integrity = yield* decodeBundleIntegrity(
        bytesOf(`${folderPath}/integrity.json`),
      ).pipe(
        Effect.mapError((cause) =>
          refused(
            `The bundle ${folderPath} of the Linux Gateway target lists no files this computer can check.`,
            cause,
          ),
        ),
      )
      for (const [relativePath, file] of Object.entries(integrity.files))
        bound.set(`${folderPath}/${relativePath}`, `sha256:${file.sha256}`)
    }
    if (
      bound.size !== digests.size ||
      [...digests].some(
        ([relativePath, digest]) => bound.get(relativePath) !== digest,
      )
    )
      return yield* refused(
        "A file of the Linux Gateway target is not one its release manifest names with that digest.",
      )
    const folderPath = path.join(
      outerRuntimeRoots(path).storeRoot,
      "hosted-gateway-targets",
    )
    const root = path.join(
      folderPath,
      `${input.target}-${catalog.releaseVersion}-${named.executableSha256.slice("sha256:".length)}`,
    )
    yield* fs.makeDirectory(folderPath, { recursive: true, mode: 0o700 })
    if (!(yield* fs.exists(root)))
      yield* Effect.scoped(
        Effect.gen(function* () {
          const staging = yield* Effect.acquireRelease(
            fs.makeTempDirectory({ directory: folderPath, prefix: ".fetch-" }),
            (directory) =>
              fs
                .remove(directory, { recursive: true, force: true })
                .pipe(Effect.ignore),
          )
          for (const file of files) {
            const destination = path.join(staging, file.path)
            yield* fs.makeDirectory(path.dirname(destination), {
              recursive: true,
            })
            yield* fs.writeFile(destination, file.bytes)
            yield* fs.chmod(destination, declared.get(file.path)?.mode ?? 0o644)
          }
          yield* fs
            .rename(staging, root)
            .pipe(
              Effect.catch((failure) =>
                fs
                  .exists(root)
                  .pipe(
                    Effect.flatMap((published) =>
                      published ? Effect.void : Effect.fail(failure),
                    ),
                  ),
              ),
            )
        }),
      )
    const roster: Array<InfrastructureHostGatewayFile> = [
      ...manifest.files,
      {
        path: HOST_TARGET_MANIFEST,
        bytes: manifestFile.bytes.byteLength,
        mode: 0o644,
        sha256: yield* sha256Of(manifestFile.bytes),
      },
    ]
    return {
      releaseVersion: catalog.releaseVersion,
      target: input.target,
      executableSha256: named.executableSha256,
      root,
      files: roster,
      ...(fetchable
        ? { archive: { url, sha256: yield* sha256Of(archiveBytes) } }
        : {}),
    } satisfies InfrastructureHostGatewayTarget
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof HostedGatewayTargetRefused
        ? cause
        : refused(
            "The Linux Gateway target could not be kept on this computer.",
            cause,
          ),
    ),
  )
}
