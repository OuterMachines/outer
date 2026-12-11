import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { requireVolumeSpace } from "@outer/services/object-store"
import { runtimePackContentRoot } from "#outer/runtime/storage-roots"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  compareRuntimePackSemver,
  decodeAdmittedRuntimePackProvision,
  decodeRuntimePackPolicy,
  isLinuxTargetExecutable,
  isRuntimePackChannelManagedTarget,
  parseRuntimePackSemver,
  RuntimeExecutableTargetArtifacts,
  RuntimePackProvisionTargetSchema,
  runtimePackManagedTargetBudget,
  type AdmittedRuntimePackProvision,
  type RuntimePackChannelManagedTarget,
  type RuntimePackPolicy,
  type RuntimePackProvision,
  type RuntimePackProvisionTarget,
  type RuntimePackSemver,
  type RuntimePackStaticManagedSource,
} from "@outer/services/runtime-executable"
import type { VmSetupArtifactIdentity } from "@outer/services/place"
import {
  BoundedArchiveError,
  extractBoundedTarMembers,
  extractBoundedZipMembers,
  gunzipByteSource,
  type BoundedArchiveMember,
} from "@outer/utils/bounded-archive"
import { makeTransferCollector } from "#outer/runtime-packs/transfer-collector"
import {
  Cause,
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
  Scope,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { openSparseFile } from "#outer/runtime-packs/sparse-file-writer"
import { Path } from "effect/Path"
import {
  runtimePackManagedTreeSignature,
  checkRuntimePackManagedDirectorySizes,
  verifyRuntimePackManagedDirectory,
} from "#outer/runtime-packs/managed-directory"
import { StreamingHash } from "@outer/services/streaming-hash"
import {
  RuntimePackManagedGenerationSchema,
  runtimePackBytesSha512Integrity,
  runtimePackChannelCandidateFingerprint,
  runtimePackChannelGenerationFingerprint,
  runtimePackChannelGenerationIdentity,
  runtimePackChannelMembers,
  runtimePackManagedGenerationIdentity,
  runtimePackManagedGenerationIdentityEquals,
  selectManagedRuntimePackTarget,
  type RuntimePackStaticManagedGenerationIdentity,
  type RuntimePackManagedGeneration,
} from "#outer/runtime-packs/managed-generation"
import {
  RUNTIME_PACK_CHANNEL_ASSET_IDLE_TIMEOUT_MILLISECONDS,
  RuntimePackResolvedReleaseSchema,
  RuntimePackVendorChannelError,
  defaultManagedFetchStream,
  managedFetchToFile,
  resolveVendorRelease,
  resolveVendorReleaseDigest,
  runtimePackChannelAllowedOrigins,
  runtimePackRecordedReleaseMatchesRecipe,
  resolveVendorReleaseVersion,
  type RuntimePackChannelFetchStream,
  type RuntimePackChannelStreamRequest,
  type RuntimePackChannelDownloadInterruption,
  type RuntimePackChannelStreamResponse,
  type RuntimePackResolvedRelease,
} from "#outer/runtime-packs/vendor-channel"
import * as Hex from "effect/encoding/Hex"

const ACTIVE_POINTER_SCHEMA_VERSION = "outer.runtime-pack-active.v2" as const
const RELEASE_INDEX_SCHEMA_VERSION = "outer.runtime-pack-release.v1" as const
const GENERATION_ANCHOR_SCHEMA_VERSION =
  "outer.runtime-pack-generation-anchor.v1" as const
const VERIFIED_TREE_SCHEMA_VERSION =
  "outer.runtime-pack-verified-tree.v1" as const
const QUARANTINE_RECORD_SCHEMA_VERSION =
  "outer.runtime-pack-quarantine.v1" as const
const MANAGED_REALIZATION_JOURNAL_SCHEMA_VERSION =
  "outer.runtime-pack-managed-realization-journal.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const Sha256ContentAddressSchema = Schema.TemplateLiteral([
  "sha256:",
  Schema.String,
]).check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/))
const decodeSha256ContentAddress = Schema.decodeUnknownSync(
  Sha256ContentAddressSchema,
)
const ActivePointerSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ACTIVE_POINTER_SCHEMA_VERSION),
  packId: NonEmptyStringSchema,
  target: RuntimePackProvisionTargetSchema,
  activeContentAddress: Sha256ContentAddressSchema,
  previousContentAddresses: Schema.Array(Sha256ContentAddressSchema),
  updatedAt: NonEmptyStringSchema,
})
const ReleaseIndexRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RELEASE_INDEX_SCHEMA_VERSION),
  candidateFingerprint: Sha256ContentAddressSchema,
  packId: NonEmptyStringSchema,
  target: RuntimePackProvisionTargetSchema,
  release: RuntimePackResolvedReleaseSchema,
  generationFingerprint: Sha256ContentAddressSchema,
  realizationRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  recordedAt: NonEmptyStringSchema,
})
const VerifiedTreeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(VERIFIED_TREE_SCHEMA_VERSION),
  generationFingerprint: Sha256ContentAddressSchema,
  signature: NonEmptyStringSchema,
})
const GenerationAnchorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GENERATION_ANCHOR_SCHEMA_VERSION),
  packId: NonEmptyStringSchema,
  generationFingerprint: Sha256ContentAddressSchema,
  treeFingerprint: Sha256ContentAddressSchema,
  recordedAt: NonEmptyStringSchema,
})
const QuarantineRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(QUARANTINE_RECORD_SCHEMA_VERSION),
  packId: NonEmptyStringSchema,
  contentAddress: Schema.NullOr(Sha256ContentAddressSchema),
  reason: NonEmptyStringSchema,
  quarantinedAt: NonEmptyStringSchema,
})
const ManagedRealizationJournalSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MANAGED_REALIZATION_JOURNAL_SCHEMA_VERSION),
  operationId: NonEmptyStringSchema,
  generationFingerprint: Sha256ContentAddressSchema,
  packId: NonEmptyStringSchema,
  state: Schema.Literals([
    "planned",
    "verified",
    "published",
    "activated",
    "failed",
  ]),
  updatedAt: NonEmptyStringSchema,
  failure: Schema.NullOr(NonEmptyStringSchema),
})

type ActivePointer = Schema.Schema.Type<typeof ActivePointerSchema>
type ReleaseIndexRecord = Schema.Schema.Type<typeof ReleaseIndexRecordSchema>
type GenerationAnchor = Schema.Schema.Type<typeof GenerationAnchorSchema>
type QuarantineRecord = Schema.Schema.Type<typeof QuarantineRecordSchema>
type ManagedRealizationJournal = Schema.Schema.Type<
  typeof ManagedRealizationJournalSchema
>
type VerifiedTree = Schema.Schema.Type<typeof VerifiedTreeSchema>
type RuntimePackStoreDocument =
  | ActivePointer
  | VerifiedTree
  | ReleaseIndexRecord
  | GenerationAnchor
  | QuarantineRecord
  | ManagedRealizationJournal
  | RuntimePackManagedGeneration

export class RuntimePackError extends Data.TaggedError("RuntimePackError")<{
  readonly code:
    | "invalid_document"
    | "unsupported_target"
    | "unsupported_recipe"
    | "incompatible"
    | "unavailable"
    | "offline"
    | "integrity_failed"
    | "interrupted"
    | "quarantined"
    | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

export type RuntimePackInventoryEntry = {
  readonly packId: string
  readonly target: RuntimePackProvisionTarget
  readonly activeContentAddress: `sha256:${string}`
  readonly previousContentAddresses: ReadonlyArray<`sha256:${string}`>
}

type RuntimePackManagedFetchRequest = {
  readonly url: string
  readonly maximumBytes: number
  readonly timeoutMilliseconds: number
}

type RuntimePackManagedFetchResponse = {
  readonly status: number
  readonly contentType: string | null
  readonly location: string | null
  readonly bytes: Uint8Array
}

type RuntimePackManagedRealizationCheckpoint =
  | "planned"
  | "verified"
  | "published"
  | "activated"

export type RuntimePackManagedRealization = {
  readonly privateRealizationRef: string
  readonly generationFingerprint: `sha256:${string}`
  readonly packId: string
  readonly version: string
  readonly provisionFingerprint: `sha256:${string}`
  readonly target: RuntimePackProvisionTarget
  readonly treeFingerprint: `sha256:${string}`
  readonly entrypointsFingerprint: `sha256:${string}`
  readonly release: RuntimePackResolvedRelease | null
  readonly entrypoints: ReadonlyArray<{
    readonly name: string
    readonly kind: "executable" | "module"
  }>
}

export type RuntimePackManagedProgress =
  | { readonly phase: "resolving" }
  | { readonly phase: "resolved"; readonly version: string }
  | {
      readonly phase: "downloading"
      readonly receivedBytes: number
      readonly totalBytes: number | null
      readonly interruption?: RuntimePackChannelDownloadInterruption
    }
  | { readonly phase: "verifying" }
  | { readonly phase: "extracting" }
  | { readonly phase: "publishing" }
  | {
      readonly phase: "activated"
      readonly generationFingerprint: `sha256:${string}`
    }
  | {
      readonly phase: "retained"
      readonly generationFingerprint: `sha256:${string}`
      readonly failure: RuntimePackError
    }

export type RuntimePackManagedRealizationRequest = {
  readonly provision: AdmittedRuntimePackProvision
  readonly target: RuntimePackProvisionTarget
  readonly policy: RuntimePackPolicy
  readonly progress?: (
    progress: RuntimePackManagedProgress,
  ) => Effect.Effect<void>
  readonly extraction?: <A, E, R>(
    extract: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

export type RuntimePackManagedPrivateResolution = {
  readonly readPaths?: ReadonlyArray<string>
  readonly executablePaths?: ReadonlyArray<string>
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
  readonly witnessFingerprint: `sha256:${string}`
}

export type RuntimePackServiceApi = {
  readonly inspectManaged: (input: {
    readonly provision: AdmittedRuntimePackProvision
    readonly target: RuntimePackProvisionTarget
  }) => Effect.Effect<RuntimePackManagedRealization | null, RuntimePackError>
  readonly realizeManaged: (
    input: RuntimePackManagedRealizationRequest,
  ) => Effect.Effect<RuntimePackManagedRealization, RuntimePackError>
  readonly repairManaged: (
    input: RuntimePackManagedRealizationRequest,
  ) => Effect.Effect<RuntimePackManagedRealization, RuntimePackError>
  readonly resolveManagedPrivate: (input: {
    readonly provision: AdmittedRuntimePackProvision
    readonly privateRealizationRef: string
    readonly entrypoint: string
  }) => Effect.Effect<RuntimePackManagedPrivateResolution, RuntimePackError>
  readonly quarantine: (input: {
    readonly packId: string
    readonly contentAddress?: `sha256:${string}` | null
    readonly reason: string
  }) => Effect.Effect<void, RuntimePackError>
  readonly collectGarbage: (options?: {
    readonly retainPrevious?: number
    readonly protectedContentAddresses?: ReadonlyArray<`sha256:${string}`>
    readonly onlyContentAddresses?: ReadonlyArray<`sha256:${string}`>
  }) => Effect.Effect<ReadonlyArray<`sha256:${string}`>, RuntimePackError>
  readonly retirePacks: (input: {
    readonly packIds: ReadonlyArray<string>
  }) => Effect.Effect<ReadonlyArray<`sha256:${string}`>, RuntimePackError>
  readonly inventory: Effect.Effect<
    ReadonlyArray<RuntimePackInventoryEntry>,
    RuntimePackError
  >
  readonly retireOtherTargets: (input: {
    readonly hostTarget: RuntimePackProvisionTarget
  }) => Effect.Effect<
    ReadonlyArray<RuntimePackInventoryEntry>,
    RuntimePackError
  >
  readonly resolveRecipeArtifact: (input: {
    readonly provision: RuntimePackProvision
    readonly target: RuntimePackProvisionTarget
    readonly entrypoint: string
  }) => Effect.Effect<RuntimePackRecipeArtifact, RuntimePackError>
}

export type RuntimePackRecipeArtifact = Omit<
  VmSetupArtifactIdentity,
  "packId" | "entrypoint"
>

export class RuntimePackService extends EffectContext.Service<
  RuntimePackService,
  RuntimePackServiceApi
>()("@outer/distro/RuntimePackService") {}

type RuntimePackServiceOptions = {
  readonly root: string
  readonly now?: () => Date
  readonly managedFetch?: (
    request: RuntimePackManagedFetchRequest,
  ) => Effect.Effect<RuntimePackManagedFetchResponse, RuntimePackError>
  readonly managedFetchStream?: (
    request: RuntimePackChannelStreamRequest,
  ) => Effect.Effect<
    RuntimePackChannelStreamResponse<RuntimePackError>,
    RuntimePackError,
    Scope.Scope
  >
  readonly managedCheckpoint?: (
    checkpoint: RuntimePackManagedRealizationCheckpoint,
    generationFingerprint: `sha256:${string}`,
  ) => Effect.Effect<void, RuntimePackError>
}

function runtimePackError(
  code: RuntimePackError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function runtimePackTargetKey(target: RuntimePackProvisionTarget) {
  return `${target.platform}-${target.architecture}-${target.compatibilityTier}`
}

function vendorChannelFailure(error: RuntimePackVendorChannelError) {
  const code: RuntimePackError["code"] =
    error.code === "unavailable" || error.code === "interrupted"
      ? "offline"
      : error.code === "no_stable_release" ||
          error.code === "below_floor" ||
          error.code === "at_or_above_ceiling" ||
          error.code === "incompatible"
        ? "incompatible"
        : error.code === "asset_too_large" || error.code === "size_mismatch"
          ? "integrity_failed"
          : "invalid_document"
  return runtimePackError(code, error.message, error)
}

function archiveFailure(error: BoundedArchiveError) {
  return runtimePackError(
    error.code === "integrity_failed" ? "integrity_failed" : "invalid_document",
    error.message,
    error,
  )
}

function streamFailure(message: string): (cause: unknown) => RuntimePackError {
  return (cause) =>
    cause instanceof RuntimePackError
      ? cause
      : cause instanceof RuntimePackVendorChannelError
        ? vendorChannelFailure(cause)
        : cause instanceof BoundedArchiveError
          ? archiveFailure(cause)
          : runtimePackError("io", message, cause)
}

function contentAddressDirectoryName(contentAddress: string) {
  return contentAddress.replace(/^sha256:/u, "")
}

function jsonBytes(value: RuntimePackStoreDocument) {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`)
}

function defaultManagedFetch(
  request: RuntimePackManagedFetchRequest,
): Effect.Effect<RuntimePackManagedFetchResponse, RuntimePackError> {
  return Effect.tryPromise({
    try: async (signal) => {
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal.addEventListener("abort", abort, { once: true })
      let idle = setTimeout(abort, request.timeoutMilliseconds)
      const touch = () => {
        clearTimeout(idle)
        idle = setTimeout(abort, request.timeoutMilliseconds)
      }
      try {
        const response = await fetch(request.url, {
          redirect: "manual",
          credentials: "omit",
          signal: controller.signal,
        })
        touch()
        const contentLength = response.headers.get("content-length")
        if (
          contentLength !== null &&
          (!/^\d+$/u.test(contentLength) ||
            Number(contentLength) > request.maximumBytes)
        ) {
          throw new Error("Response Content-Length exceeds the recipe bound.")
        }
        const chunks: Uint8Array[] = []
        let total = 0
        if (response.body) {
          const reader = response.body.getReader()
          while (true) {
            const chunk = await reader.read()
            touch()
            if (chunk.done) break
            total += chunk.value.byteLength
            if (total > request.maximumBytes) {
              await reader.cancel()
              throw new Error("Response body exceeds the recipe bound.")
            }
            chunks.push(chunk.value)
          }
        }
        const bytes = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        return {
          status: response.status,
          contentType: response.headers.get("content-type"),
          location: response.headers.get("location"),
          bytes,
        }
      } finally {
        clearTimeout(idle)
        signal.removeEventListener("abort", abort)
      }
    },
    catch: (cause) =>
      runtimePackError(
        "offline",
        `Managed runtime-pack source ${request.url} is unavailable.`,
        cause,
      ),
  })
}

function npmTarballUrl(packageName: string, version: string) {
  const encodedName = packageName.startsWith("@")
    ? packageName.replace("/", "%2F")
    : packageName
  const leaf = packageName.includes("/")
    ? packageName.slice(packageName.lastIndexOf("/") + 1)
    : packageName
  return `https://registry.npmjs.org/${encodedName}/-/${leaf}-${version}.tgz`
}

export function runtimePackServiceLayer(options: RuntimePackServiceOptions) {
  return Layer.effect(
    RuntimePackService,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const streamingHash = yield* StreamingHash
      const bundledArtifacts = yield* Effect.serviceOption(
        RuntimeExecutableTargetArtifacts,
      )
      const path = yield* Path
      const semaphore = yield* makePermitsInTurn(1)
      const targetLocks = makeKeyedPermits()
      const managedFetch = options.managedFetch ?? defaultManagedFetch
      const managedFetchStream: RuntimePackChannelFetchStream<
        RuntimePackError | RuntimePackVendorChannelError
      > = options.managedFetchStream ?? defaultManagedFetchStream
      const now = options.now ?? (() => new Date())
      const root = path.resolve(options.root)
      const casRoot = runtimePackContentRoot(path, root)
      const activeRoot = path.join(root, "active")
      const stagingRoot = path.join(root, "staging")
      const quarantineRoot = path.join(root, "quarantine")
      const releasesRoot = path.join(root, "releases")
      const generationAnchorsRoot = path.join(root, "generation-anchors")
      const verifiedTreesRoot = path.join(root, "verified-trees")
      const managedRealizationJournalRoot = path.join(
        root,
        "managed-realization-journal",
      )
      const decodeActivePointerJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(ActivePointerSchema),
        { onExcessProperty: "error" },
      )
      const decodeReleaseIndexRecordJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(ReleaseIndexRecordSchema),
        { onExcessProperty: "error" },
      )
      const decodeVerifiedTreeJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(VerifiedTreeSchema),
        { onExcessProperty: "error" },
      )
      const decodeGenerationAnchorJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(GenerationAnchorSchema),
        { onExcessProperty: "error" },
      )
      const decodeQuarantineRecordJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(QuarantineRecordSchema),
        { onExcessProperty: "error" },
      )
      const decodeManagedRealizationJournalJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(ManagedRealizationJournalSchema),
        { onExcessProperty: "error" },
      )
      const decodeManagedGenerationJson = Schema.decodeUnknownEffect(
        Schema.fromJsonString(RuntimePackManagedGenerationSchema),
        { onExcessProperty: "error" },
      )

      const ensureRoots = Effect.forEach(
        [
          casRoot,
          activeRoot,
          stagingRoot,
          quarantineRoot,
          releasesRoot,
          generationAnchorsRoot,
          managedRealizationJournalRoot,
        ],
        (directory) => fileSystem.makeDirectory(directory, { recursive: true }),
        { discard: true },
      ).pipe(
        Effect.mapError((cause) =>
          runtimePackError(
            "io",
            "Runtime-pack store roots could not be created.",
            cause,
          ),
        ),
      )

      const readJsonSchema = <A>(
        filePath: string,
        decode: (source: string) => Effect.Effect<A, Error>,
      ): Effect.Effect<A, RuntimePackError> =>
        fileSystem.readFileString(filePath).pipe(
          Effect.mapError((cause) =>
            runtimePackError(
              "io",
              `Runtime-pack state ${filePath} could not be read.`,
              cause,
            ),
          ),
          Effect.flatMap((source) =>
            decode(source).pipe(
              Effect.mapError((cause) =>
                runtimePackError(
                  "invalid_document",
                  `Runtime-pack state ${filePath} is malformed.`,
                  cause,
                ),
              ),
            ),
          ),
        )

      const writeJsonAtomic = (
        filePath: string,
        value: RuntimePackStoreDocument,
      ) =>
        Effect.gen(function* () {
          yield* fileSystem.makeDirectory(path.dirname(filePath), {
            recursive: true,
          })
          const temporary = `${filePath}.${crypto.randomUUID()}.tmp`
          yield* Effect.gen(function* () {
            yield* fileSystem.writeFile(temporary, jsonBytes(value))
            yield* fileSystem.chmod(temporary, 0o600)
            yield* fileSystem.rename(temporary, filePath)
          }).pipe(
            Effect.onError(() =>
              fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore),
            ),
          )
        }).pipe(
          Effect.mapError((cause) =>
            runtimePackError(
              "io",
              `Runtime-pack state ${filePath} could not be written atomically.`,
              cause,
            ),
          ),
        )

      const activePointerPath = (
        packId: string,
        target: RuntimePackProvisionTarget,
      ) => path.join(activeRoot, packId, `${runtimePackTargetKey(target)}.json`)
      const releaseIndexPath = (candidateFingerprint: string) =>
        path.join(
          releasesRoot,
          `${contentAddressDirectoryName(candidateFingerprint)}.json`,
        )
      const locked = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        semaphore.withPermit(effect)
      const withTargetLock = <A, E, R>(
        packId: string,
        target: RuntimePackProvisionTarget,
        effect: Effect.Effect<A, E, R>,
      ) =>
        Effect.suspend(() =>
          targetLocks.withPermit(
            `${packId}/${runtimePackTargetKey(target)}`,
            effect,
          ),
        )
      const generationRoot = (contentAddress: string) =>
        path.join(casRoot, contentAddressDirectoryName(contentAddress))
      const generationFilesRoot = (contentAddress: string) =>
        path.join(generationRoot(contentAddress), "files")
      const managedGenerationMetadataPath = (generationFingerprint: string) =>
        path.join(
          generationRoot(generationFingerprint),
          "managed-generation.json",
        )
      const generationAnchorPath = (generationFingerprint: string) =>
        path.join(
          generationAnchorsRoot,
          `${contentAddressDirectoryName(generationFingerprint)}.json`,
        )
      const managedRealizationJournalPath = (generationFingerprint: string) =>
        path.join(
          managedRealizationJournalRoot,
          `${contentAddressDirectoryName(generationFingerprint)}.json`,
        )

      const managedFingerprintFromPrivateReference = (reference: string) =>
        Effect.try({
          try: () => {
            if (!/^rpk_[A-Za-z0-9_-]{43}$/u.test(reference)) {
              throw new Error(
                "Private managed realization reference is malformed.",
              )
            }
            const encoded = reference.slice("rpk_".length)
            const bytes = Buffer.from(encoded, "base64url")
            if (
              bytes.byteLength !== 32 ||
              bytes.toString("base64url") !== encoded
            ) {
              throw new Error(
                "Private managed realization reference is not canonical.",
              )
            }
            return `sha256:${bytes.toString("hex")}` as const
          },
          catch: (cause) =>
            runtimePackError(
              "invalid_document",
              "Private managed realization reference is invalid.",
              cause,
            ),
        })

      const readActivePointer = (
        packId: string,
        target: RuntimePackProvisionTarget,
      ) =>
        fileSystem.exists(activePointerPath(packId, target)).pipe(
          Effect.mapError((cause) =>
            runtimePackError(
              "io",
              `Runtime-pack active pointer for "${packId}" could not be inspected.`,
              cause,
            ),
          ),
          Effect.flatMap((exists) =>
            exists
              ? readJsonSchema(
                  activePointerPath(packId, target),
                  decodeActivePointerJson,
                )
              : Effect.succeed(null),
          ),
        )

      const quarantineRecords = Effect.gen(function* () {
        yield* ensureRoots
        const entries = yield* fileSystem.readDirectory(quarantineRoot)
        return yield* Effect.forEach(
          entries.filter((entry) => entry.endsWith(".json")),
          (entry) =>
            readJsonSchema(
              path.join(quarantineRoot, entry),
              decodeQuarantineRecordJson,
            ),
          { concurrency: "unbounded" },
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackError
            ? cause
            : runtimePackError(
                "io",
                "Runtime-pack quarantine inventory could not be read.",
                cause,
              ),
        ),
      )

      const writeQuarantineRecord = (input: {
        readonly packId: string
        readonly contentAddress?: `sha256:${string}` | null
        readonly reason: string
      }) =>
        Effect.gen(function* () {
          yield* ensureRoots
          const record: QuarantineRecord = {
            schemaVersion: QUARANTINE_RECORD_SCHEMA_VERSION,
            packId: input.packId,
            contentAddress: input.contentAddress ?? null,
            reason: input.reason.trim() || "Runtime pack was refused.",
            quarantinedAt: now().toISOString(),
          }
          yield* writeJsonAtomic(
            path.join(quarantineRoot, `${crypto.randomUUID()}.json`),
            record,
          )
        })

      const managedRealizationFromGeneration = (
        generation: RuntimePackManagedGeneration,
      ): RuntimePackManagedRealization => ({
        privateRealizationRef: generation.privateRealizationRef,
        generationFingerprint: decodeSha256ContentAddress(
          generation.generationFingerprint,
        ),
        packId: generation.packId,
        version: generation.version,
        provisionFingerprint: decodeSha256ContentAddress(
          generation.provisionFingerprint,
        ),
        target: generation.target,
        treeFingerprint: decodeSha256ContentAddress(generation.treeFingerprint),
        entrypointsFingerprint: decodeSha256ContentAddress(
          generation.entrypointsFingerprint,
        ),
        release: generation.release ?? null,
        entrypoints: generation.entrypoints.map(({ name, kind }) => ({
          name,
          kind,
        })),
      })

      const writeManagedRealizationJournal = (input: {
        readonly generationFingerprint: `sha256:${string}`
        readonly packId: string
        readonly state: RuntimePackManagedRealizationCheckpoint | "failed"
        readonly failure?: string | null
      }) =>
        writeJsonAtomic(
          managedRealizationJournalPath(input.generationFingerprint),
          {
            schemaVersion: MANAGED_REALIZATION_JOURNAL_SCHEMA_VERSION,
            operationId: `realize:${input.generationFingerprint}`,
            generationFingerprint: input.generationFingerprint,
            packId: input.packId,
            state: input.state,
            updatedAt: now().toISOString(),
            failure: input.failure ?? null,
          } satisfies Schema.Schema.Type<
            typeof ManagedRealizationJournalSchema
          >,
        ).pipe(
          Effect.andThen(
            input.state === "failed"
              ? Effect.void
              : (options.managedCheckpoint?.(
                  input.state,
                  input.generationFingerprint,
                ) ?? Effect.void),
          ),
        )

      const managedRecoveryJournalAddresses = Effect.gen(function* () {
        const protectedAddresses = new Set<`sha256:${string}`>()
        for (const entry of yield* fileSystem.readDirectory(
          managedRealizationJournalRoot,
        )) {
          if (entry.endsWith(".tmp")) continue
          if (!/^[a-f0-9]{64}\.json$/u.test(entry)) {
            return yield* Effect.fail(
              runtimePackError(
                "invalid_document",
                `Runtime-pack realization journal ${entry} is malformed.`,
              ),
            )
          }
          const journalPath = path.join(managedRealizationJournalRoot, entry)
          const journal = yield* readJsonSchema(
            journalPath,
            decodeManagedRealizationJournalJson,
          )
          if (
            entry !==
              `${contentAddressDirectoryName(journal.generationFingerprint)}.json` ||
            journal.operationId !== `realize:${journal.generationFingerprint}`
          ) {
            return yield* Effect.fail(
              runtimePackError(
                "invalid_document",
                `Runtime-pack realization journal ${journalPath} does not match its store identity.`,
              ),
            )
          }
          if (
            journal.state === "published" ||
            (journal.state === "failed" &&
              journal.failure?.startsWith("interrupted:") === true)
          ) {
            protectedAddresses.add(journal.generationFingerprint)
          }
        }
        return protectedAddresses
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackError
            ? cause
            : runtimePackError(
                "io",
                "Runtime-pack realization journals could not be inspected for recovery roots.",
                cause,
              ),
        ),
      )

      const assertManagedPolicy = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly policy: RuntimePackPolicy
      }) =>
        Effect.gen(function* () {
          const policy = yield* decodeRuntimePackPolicy(input.policy).pipe(
            Effect.mapError((cause) =>
              runtimePackError(
                "invalid_document",
                "Managed runtime-pack policy is malformed.",
                cause,
              ),
            ),
          )
          if (
            input.provision.revoked ||
            !policy.modeOrder.includes("managed")
          ) {
            return yield* Effect.fail(
              runtimePackError(
                "quarantined",
                `Managed realization of ${input.provision.packId} is not admitted by current policy.`,
              ),
            )
          }
          return undefined
        })

      const decodeManagedProvision = (input: AdmittedRuntimePackProvision) =>
        decodeAdmittedRuntimePackProvision(input).pipe(
          Effect.mapError((cause) =>
            runtimePackError(
              "invalid_document",
              "Managed realization requires a strict admitted provision.",
              cause,
            ),
          ),
        )

      const readManagedGenerationMetadata = (
        generationFingerprint: `sha256:${string}`,
      ) =>
        Effect.gen(function* () {
          if (
            !(yield* fileSystem.exists(
              managedGenerationMetadataPath(generationFingerprint),
            ))
          ) {
            return yield* Effect.fail(
              runtimePackError(
                "invalid_document",
                `Managed generation ${generationFingerprint} has no current admitted-generation metadata.`,
              ),
            )
          }
          return yield* readJsonSchema(
            managedGenerationMetadataPath(generationFingerprint),
            decodeManagedGenerationJson,
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "io",
                  `Managed generation ${generationFingerprint} could not be read.`,
                  cause,
                ),
          ),
        )

      const provisionAtRealization = (
        provision: AdmittedRuntimePackProvision,
        generation: RuntimePackManagedGeneration,
      ): AdmittedRuntimePackProvision => ({
        ...provision,
        providerArtifactFingerprint: generation.providerArtifactFingerprint,
        admittedCompositionFingerprint:
          generation.admittedCompositionFingerprint,
      })

      const expectedManagedGeneration = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackProvisionTarget
        readonly generation: RuntimePackManagedGeneration
      }) =>
        Effect.gen(function* () {
          const managedTarget = selectManagedRuntimePackTarget(
            input.provision,
            input.target,
          )
          if (!managedTarget) {
            return yield* Effect.fail(
              runtimePackError(
                "unsupported_target",
                `Provision ${input.provision.packId} has no admitted managed recipe for this computer.`,
              ),
            )
          }
          const provision = provisionAtRealization(
            input.provision,
            input.generation,
          )
          if (!isRuntimePackChannelManagedTarget(managedTarget))
            return runtimePackManagedGenerationIdentity({
              provision,
              target: managedTarget,
              realizationRevision: input.generation.realizationRevision,
            })
          const release = input.generation.release
          if (
            release === undefined ||
            !runtimePackRecordedReleaseMatchesRecipe(
              managedTarget.source,
              release,
            )
          ) {
            return yield* Effect.fail(
              runtimePackError(
                "integrity_failed",
                `Managed generation ${input.generation.generationFingerprint} has no vendor release recorded from its admitted recipe.`,
              ),
            )
          }
          return yield* runtimePackChannelGenerationIdentity({
            provision,
            target: managedTarget,
            release,
            realizationRevision: input.generation.realizationRevision,
            files: input.generation.files,
          }).pipe(
            Effect.mapError((cause) =>
              runtimePackError("integrity_failed", cause.message, cause),
            ),
          )
        })

      const readGenerationAnchor = (
        generationFingerprint: `sha256:${string}`,
      ) =>
        fileSystem.exists(generationAnchorPath(generationFingerprint)).pipe(
          Effect.mapError((cause) =>
            runtimePackError(
              "io",
              `Runtime-pack generation anchor ${generationFingerprint} could not be inspected.`,
              cause,
            ),
          ),
          Effect.flatMap((exists) =>
            exists
              ? readJsonSchema(
                  generationAnchorPath(generationFingerprint),
                  decodeGenerationAnchorJson,
                ).pipe(
                  Effect.map((anchor) =>
                    anchor.generationFingerprint === generationFingerprint
                      ? anchor
                      : null,
                  ),
                  Effect.catch((error) =>
                    error.code === "invalid_document"
                      ? Effect.succeed(null)
                      : Effect.fail(error),
                  ),
                )
              : Effect.succeed(null),
          ),
        )

      const writeGenerationAnchor = (
        generation: Pick<
          RuntimePackManagedGeneration,
          "packId" | "generationFingerprint" | "treeFingerprint"
        >,
      ) =>
        writeJsonAtomic(
          generationAnchorPath(generation.generationFingerprint),
          {
            schemaVersion: GENERATION_ANCHOR_SCHEMA_VERSION,
            packId: generation.packId,
            generationFingerprint: decodeSha256ContentAddress(
              generation.generationFingerprint,
            ),
            treeFingerprint: decodeSha256ContentAddress(
              generation.treeFingerprint,
            ),
            recordedAt: now().toISOString(),
          } satisfies GenerationAnchor,
        )

      const verifiedManagedTrees = new Map<string, string>()
      const verifiedTreePath = (generationFingerprint: string) =>
        path.join(
          verifiedTreesRoot,
          `${contentAddressDirectoryName(generationFingerprint)}.json`,
        )
      const verifiedTreeSignature = (
        generationFingerprint: `sha256:${string}`,
      ) =>
        Effect.gen(function* () {
          const held = verifiedManagedTrees.get(generationFingerprint)
          if (held !== undefined) return held
          const filePath = verifiedTreePath(generationFingerprint)
          if (
            !(yield* fileSystem
              .exists(filePath)
              .pipe(Effect.orElseSucceed(() => false)))
          )
            return null
          return yield* readJsonSchema(filePath, decodeVerifiedTreeJson).pipe(
            Effect.map((record) =>
              record.generationFingerprint === generationFingerprint
                ? record.signature
                : null,
            ),
            Effect.orElseSucceed(() => null),
          )
        })
      const rememberVerifiedTree = (
        generationFingerprint: `sha256:${string}`,
        signature: string,
      ) =>
        Effect.sync(() => {
          verifiedManagedTrees.set(generationFingerprint, signature)
        }).pipe(
          Effect.andThen(
            writeJsonAtomic(verifiedTreePath(generationFingerprint), {
              schemaVersion: VERIFIED_TREE_SCHEMA_VERSION,
              generationFingerprint,
              signature,
            } satisfies VerifiedTree),
          ),
        )
      const verifyManagedGeneration = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackProvisionTarget
        readonly generationFingerprint: `sha256:${string}`
      }) =>
        Effect.gen(function* () {
          if (!selectManagedRuntimePackTarget(input.provision, input.target)) {
            return yield* Effect.fail(
              runtimePackError(
                "unsupported_target",
                `Provision ${input.provision.packId} has no admitted managed recipe for this computer.`,
              ),
            )
          }
          const generation = yield* readManagedGenerationMetadata(
            input.generationFingerprint,
          )
          const expected = yield* expectedManagedGeneration({
            provision: input.provision,
            target: input.target,
            generation,
          })
          if (expected.generationFingerprint !== input.generationFingerprint) {
            return yield* Effect.fail(
              runtimePackError(
                "integrity_failed",
                `Managed generation ${input.generationFingerprint} is not authorized by the current recipe.`,
              ),
            )
          }
          const {
            realizedAt: _realizedAt,
            contentsChecked: _contentsChecked,
            ...actualIdentity
          } = generation
          if (
            "release" in expected
              ? !runtimePackManagedGenerationIdentityEquals(
                  actualIdentity,
                  expected,
                )
              : JSON.stringify(actualIdentity) !== JSON.stringify(expected)
          ) {
            return yield* Effect.fail(
              runtimePackError(
                "integrity_failed",
                `Managed generation ${input.generationFingerprint} does not match the current admitted recipe facts.`,
              ),
            )
          }
          if ("release" in expected) {
            const anchor = yield* readGenerationAnchor(
              input.generationFingerprint,
            )
            if (
              anchor === null ||
              anchor.packId !== generation.packId ||
              anchor.treeFingerprint !== expected.treeFingerprint
            ) {
              return yield* Effect.fail(
                runtimePackError(
                  "integrity_failed",
                  `Managed generation ${input.generationFingerprint} tree is not bound by its recorded anchor.`,
                ),
              )
            }
          }
          const records = yield* quarantineRecords
          if (
            records.some(
              (record) =>
                record.packId === generation.packId &&
                (record.contentAddress === null ||
                  record.contentAddress === generation.generationFingerprint),
            )
          ) {
            return yield* Effect.fail(
              runtimePackError(
                "quarantined",
                `Managed generation ${input.generationFingerprint} is quarantined.`,
              ),
            )
          }
          const tree = {
            root: generationFilesRoot(input.generationFingerprint),
            generation: expected,
          }
          const signature = yield* runtimePackManagedTreeSignature(tree).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
            Effect.mapError((cause) =>
              runtimePackError(
                "integrity_failed",
                `Managed generation ${input.generationFingerprint} files could not be read.`,
                cause,
              ),
            ),
          )
          if (
            (yield* verifiedTreeSignature(input.generationFingerprint)) !==
            signature
          ) {
            yield* verifyRuntimePackManagedDirectory(tree).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
              Effect.provideService(StreamingHash, streamingHash),
              Effect.mapError((cause) =>
                runtimePackError(
                  "integrity_failed",
                  `Managed generation ${input.generationFingerprint} failed complete tree verification.`,
                  cause,
                ),
              ),
            )
            yield* rememberVerifiedTree(input.generationFingerprint, signature)
          } else
            verifiedManagedTrees.set(input.generationFingerprint, signature)
          return generation
        })

      const bytesClonedOnStoreVolume = (input: {
        readonly sourceRoot: string
        readonly files: ReadonlyArray<{
          readonly path: string
          readonly bytes: number
        }>
      }) =>
        Effect.gen(function* () {
          if (process.platform !== "darwin") return 0
          const store = yield* fileSystem.stat(root)
          let cloned = 0
          for (const file of input.files) {
            const source = yield* fileSystem
              .stat(path.join(input.sourceRoot, file.path))
              .pipe(Effect.option)
            if (Option.isSome(source) && source.value.dev === store.dev)
              cloned += file.bytes
          }
          return cloned
        }).pipe(Effect.orElseSucceed(() => 0))

      const requireStoreSpace = (input: {
        readonly packId: string
        readonly bytes: number
      }) =>
        requireVolumeSpace({
          path: stagingRoot,
          bytes: input.bytes,
          purpose: `Realizing ${input.packId}`,
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            cause.code === "storage_insufficient"
              ? runtimePackError("unavailable", cause.message)
              : runtimePackError(
                  "io",
                  "The runtime-pack store volume could not be inspected.",
                  cause,
                ),
          ),
        )

      const cloneIntoStaging = (input: {
        readonly from: string
        readonly stagedFiles: string
        readonly relative: string
      }) =>
        Effect.gen(function* () {
          const destination = yield* stagedFilePath(
            input.stagedFiles,
            input.relative,
          )
          yield* fileSystem.makeDirectory(path.dirname(destination), {
            recursive: true,
          })
          yield* fileSystem.copyFile(input.from, destination)
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "unavailable",
                  `Managed file ${input.relative} could not be cloned from ${input.from}.`,
                  cause,
                ),
          ),
        )

      const readStagedChunks = (filePath: string) =>
        Effect.gen(function* () {
          const file = yield* fileSystem.open(filePath, { flag: "r" })
          const buffer = new Uint8Array(1024 * 1024)
          return file
            .read(buffer)
            .pipe(
              Effect.map((size) => (size === 0 ? null : buffer.slice(0, size))),
            )
        })

      const openArchiveReader = (filePath: string) =>
        Effect.gen(function* () {
          const file = yield* fileSystem.open(filePath, { flag: "r" })
          const info = yield* file.stat
          return {
            byteLength: Number(info.size),
            readAt: (offset: number, length: number) =>
              Effect.gen(function* () {
                const buffer = new Uint8Array(length)
                yield* file.seek(BigInt(offset), "start")
                let filled = 0
                while (filled < length) {
                  const read = yield* file.read(buffer.subarray(filled))
                  if (read === 0)
                    return yield* Effect.fail(
                      runtimePackError(
                        "io",
                        `Managed archive ${filePath} ended before byte ${offset + length}.`,
                      ),
                    )
                  filled += read
                }
                return buffer
              }),
          }
        })

      const stageArchiveMembers = (input: {
        readonly identity: RuntimePackStaticManagedGenerationIdentity
        readonly source: Extract<
          RuntimePackStaticManagedGenerationIdentity["source"],
          { readonly kind: "https-archive" | "npm-package" }
        >
        readonly assetPath: string
        readonly stagedFiles: string
      }) =>
        Effect.scoped(
          Effect.gen(function* () {
            const ioFailure = streamFailure(
              `Managed archive for ${input.identity.packId} could not be extracted.`,
            )
            const archiveRoot =
              input.source.kind === "npm-package" ? "package/" : ""
            const byArchivePath = new Map(
              input.identity.files.map(
                (file) => [`${archiveRoot}${file.path}`, file] as const,
              ),
            )
            const maximumExpandedBytes =
              input.identity.totalBytes +
              512 * (input.identity.files.length * 2 + 32) +
              1_024
            const collect = makeTransferCollector()
            const sink = {
              open: (member: BoundedArchiveMember) =>
                Effect.gen(function* () {
                  const declared = byArchivePath.get(member.archivePath)
                  if (declared === undefined)
                    return yield* Effect.fail(
                      runtimePackError(
                        "invalid_document",
                        `Managed archive member ${member.archivePath} is undeclared.`,
                      ),
                    )
                  const destination = yield* stagedFilePath(
                    input.stagedFiles,
                    declared.path,
                  )
                  yield* fileSystem.makeDirectory(path.dirname(destination), {
                    recursive: true,
                  })
                  const output = yield* openSparseFile(destination, 0o600)
                  const hasher = yield* streamingHash.makeSha256
                  return {
                    write: (bytes: Uint8Array) =>
                      hasher
                        .update(bytes)
                        .pipe(
                          Effect.andThen(output.write(bytes)),
                          Effect.andThen(collect(bytes.byteLength)),
                          Effect.mapError(ioFailure),
                        ),
                    close: Effect.gen(function* () {
                      yield* output.finish.pipe(Effect.mapError(ioFailure))
                      const digest = `sha256:${Hex.encode(
                        yield* hasher.finalize.pipe(Effect.mapError(ioFailure)),
                      )}`
                      return yield* digest === declared.sha256
                        ? Effect.void
                        : Effect.fail(
                            runtimePackError(
                              "integrity_failed",
                              `Managed archive member ${member.archivePath} does not match its digest.`,
                            ),
                          )
                    }),
                  }
                }).pipe(Effect.mapError(ioFailure)),
            }
            if (
              input.source.kind === "https-archive" &&
              input.source.mediaType === "application/zip"
            ) {
              const archive = yield* openArchiveReader(input.assetPath)
              yield* extractBoundedZipMembers({
                byteLength: archive.byteLength,
                readAt: (offset, length) =>
                  archive
                    .readAt(offset, length)
                    .pipe(Effect.mapError(ioFailure)),
                include: new Set(byArchivePath.keys()),
                maximumExpandedBytes,
                maximumStoredBytes: input.identity.totalBytes,
                sink,
              }).pipe(Effect.mapError(ioFailure))
              return
            }
            yield* extractBoundedTarMembers({
              read: (yield* readStagedChunks(input.assetPath)).pipe(
                Effect.mapError(ioFailure),
              ),
              compression:
                input.source.kind === "npm-package" ||
                input.source.mediaType === "application/gzip"
                  ? "gzip"
                  : "none",
              include: new Set(byArchivePath.keys()),
              maximumExpandedBytes,
              maximumStoredBytes: input.identity.totalBytes,
              sink,
            }).pipe(Effect.mapError(ioFailure))
          }),
        ).pipe(
          Effect.mapError(streamFailure("Managed archive staging failed.")),
        )

      const verifiedFilesByDigest = Effect.gen(function* () {
        const held = new Map<string, string>()
        const entries = yield* fileSystem
          .readDirectory(casRoot)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const quarantined = yield* quarantineRecords.pipe(
          Effect.orElseSucceed(() => []),
        )
        for (const entry of [...entries].sort()) {
          const contentAddress = `sha256:${entry}` as const
          const metadata = yield* readManagedGenerationMetadata(
            contentAddress,
          ).pipe(Effect.option)
          if (
            Option.isNone(metadata) ||
            metadata.value.contentsChecked !== true
          )
            continue
          if (
            quarantined.some(
              (record) =>
                record.packId === metadata.value.packId &&
                (record.contentAddress === null ||
                  record.contentAddress === contentAddress),
            )
          )
            continue
          for (const file of metadata.value.files)
            if (!held.has(file.sha256))
              held.set(
                file.sha256,
                path.join(generationFilesRoot(contentAddress), file.path),
              )
        }
        return held
      })

      const cloneHeldFile = (input: {
        readonly from: string
        readonly destination: string
        readonly bytes: number
      }) =>
        Effect.gen(function* () {
          yield* fileSystem.copyFile(input.from, input.destination)
          if (
            Number((yield* fileSystem.stat(input.destination)).size) ===
            input.bytes
          )
            return true
          yield* fileSystem.remove(input.destination, { force: true })
          return false
        }).pipe(Effect.orElseSucceed(() => false))

      const unpackFileObject = (input: {
        readonly objectPath: string
        readonly destination: string
        readonly encoding: "gzip" | "identity"
        readonly objectSha256: string
        readonly maximumBytes: number
      }) =>
        input.encoding === "identity"
          ? fileSystem.rename(input.objectPath, input.destination).pipe(
              Effect.andThen(fileSystem.stat(input.destination)),
              Effect.map((info) => ({
                bytes: Number(info.size),
                sha256: input.objectSha256,
              })),
            )
          : Effect.scoped(
              Effect.gen(function* () {
                const read = yield* gunzipByteSource(
                  yield* readStagedChunks(input.objectPath),
                )
                const output = yield* openSparseFile(input.destination, 0o600)
                const hasher = yield* streamingHash.makeSha256
                let written = 0
                for (;;) {
                  const chunk = yield* read
                  if (chunk === null) break
                  yield* hasher.update(chunk)
                  written += chunk.byteLength
                  if (written > input.maximumBytes)
                    return yield* Effect.fail(
                      runtimePackError(
                        "integrity_failed",
                        `Managed file object for ${input.destination} expands past its declared size.`,
                      ),
                    )
                  yield* output.write(chunk)
                }
                yield* output.finish
                yield* fileSystem.remove(input.objectPath, { force: true })
                return {
                  bytes: written,
                  sha256: `sha256:${Hex.encode(yield* hasher.finalize)}`,
                }
              }),
            )

      const stageFileObjects = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly identity: RuntimePackStaticManagedGenerationIdentity
        readonly source: Extract<
          RuntimePackStaticManagedSource,
          { readonly kind: "https-objects" }
        >
        readonly staging: string
        readonly stagedFiles: string
      }) =>
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis
          const held = yield* verifiedFilesByDigest
          const missing: Array<{
            readonly file: RuntimePackStaticManagedGenerationIdentity["files"][number]
            readonly destination: string
          }> = []
          for (const file of input.identity.files) {
            const destination = yield* stagedFilePath(
              input.stagedFiles,
              file.path,
            )
            yield* fileSystem.makeDirectory(path.dirname(destination), {
              recursive: true,
            })
            const from = held.get(file.sha256)
            if (
              from === undefined ||
              !(yield* cloneHeldFile({
                from,
                destination,
                bytes: file.bytes,
              }))
            )
              missing.push({ file, destination })
          }
          const objects = missing.map((entry) => {
            const object = input.source.objects.find(
              (candidate) => candidate.path === entry.file.path,
            )
            return object === undefined ? null : { ...entry, object }
          })
          const fetches = objects.filter((entry) => entry !== null)
          if (fetches.length !== objects.length)
            return yield* Effect.fail(
              runtimePackError(
                "invalid_document",
                `Managed source for ${input.identity.packId} names no file object for a file it needs.`,
              ),
            )
          const totalBytes = fetches.reduce(
            (total, entry) => total + entry.object.bytes,
            0,
          )
          yield* Effect.logInfo(
            `Runtime pack ${input.identity.packId} ${input.identity.version} reuses ${input.identity.files.length - fetches.length} of ${input.identity.files.length} files this computer holds (cloned in ${String((yield* Clock.currentTimeMillis) - startedAt)} ms) and downloads ${fetches.length} (${totalBytes} bytes).`,
          )
          let fetchedBytes = 0
          for (const [index, entry] of fetches.entries()) {
            const objectPath = path.join(
              input.staging,
              `object-${String(index)}.download`,
            )
            const before = fetchedBytes
            const downloaded = yield* managedFetchToFile({
              fetchStream: managedFetchStream,
              url: entry.object.url,
              redirectOrigins: input.source.redirectOrigins,
              acceptedContentTypes: [
                "application/gzip",
                "application/octet-stream",
              ],
              destination: objectPath,
              maximumBytes: entry.object.bytes,
              expectedBytes: entry.object.bytes,
              idleTimeoutMilliseconds: 30_000,
              onProgress: (progress) =>
                emitProgress(input.request, {
                  phase: "downloading",
                  receivedBytes: before + progress.receivedBytes,
                  totalBytes,
                  ...(progress.interruption === undefined
                    ? {}
                    : { interruption: progress.interruption }),
                }),
            }).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(StreamingHash, streamingHash),
              Effect.mapError(
                streamFailure(
                  `Managed file ${entry.file.path} of ${input.identity.packId} could not be downloaded.`,
                ),
              ),
            )
            if (downloaded.sha256 !== entry.object.sha256)
              return yield* Effect.fail(
                runtimePackError(
                  "integrity_failed",
                  `Managed file object ${entry.object.url} does not match its digest.`,
                ),
              )
            fetchedBytes += downloaded.bytes
            const unpacked = yield* unpackFileObject({
              objectPath,
              destination: entry.destination,
              encoding: entry.object.encoding,
              objectSha256: downloaded.sha256,
              maximumBytes: entry.file.bytes,
            })
            if (
              unpacked.bytes !== entry.file.bytes ||
              unpacked.sha256 !== entry.file.sha256
            )
              return yield* Effect.fail(
                runtimePackError(
                  "integrity_failed",
                  `Managed file ${entry.file.path} of ${input.identity.packId} does not match its digest.`,
                ),
              )
          }
          return yield* Effect.void
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "io",
                  `Managed files of ${input.identity.packId} could not be staged.`,
                  cause,
                ),
          ),
        )

      const stageStaticManagedSource = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly identity: RuntimePackStaticManagedGenerationIdentity
        readonly staging: string
        readonly stagedFiles: string
      }) =>
        Effect.gen(function* () {
          const source = input.identity.source
          if (source.kind === "https-objects")
            return yield* stageFileObjects({ ...input, source })
          if (source.kind === "local-directory") {
            for (const file of input.identity.files)
              yield* cloneIntoStaging({
                from: path.join(source.path, file.path),
                stagedFiles: input.stagedFiles,
                relative: file.path,
              })
            return yield* Effect.void
          }
          if (source.kind === "bundled-runtime-executable") {
            if (Option.isNone(bundledArtifacts))
              return yield* Effect.fail(
                runtimePackError(
                  "unavailable",
                  "The bundled runtime artifact owner is unavailable.",
                ),
              )
            const artifact = yield* bundledArtifacts.value
              .resolve(input.identity.target)
              .pipe(
                Effect.mapError((cause) =>
                  runtimePackError(
                    "integrity_failed",
                    "The bundled runtime artifact could not be verified.",
                    cause,
                  ),
                ),
              )
            if (
              artifact.manifest.identity.sha256 !== source.sha256 ||
              artifact.manifest.identity.platform !==
                input.identity.target.platform ||
              artifact.manifest.identity.architecture !==
                input.identity.target.architecture ||
              artifact.manifest.identity.compatibilityTier !==
                input.identity.target.compatibilityTier ||
              artifact.manifest.byteCount !== source.bytes
            )
              return yield* Effect.fail(
                runtimePackError(
                  "integrity_failed",
                  "The bundled runtime executable changed after provision admission.",
                ),
              )
            yield* cloneIntoStaging({
              from: artifact.executablePath,
              stagedFiles: input.stagedFiles,
              relative: "bin/outer",
            })
            return yield* Effect.void
          }
          const assetPath = path.join(input.staging, "asset.download")
          const downloaded = yield* managedFetchToFile({
            fetchStream: managedFetchStream,
            url:
              source.kind === "npm-package"
                ? npmTarballUrl(source.packageName, source.version)
                : source.url,
            redirectOrigins:
              source.kind === "https-archive"
                ? source.redirectOrigins
                : undefined,
            acceptedContentTypes:
              source.kind === "npm-package"
                ? ["application/gzip", "application/octet-stream"]
                : [source.mediaType, "application/octet-stream"],
            destination: assetPath,
            maximumBytes: source.bytes,
            expectedBytes: source.bytes,
            idleTimeoutMilliseconds: 30_000,
            onProgress: (progress) =>
              emitProgress(input.request, {
                phase: "downloading",
                ...progress,
              }),
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(StreamingHash, streamingHash),
            Effect.mapError(
              streamFailure(
                `Managed runtime-pack source for ${input.identity.packId} could not be downloaded.`,
              ),
            ),
          )
          if (
            downloaded.sha256 !==
            (source.kind === "npm-package"
              ? source.tarballSha256
              : source.sha256)
          )
            return yield* Effect.fail(
              runtimePackError(
                "integrity_failed",
                "Managed runtime-pack source digest changed.",
              ),
            )
          if (source.kind === "npm-package") {
            const integrity = yield* Effect.scoped(
              Effect.gen(function* () {
                const read = yield* readStagedChunks(assetPath)
                const hash = runtimePackBytesSha512Integrity()
                for (;;) {
                  const chunk = yield* read
                  if (chunk === null) return `sha512-${hash.digest("base64")}`
                  hash.update(chunk)
                }
              }),
            ).pipe(
              Effect.mapError(
                streamFailure("Managed npm source could not be hashed."),
              ),
            )
            if (integrity !== source.integrity)
              return yield* Effect.fail(
                runtimePackError(
                  "integrity_failed",
                  "Managed npm source integrity changed.",
                ),
              )
          }
          yield* extractionOf(input.request)(
            Effect.gen(function* () {
              yield* emitProgress(input.request, { phase: "extracting" })
              yield* stageArchiveMembers({
                identity: input.identity,
                source,
                assetPath,
                stagedFiles: input.stagedFiles,
              })
              yield* fileSystem.remove(assetPath, { force: true })
            }),
          )
          return yield* Effect.void
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "io",
                  `Managed source for ${input.identity.packId} could not be staged.`,
                  cause,
                ),
          ),
        )

      const activateManagedGeneration = (input: {
        readonly generation: RuntimePackManagedGeneration
      }) =>
        Effect.gen(function* () {
          const current = yield* readActivePointer(
            input.generation.packId,
            input.generation.target,
          )
          const previousContentAddresses = [
            ...(current &&
            current.activeContentAddress !==
              input.generation.generationFingerprint
              ? [current.activeContentAddress]
              : []),
            ...(current?.previousContentAddresses ?? []),
          ]
            .filter(
              (address, index, values) =>
                address !== input.generation.generationFingerprint &&
                values.indexOf(address) === index,
            )
            .slice(0, 8)
          yield* writeJsonAtomic(
            activePointerPath(input.generation.packId, input.generation.target),
            {
              schemaVersion: ACTIVE_POINTER_SCHEMA_VERSION,
              packId: input.generation.packId,
              target: input.generation.target,
              activeContentAddress: decodeSha256ContentAddress(
                input.generation.generationFingerprint,
              ),
              previousContentAddresses,
              updatedAt: now().toISOString(),
            } satisfies ActivePointer,
          )
        })

      const emitProgress = (
        request: RuntimePackManagedRealizationRequest,
        progress: RuntimePackManagedProgress,
      ) => (request.progress ? request.progress(progress) : Effect.void)

      const extractionOf =
        (request: RuntimePackManagedRealizationRequest) =>
        <A, E, R>(extract: Effect.Effect<A, E, R>) =>
          request.extraction ? request.extraction(extract) : extract

      const writeReleaseIndex = (input: {
        readonly candidateFingerprint: `sha256:${string}`
        readonly generation: RuntimePackManagedGeneration
        readonly release: RuntimePackResolvedRelease
      }) =>
        writeJsonAtomic(releaseIndexPath(input.candidateFingerprint), {
          schemaVersion: RELEASE_INDEX_SCHEMA_VERSION,
          candidateFingerprint: input.candidateFingerprint,
          packId: input.generation.packId,
          target: input.generation.target,
          release: input.release,
          generationFingerprint: decodeSha256ContentAddress(
            input.generation.generationFingerprint,
          ),
          realizationRevision: input.generation.realizationRevision,
          recordedAt: now().toISOString(),
        } satisfies ReleaseIndexRecord)

      const releaseEquals = (
        left: RuntimePackResolvedRelease,
        right: RuntimePackResolvedRelease,
      ) =>
        left.version === right.version &&
        left.assetUrl === right.assetUrl &&
        left.assetBytes === right.assetBytes &&
        left.assetSha256 === right.assetSha256 &&
        left.digestDocumentUrl === right.digestDocumentUrl &&
        left.digestDocumentSha256 === right.digestDocumentSha256

      const stagedFilePath = (stagedFiles: string, relative: string) => {
        const destination = path.join(stagedFiles, relative)
        return path
          .resolve(destination)
          .startsWith(`${path.resolve(stagedFiles)}${path.sep}`)
          ? Effect.succeed(destination)
          : Effect.fail(
              runtimePackError(
                "invalid_document",
                `Managed file ${relative} escapes staging.`,
              ),
            )
      }

      const readFilePrefix = (filePath: string, maximumBytes: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fileSystem.open(filePath, { flag: "r" })
            const buffer = new Uint8Array(maximumBytes)
            let offset = 0
            while (offset < buffer.byteLength) {
              const read = yield* file.read(buffer.subarray(offset))
              if (read === 0) break
              offset += read
            }
            return buffer.subarray(0, offset)
          }),
        )

      const extractChannelArchive = (input: {
        readonly target: RuntimePackChannelManagedTarget
        readonly format: "zip" | "gzip" | "none"
        readonly assetPath: string
        readonly stagedFiles: string
      }) =>
        Effect.scoped(
          Effect.gen(function* () {
            const source = input.target.source
            const byArchivePath = new Map(
              runtimePackChannelMembers(input.target).map(
                (member) => [member.archivePath, member] as const,
              ),
            )
            const recorded: Array<{
              readonly path: string
              readonly sha256: `sha256:${string}`
              readonly bytes: number
            }> = []
            const ioFailure = streamFailure(
              `Managed channel archive for ${source.channelId} could not be extracted.`,
            )
            const collect = makeTransferCollector()
            const sink = {
              open: (member: BoundedArchiveMember) =>
                Effect.gen(function* () {
                  const declared = byArchivePath.get(member.archivePath)
                  if (!declared)
                    return yield* Effect.fail(
                      runtimePackError(
                        "invalid_document",
                        `Managed channel archive member ${member.archivePath} is undeclared.`,
                      ),
                    )
                  const destination = yield* stagedFilePath(
                    input.stagedFiles,
                    declared.path,
                  )
                  yield* fileSystem.makeDirectory(path.dirname(destination), {
                    recursive: true,
                  })
                  const output = yield* openSparseFile(destination, 0o600)
                  const hasher = yield* streamingHash.makeSha256
                  let written = 0
                  return {
                    write: (bytes: Uint8Array) =>
                      output.write(bytes).pipe(
                        Effect.andThen(hasher.update(bytes)),
                        Effect.andThen(
                          Effect.sync(() => {
                            written += bytes.byteLength
                          }),
                        ),
                        Effect.andThen(collect(bytes.byteLength)),
                        Effect.mapError(ioFailure),
                      ),
                    close: Effect.gen(function* () {
                      yield* output.finish
                      const digest = yield* hasher.finalize
                      recorded.push({
                        path: declared.path,
                        sha256: `sha256:${Hex.encode(digest)}`,
                        bytes: written,
                      })
                    }).pipe(Effect.mapError(ioFailure)),
                  }
                }).pipe(Effect.mapError(ioFailure)),
            }
            if (input.format === "zip") {
              const archive = yield* openArchiveReader(input.assetPath)
              yield* extractBoundedZipMembers({
                byteLength: archive.byteLength,
                readAt: (offset, length) =>
                  archive
                    .readAt(offset, length)
                    .pipe(Effect.mapError(ioFailure)),
                include: new Set(byArchivePath.keys()),
                maximumExpandedBytes: source.maximumExpandedBytes,
                maximumStoredBytes: source.maximumStoredBytes,
                sink,
              }).pipe(Effect.mapError(ioFailure))
              return recorded
            }
            const asset = yield* fileSystem.open(input.assetPath, { flag: "r" })
            const buffer = new Uint8Array(1024 * 1024)
            yield* extractBoundedTarMembers({
              read: asset.read(buffer).pipe(
                Effect.map((size) =>
                  size === 0 ? null : buffer.slice(0, size),
                ),
                Effect.mapError(ioFailure),
              ),
              compression: input.format,
              include: new Set(byArchivePath.keys()),
              maximumExpandedBytes: source.maximumExpandedBytes,
              maximumStoredBytes: source.maximumStoredBytes,
              sink,
            }).pipe(Effect.mapError(ioFailure))
            return recorded
          }),
        )

      const downloadChannelFiles = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly packId: string
        readonly target: RuntimePackChannelManagedTarget
        readonly release: RuntimePackResolvedRelease
        readonly staging: string
        readonly stagedFiles: string
      }) =>
        Effect.gen(function* () {
          const source = input.target.source
          const assetPath = path.join(input.staging, "asset.download")
          const downloaded = yield* managedFetchToFile({
            fetchStream: managedFetchStream,
            url: input.release.assetUrl,
            redirectOrigins: runtimePackChannelAllowedOrigins(source),
            acceptedContentTypes: source.asset.acceptedContentTypes,
            destination: assetPath,
            maximumBytes: source.asset.maximumBytes,
            expectedBytes: input.release.assetBytes,
            idleTimeoutMilliseconds:
              RUNTIME_PACK_CHANNEL_ASSET_IDLE_TIMEOUT_MILLISECONDS,
            onProgress: (progress) =>
              emitProgress(input.request, {
                phase: "downloading",
                ...progress,
              }),
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(StreamingHash, streamingHash),
            Effect.mapError(
              streamFailure(
                `Managed channel asset ${input.release.assetUrl} could not be downloaded.`,
              ),
            ),
          )
          yield* emitProgress(input.request, { phase: "verifying" })
          if (downloaded.sha256 !== input.release.assetSha256) {
            const refusal = runtimePackError(
              "integrity_failed",
              `Managed channel asset ${input.release.assetUrl} does not match its recorded vendor digest.`,
            )
            yield* quarantineContentOnce({
              packId: input.packId,
              contentAddress: downloaded.sha256,
              reason: `${refusal.code}: ${refusal.message} Received ${downloaded.sha256} for recorded ${input.release.assetSha256}.`,
            }).pipe(Effect.ignore)
            return yield* Effect.fail(refusal)
          }
          return yield* extractionOf(input.request)(
            Effect.gen(function* () {
              yield* emitProgress(input.request, { phase: "extracting" })
              const layout = source.layout
              if (layout.kind === "single-file") {
                if (
                  downloaded.bytes > source.maximumStoredBytes ||
                  downloaded.bytes > source.maximumExpandedBytes
                )
                  return yield* Effect.fail(
                    runtimePackError(
                      "integrity_failed",
                      "Managed channel asset exceeds its declared storage bound.",
                    ),
                  )
                const destination = yield* stagedFilePath(
                  input.stagedFiles,
                  layout.path,
                )
                yield* fileSystem.makeDirectory(path.dirname(destination), {
                  recursive: true,
                })
                yield* fileSystem.rename(assetPath, destination)
                return [
                  {
                    path: layout.path,
                    sha256: downloaded.sha256,
                    bytes: downloaded.bytes,
                  },
                ]
              }
              const files = yield* extractChannelArchive({
                target: input.target,
                format:
                  layout.mediaType === "application/zip"
                    ? "zip"
                    : layout.mediaType === "application/gzip"
                      ? "gzip"
                      : "none",
                assetPath,
                stagedFiles: input.stagedFiles,
              })
              yield* fileSystem.remove(assetPath, { force: true })
              return files
            }),
          )
        })

      const copyChannelFiles = (input: {
        readonly sourceFingerprint: `sha256:${string}`
        readonly target: RuntimePackChannelManagedTarget
        readonly release: RuntimePackResolvedRelease
        readonly stagedFiles: string
      }) =>
        Effect.gen(function* () {
          const metadata = yield* readManagedGenerationMetadata(
            input.sourceFingerprint,
          )
          if (
            metadata.release === undefined ||
            !releaseEquals(metadata.release, input.release) ||
            runtimePackTargetKey(metadata.target) !==
              runtimePackTargetKey(input.target.target)
          )
            return yield* Effect.fail(
              runtimePackError(
                "unavailable",
                `Managed generation ${input.sourceFingerprint} does not hold the recorded release.`,
              ),
            )
          yield* verifyRuntimePackManagedDirectory({
            root: generationFilesRoot(input.sourceFingerprint),
            generation: metadata,
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
            Effect.provideService(StreamingHash, streamingHash),
            Effect.mapError((cause) =>
              runtimePackError("integrity_failed", cause.message, cause),
            ),
          )
          const anchor = yield* readGenerationAnchor(input.sourceFingerprint)
          if (
            (yield* quarantineRecords).some(
              (record) =>
                record.packId === metadata.packId &&
                (record.contentAddress === null ||
                  record.contentAddress === input.sourceFingerprint),
            ) ||
            anchor === null ||
            anchor.packId !== metadata.packId ||
            anchor.treeFingerprint !== metadata.treeFingerprint
          )
            return yield* Effect.fail(
              runtimePackError(
                "unavailable",
                `Managed generation ${input.sourceFingerprint} is quarantined or not bound by its recorded anchor.`,
              ),
            )
          for (const file of metadata.files) {
            const destination = yield* stagedFilePath(
              input.stagedFiles,
              file.path,
            )
            yield* fileSystem.makeDirectory(path.dirname(destination), {
              recursive: true,
            })
            yield* fileSystem.copyFile(
              path.join(
                generationFilesRoot(input.sourceFingerprint),
                file.path,
              ),
              destination,
            )
          }
          return metadata.files.map(({ path: filePath, sha256, bytes }) => ({
            path: filePath,
            sha256,
            bytes,
          }))
        }).pipe(
          Effect.mapError(
            streamFailure(
              `Managed generation ${input.sourceFingerprint} could not be reused.`,
            ),
          ),
        )

      const channelGenerationAddress = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly release: RuntimePackResolvedRelease
        readonly realizationRevision: number
      }) =>
        decodeSha256ContentAddress(
          runtimePackChannelGenerationFingerprint(input),
        )

      const channelCandidateAddress = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly version: string
      }) =>
        decodeSha256ContentAddress(
          runtimePackChannelCandidateFingerprint({
            packId: input.provision.packId,
            target: input.target,
            version: input.version,
          }),
        )

      const isRecoverableJournal = (journal: ManagedRealizationJournal) =>
        journal.state === "published" ||
        (journal.state === "failed" &&
          journal.failure?.startsWith("interrupted:") === true)

      const isIntegrityRefusal = (error: RuntimePackError) =>
        error.code === "integrity_failed" || error.code === "invalid_document"

      const quarantineContentOnce = (input: {
        readonly packId: string
        readonly contentAddress: `sha256:${string}`
        readonly reason: string
      }) =>
        Effect.gen(function* () {
          if (
            (yield* quarantineRecords).some(
              (record) =>
                record.packId === input.packId &&
                record.contentAddress === input.contentAddress,
            )
          )
            return
          yield* writeQuarantineRecord(input)
        })

      const quarantinePublishedGeneration = (input: {
        readonly packId: string
        readonly generationFingerprint: `sha256:${string}`
        readonly error: RuntimePackError
      }) =>
        isIntegrityRefusal(input.error)
          ? quarantineContentOnce({
              packId: input.packId,
              contentAddress: input.generationFingerprint,
              reason: `${input.error.code}: ${input.error.message}`,
            }).pipe(Effect.ignore)
          : Effect.void

      const refuseRecoveryJournal = (input: {
        readonly packId: string
        readonly generationFingerprint: `sha256:${string}`
        readonly error: RuntimePackError
      }) =>
        writeManagedRealizationJournal({
          generationFingerprint: input.generationFingerprint,
          packId: input.packId,
          state: "failed",
          failure: `refused: ${input.error.code}: ${input.error.message}`,
        })

      const activateChannelGeneration = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly generationFingerprint: `sha256:${string}`
      }) =>
        Effect.gen(function* () {
          const verified = yield* verifyManagedGeneration({
            provision: input.provision,
            target: input.request.target,
            generationFingerprint: input.generationFingerprint,
          })
          const release = verified.release
          if (release === undefined)
            return yield* Effect.fail(
              runtimePackError(
                "integrity_failed",
                `Managed generation ${input.generationFingerprint} has no recorded vendor release.`,
              ),
            )
          yield* writeReleaseIndex({
            candidateFingerprint: channelCandidateAddress({
              provision: input.provision,
              target: input.target,
              version: release.version,
            }),
            generation: verified,
            release,
          })
          yield* activateManagedGeneration({ generation: verified })
          yield* writeManagedRealizationJournal({
            generationFingerprint: input.generationFingerprint,
            packId: input.provision.packId,
            state: "activated",
          })
          return verified
        })

      const attemptChannelActivation = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly generationFingerprint: `sha256:${string}`
      }) =>
        locked(activateChannelGeneration(input)).pipe(
          Effect.map((generation) => ({ generation, error: null }) as const),
          Effect.catch((error) =>
            quarantinePublishedGeneration({
              packId: input.provision.packId,
              generationFingerprint: input.generationFingerprint,
              error,
            }).pipe(Effect.as({ generation: null, error } as const)),
          ),
        )

      const materializeChannelRelease = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly release: RuntimePackResolvedRelease
        readonly reuseFrom: `sha256:${string}` | null
        readonly realizationRevision: number
      }) => {
        const packId = input.provision.packId
        const generationFingerprint = channelGenerationAddress({
          provision: input.provision,
          target: input.target,
          release: input.release,
          realizationRevision: input.realizationRevision,
        })
        const journal = (state: RuntimePackManagedRealizationCheckpoint) =>
          writeManagedRealizationJournal({
            generationFingerprint,
            packId,
            state,
          })
        return Effect.gen(function* () {
          yield* journal("planned")
          const staging = yield* fileSystem.makeTempDirectory({
            directory: stagingRoot,
            prefix: "channel-",
          })
          const stagedFiles = path.join(staging, "files")
          const realization = Effect.gen(function* () {
            yield* fileSystem.makeDirectory(stagedFiles, { recursive: true })
            const reused =
              input.reuseFrom === null
                ? null
                : yield* copyChannelFiles({
                    sourceFingerprint: input.reuseFrom,
                    target: input.target,
                    release: input.release,
                    stagedFiles,
                  }).pipe(
                    Effect.catch(() =>
                      fileSystem
                        .remove(stagedFiles, { recursive: true, force: true })
                        .pipe(
                          Effect.andThen(
                            fileSystem.makeDirectory(stagedFiles, {
                              recursive: true,
                            }),
                          ),
                          Effect.as(null),
                        ),
                    ),
                  )
            const files =
              reused ??
              (yield* downloadChannelFiles({
                request: input.request,
                packId,
                target: input.target,
                release: input.release,
                staging,
                stagedFiles,
              }))
            const identity = yield* runtimePackChannelGenerationIdentity({
              provision: input.provision,
              target: input.target,
              release: input.release,
              realizationRevision: input.realizationRevision,
              files,
            }).pipe(
              Effect.mapError((cause) =>
                runtimePackError("integrity_failed", cause.message, cause),
              ),
            )
            if (identity.generationFingerprint !== generationFingerprint)
              return yield* Effect.fail(
                runtimePackError(
                  "integrity_failed",
                  "Managed channel generation identity changed during realization.",
                ),
              )
            for (const file of identity.files) {
              yield* fileSystem.chmod(
                yield* stagedFilePath(stagedFiles, file.path),
                file.executable ? 0o755 : 0o444,
              )
            }
            if (input.target.target.platform === "linux") {
              const linuxTarget = input.target.target
              for (const entrypoint of identity.entrypoints) {
                if (entrypoint.kind !== "executable") continue
                const prefix = yield* readFilePrefix(
                  yield* stagedFilePath(stagedFiles, entrypoint.path),
                  64 * 1024,
                )
                if (
                  !isLinuxTargetExecutable({
                    bytes: prefix,
                    architecture: linuxTarget.architecture,
                    compatibilityTier: linuxTarget.compatibilityTier,
                  })
                )
                  return yield* Effect.fail(
                    runtimePackError(
                      "incompatible",
                      linuxTarget.compatibilityTier === "musl"
                        ? `Managed channel entrypoint ${entrypoint.name} is not a Linux musl-compatible executable.`
                        : `Managed channel entrypoint ${entrypoint.name} is not a Linux glibc or static executable.`,
                    ),
                  )
              }
            }
            yield* journal("verified")
            yield* emitProgress(input.request, { phase: "publishing" })
            yield* fileSystem.writeFile(
              path.join(staging, "managed-generation.json"),
              jsonBytes({
                ...identity,
                contentsChecked: true,
                realizedAt: now().toISOString(),
              } satisfies RuntimePackManagedGeneration),
            )
            return yield* locked(
              Effect.gen(function* () {
                yield* writeGenerationAnchor(identity)
                yield* fileSystem.rename(
                  staging,
                  generationRoot(generationFingerprint),
                )
                yield* journal("published")
                return yield* activateChannelGeneration({
                  request: input.request,
                  provision: input.provision,
                  target: input.target,
                  generationFingerprint,
                }).pipe(
                  Effect.tapError((error) =>
                    quarantinePublishedGeneration({
                      packId,
                      generationFingerprint,
                      error,
                    }),
                  ),
                )
              }),
            )
          })
          const published = yield* realization.pipe(
            Effect.ensuring(
              fileSystem
                .remove(staging, { recursive: true, force: true })
                .pipe(Effect.ignore),
            ),
          )
          yield* emitProgress(input.request, {
            phase: "activated",
            generationFingerprint,
          })
          return managedRealizationFromGeneration(published)
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "interrupted",
                  `Managed realization of ${packId} was interrupted.`,
                  cause,
                ),
          ),
          Effect.tapError((error) =>
            writeManagedRealizationJournal({
              generationFingerprint,
              packId,
              state: "failed",
              failure: `${error.code}: ${error.message}`,
            }).pipe(Effect.ignore),
          ),
        )
      }

      const realizeChannelRelease = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly release: RuntimePackResolvedRelease
        readonly reuseFrom: `sha256:${string}` | null
      }) =>
        Effect.gen(function* () {
          const packId = input.provision.packId
          for (
            let realizationRevision = 1;
            realizationRevision < 10_000;
            realizationRevision += 1
          ) {
            const generationFingerprint = channelGenerationAddress({
              provision: input.provision,
              target: input.target,
              release: input.release,
              realizationRevision,
            })
            const records = (yield* quarantineRecords).filter(
              (record) => record.packId === packId,
            )
            if (records.some((record) => record.contentAddress === null))
              return yield* Effect.fail(
                runtimePackError(
                  "quarantined",
                  `Runtime pack ${packId} is quarantined.`,
                ),
              )
            if (
              yield* fileSystem.exists(generationRoot(generationFingerprint))
            ) {
              const outcome = yield* attemptChannelActivation({
                request: input.request,
                provision: input.provision,
                target: input.target,
                generationFingerprint,
              })
              if (outcome.generation !== null) {
                yield* emitProgress(input.request, {
                  phase: "activated",
                  generationFingerprint,
                })
                return managedRealizationFromGeneration(outcome.generation)
              }
              if (
                !isIntegrityRefusal(outcome.error) &&
                outcome.error.code !== "quarantined"
              )
                return yield* Effect.fail(outcome.error)
              continue
            }
            if (
              records.some(
                (record) => record.contentAddress === generationFingerprint,
              )
            )
              continue
            return yield* materializeChannelRelease({
              ...input,
              realizationRevision,
            })
          }
          return yield* Effect.fail(
            runtimePackError(
              "io",
              `Managed realization revision space for ${packId} is exhausted.`,
            ),
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "io",
                  `Managed channel generations for ${input.provision.packId} could not be inspected.`,
                  cause,
                ),
          ),
        )

      const recoverChannelJournals = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly activeVersion: string | null
      }) =>
        Effect.gen(function* () {
          const activeVersion =
            input.activeVersion === null
              ? null
              : parseRuntimePackSemver(input.activeVersion)
          const candidates: Array<{
            readonly generationFingerprint: `sha256:${string}`
            readonly version: RuntimePackSemver
            readonly updatedAt: string
          }> = []
          for (const entry of (yield* fileSystem.readDirectory(
            managedRealizationJournalRoot,
          )).sort()) {
            if (!/^[a-f0-9]{64}\.json$/u.test(entry)) continue
            const journal = yield* readJsonSchema(
              path.join(managedRealizationJournalRoot, entry),
              decodeManagedRealizationJournalJson,
            ).pipe(Effect.option)
            if (
              journal._tag === "None" ||
              journal.value.packId !== input.provision.packId ||
              !isRecoverableJournal(journal.value) ||
              entry !==
                `${contentAddressDirectoryName(journal.value.generationFingerprint)}.json`
            )
              continue
            const generationFingerprint = journal.value.generationFingerprint
            if (
              !(yield* fileSystem.exists(generationRoot(generationFingerprint)))
            )
              continue
            const metadata = yield* readManagedGenerationMetadata(
              generationFingerprint,
            ).pipe(Effect.exit)
            if (metadata._tag === "Failure") {
              if (Cause.hasInterruptsOnly(metadata.cause))
                return yield* Effect.failCause(metadata.cause)
              const refusal = Option.getOrNull(
                Cause.findErrorOption(metadata.cause),
              )
              if (refusal?.code === "invalid_document")
                yield* refuseRecoveryJournal({
                  packId: input.provision.packId,
                  generationFingerprint,
                  error: refusal,
                })
              continue
            }
            const release = metadata.value.release
            if (
              release === undefined ||
              runtimePackTargetKey(metadata.value.target) !==
                runtimePackTargetKey(input.request.target) ||
              runtimePackChannelGenerationFingerprint({
                provision: input.provision,
                target: input.target,
                release,
                realizationRevision: metadata.value.realizationRevision,
              }) !== generationFingerprint
            )
              continue
            const version = parseRuntimePackSemver(release.version)
            if (
              version === null ||
              (activeVersion !== null &&
                compareRuntimePackSemver(version, activeVersion) < 0)
            )
              continue
            candidates.push({
              generationFingerprint,
              version,
              updatedAt: journal.value.updatedAt,
            })
          }
          candidates.sort(
            (left, right) =>
              compareRuntimePackSemver(right.version, left.version) ||
              compareCanonicalText(right.updatedAt, left.updatedAt),
          )
          for (const candidate of candidates) {
            const outcome = yield* attemptChannelActivation({
              request: input.request,
              provision: input.provision,
              target: input.target,
              generationFingerprint: candidate.generationFingerprint,
            })
            if (outcome.generation === null) {
              if (
                isIntegrityRefusal(outcome.error) ||
                outcome.error.code === "quarantined"
              )
                yield* refuseRecoveryJournal({
                  packId: input.provision.packId,
                  generationFingerprint: candidate.generationFingerprint,
                  error: outcome.error,
                })
              continue
            }
            yield* emitProgress(input.request, {
              phase: "activated",
              generationFingerprint: candidate.generationFingerprint,
            })
            return outcome.generation
          }
          return null
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "io",
                  `Managed channel realization journals for ${input.provision.packId} could not be recovered.`,
                  cause,
                ),
          ),
        )

      const recordedChannelRelease = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
        readonly record: ReleaseIndexRecord | null
        readonly version?: string
      }) => {
        const record = input.record
        if (record === null) return null
        const floor = parseRuntimePackSemver(input.provision.version)
        const version = parseRuntimePackSemver(record.release.version)
        return record.packId === input.provision.packId &&
          runtimePackTargetKey(record.target) ===
            runtimePackTargetKey(input.target.target) &&
          (input.version === undefined ||
            record.release.version === input.version) &&
          floor !== null &&
          version !== null &&
          compareRuntimePackSemver(version, floor) >= 0 &&
          record.candidateFingerprint ===
            channelCandidateAddress({
              provision: input.provision,
              target: input.target,
              version: record.release.version,
            }) &&
          runtimePackRecordedReleaseMatchesRecipe(
            input.target.source,
            record.release,
          )
          ? record
          : null
      }

      const realizeChannel = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
      }) =>
        Effect.gen(function* () {
          const { request, provision, target } = input
          const pointer = yield* readActivePointer(
            provision.packId,
            request.target,
          )
          const active = pointer
            ? yield* verifyManagedGeneration({
                provision,
                target: request.target,
                generationFingerprint: pointer.activeContentAddress,
              }).pipe(Effect.option)
            : Option.none()
          const recovered = yield* recoverChannelJournals({
            request,
            provision,
            target,
            activeVersion:
              active._tag === "Some"
                ? (active.value.release?.version ?? null)
                : null,
          })
          if (recovered) return managedRealizationFromGeneration(recovered)
          const keepActive = (failure: RuntimePackError) =>
            active._tag === "Some"
              ? emitProgress(request, {
                  phase: "retained",
                  generationFingerprint: decodeSha256ContentAddress(
                    active.value.generationFingerprint,
                  ),
                  failure,
                }).pipe(
                  Effect.as(managedRealizationFromGeneration(active.value)),
                )
              : Effect.fail(failure)
          return yield* Effect.gen(function* () {
            yield* emitProgress(request, { phase: "resolving" })
            const resolved = yield* resolveVendorReleaseVersion({
              source: target.source,
              floor: provision.version,
              fetch: managedFetch,
            }).pipe(
              Effect.mapError(
                streamFailure(
                  `Vendor release channel ${target.source.channelId} could not be resolved.`,
                ),
              ),
            )
            const { version } = resolved
            yield* emitProgress(request, { phase: "resolved", version })
            if (
              active._tag === "Some" &&
              active.value.release?.version === version
            )
              return managedRealizationFromGeneration(active.value)
            const indexed = recordedChannelRelease({
              provision,
              target,
              record: yield* readReleaseIndex(
                channelCandidateAddress({ provision, target, version }),
              ),
              version,
            })
            if (indexed === null) {
              const release = yield* resolveVendorReleaseDigest({
                source: target.source,
                resolved,
                fetch: managedFetch,
              }).pipe(
                Effect.provideService(StreamingHash, streamingHash),
                Effect.mapError(
                  streamFailure(
                    `Vendor release channel ${target.source.channelId} digest could not be resolved.`,
                  ),
                ),
              )
              return yield* realizeChannelRelease({
                request,
                provision,
                target,
                release,
                reuseFrom: null,
              })
            }
            return yield* realizeChannelRelease({
              request,
              provision,
              target,
              release: indexed.release,
              reuseFrom: indexed.generationFingerprint,
            })
          }).pipe(Effect.catch(keepActive))
        })

      const repairChannel = (input: {
        readonly request: RuntimePackManagedRealizationRequest
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackChannelManagedTarget
      }) =>
        Effect.gen(function* () {
          const { request, provision, target } = input
          const pointer = yield* readActivePointer(
            provision.packId,
            request.target,
          )
          if (!pointer) {
            const recovered = yield* recoverChannelJournals({
              request,
              provision,
              target,
              activeVersion: null,
            })
            if (recovered) return managedRealizationFromGeneration(recovered)
            const [indexed] = (yield* releaseIndexRecords)
              .flatMap(({ record }) => {
                const recorded = recordedChannelRelease({
                  provision,
                  target,
                  record,
                })
                const version =
                  recorded === null
                    ? null
                    : parseRuntimePackSemver(recorded.release.version)
                return recorded === null || version === null
                  ? []
                  : [{ record: recorded, version }]
              })
              .sort(
                (left, right) =>
                  compareRuntimePackSemver(right.version, left.version) ||
                  compareCanonicalText(
                    right.record.recordedAt,
                    left.record.recordedAt,
                  ),
              )
            if (indexed === undefined)
              return yield* Effect.fail(
                runtimePackError(
                  "unavailable",
                  `Managed channel ${target.source.channelId} has no recorded release to repair.`,
                ),
              )
            return yield* realizeChannelRelease({
              request,
              provision,
              target,
              release: indexed.record.release,
              reuseFrom: indexed.record.generationFingerprint,
            })
          }
          const active = yield* verifyManagedGeneration({
            provision,
            target: request.target,
            generationFingerprint: pointer.activeContentAddress,
          }).pipe(Effect.exit)
          if (active._tag === "Success")
            return managedRealizationFromGeneration(active.value)
          const refusal = Option.getOrNull(Cause.findErrorOption(active.cause))
          if (
            refusal === null ||
            !(isIntegrityRefusal(refusal) || refusal.code === "quarantined")
          )
            return yield* Effect.failCause(active.cause)
          const metadata = yield* readManagedGenerationMetadata(
            pointer.activeContentAddress,
          ).pipe(Effect.option)
          const recorded = [
            ...(metadata._tag === "Some" && metadata.value.release !== undefined
              ? [
                  {
                    release: metadata.value.release,
                    realizationRevision: metadata.value.realizationRevision,
                  },
                ]
              : []),
            ...(yield* releaseIndexRecords)
              .filter(
                ({ record }) =>
                  record.packId === provision.packId &&
                  record.generationFingerprint === pointer.activeContentAddress,
              )
              .map(({ record }) => ({
                release: record.release,
                realizationRevision: record.realizationRevision,
              })),
          ]
          const release = recorded.find(
            (candidate) =>
              runtimePackRecordedReleaseMatchesRecipe(
                target.source,
                candidate.release,
              ) &&
              runtimePackChannelGenerationFingerprint({
                provision,
                target,
                release: candidate.release,
                realizationRevision: candidate.realizationRevision,
              }) === pointer.activeContentAddress,
          )?.release
          if (release === undefined)
            return yield* Effect.fail(
              runtimePackError(
                "unavailable",
                `Managed channel ${target.source.channelId} has no recorded release bound to its active generation.`,
              ),
            )
          if (
            isIntegrityRefusal(refusal) &&
            metadata._tag === "Some" &&
            metadata.value.provisionFingerprint ===
              provision.provisionFingerprint
          )
            yield* quarantineContentOnce({
              packId: provision.packId,
              contentAddress: pointer.activeContentAddress,
              reason: `${refusal.code}: ${refusal.message}`,
            })
          return yield* realizeChannelRelease({
            request,
            provision,
            target,
            release,
            reuseFrom: null,
          })
        })

      const realizeManagedUnlocked = (
        request: RuntimePackManagedRealizationRequest,
        realizationRevision = 1,
        skipActiveReuse = false,
      ) =>
        Effect.gen(function* () {
          yield* ensureRoots
          const provision = yield* decodeManagedProvision(request.provision)
          yield* assertManagedPolicy({
            provision,
            policy: request.policy,
          })
          const target = selectManagedRuntimePackTarget(
            provision,
            request.target,
          )
          if (!target) {
            return yield* Effect.fail(
              runtimePackError(
                "unsupported_target",
                `Provision ${provision.packId} has no managed recipe for this computer.`,
              ),
            )
          }
          if (isRuntimePackChannelManagedTarget(target))
            return yield* realizeChannel({ request, provision, target })
          if (!skipActiveReuse) {
            const pointer = yield* readActivePointer(
              provision.packId,
              request.target,
            )
            if (pointer) {
              const active = yield* verifyManagedGeneration({
                provision,
                target: request.target,
                generationFingerprint: pointer.activeContentAddress,
              }).pipe(Effect.option)
              if (active._tag === "Some") {
                return managedRealizationFromGeneration(active.value)
              }
            }
          }
          const identity = runtimePackManagedGenerationIdentity({
            provision,
            target,
            realizationRevision,
          })
          const generationFingerprint = decodeSha256ContentAddress(
            identity.generationFingerprint,
          )
          const generationDirectory = generationRoot(generationFingerprint)
          const reused = yield* locked(
            Effect.gen(function* () {
              if (!(yield* fileSystem.exists(generationDirectory))) return null
              const existing = yield* verifyManagedGeneration({
                provision,
                target: request.target,
                generationFingerprint,
              })
              yield* activateManagedGeneration({ generation: existing })
              yield* writeManagedRealizationJournal({
                generationFingerprint,
                packId: provision.packId,
                state: "activated",
              })
              return managedRealizationFromGeneration(existing)
            }),
          )
          if (reused) return reused
          yield* writeManagedRealizationJournal({
            generationFingerprint,
            packId: provision.packId,
            state: "planned",
          })
          const budget = runtimePackManagedTargetBudget(target)
          const source = identity.source
          const cloned =
            source.kind === "local-directory"
              ? yield* bytesClonedOnStoreVolume({
                  sourceRoot: source.path,
                  files: identity.files,
                })
              : 0
          const needed = budget.downloadBytes + budget.storageBytes - cloned
          if (source.kind === "local-directory" && cloned > 0)
            yield* Effect.logInfo(
              `Runtime pack ${provision.packId} ${provision.version} clones ${cloned} bytes from ${source.path}, on the runtime-pack store's volume, so realizing it needs ${needed} free bytes.`,
            )
          yield* requireStoreSpace({
            packId: provision.packId,
            bytes: needed,
          })
          const staging = path.join(
            stagingRoot,
            `managed-${crypto.randomUUID()}`,
          )
          const stagedFiles = path.join(staging, "files")
          const realization = Effect.gen(function* () {
            yield* fileSystem.makeDirectory(stagedFiles, { recursive: true })
            yield* stageStaticManagedSource({
              request,
              identity,
              staging,
              stagedFiles,
            })
            yield* emitProgress(request, { phase: "verifying" })
            const stagedTree = { root: stagedFiles, generation: identity }
            yield* (
              identity.source.kind === "https-archive" ||
              identity.source.kind === "npm-package"
                ? checkRuntimePackManagedDirectorySizes(stagedTree)
                : verifyRuntimePackManagedDirectory(stagedTree)
            ).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
              Effect.provideService(StreamingHash, streamingHash),
              Effect.mapError((cause) =>
                runtimePackError("integrity_failed", cause.message, cause),
              ),
            )
            for (const file of identity.files)
              yield* fileSystem.chmod(
                path.join(stagedFiles, file.path),
                file.executable ? 0o755 : 0o444,
              )
            yield* writeManagedRealizationJournal({
              generationFingerprint,
              packId: provision.packId,
              state: "verified",
            })
            const metadata: RuntimePackManagedGeneration = {
              ...identity,
              contentsChecked: true,
              realizedAt: now().toISOString(),
            }
            yield* fileSystem.writeFile(
              path.join(staging, "managed-generation.json"),
              jsonBytes(metadata),
            )
            yield* emitProgress(request, { phase: "publishing" })
            return yield* locked(
              Effect.gen(function* () {
                yield* fileSystem.rename(staging, generationDirectory)
                yield* writeManagedRealizationJournal({
                  generationFingerprint,
                  packId: provision.packId,
                  state: "published",
                })
                const published = yield* verifyManagedGeneration({
                  provision,
                  target: request.target,
                  generationFingerprint,
                })
                yield* rememberVerifiedTree(
                  generationFingerprint,
                  yield* runtimePackManagedTreeSignature({
                    root: generationFilesRoot(generationFingerprint),
                    generation: identity,
                  }).pipe(
                    Effect.provideService(FileSystem, fileSystem),
                    Effect.provideService(Path, path),
                    Effect.mapError((cause) =>
                      runtimePackError(
                        "integrity_failed",
                        `Managed generation ${generationFingerprint} files could not be read.`,
                        cause,
                      ),
                    ),
                  ),
                )
                yield* activateManagedGeneration({ generation: published })
                yield* writeManagedRealizationJournal({
                  generationFingerprint,
                  packId: provision.packId,
                  state: "activated",
                })
                return managedRealizationFromGeneration(published)
              }),
            )
          })
          return yield* realization.pipe(
            Effect.ensuring(
              fileSystem
                .remove(staging, { recursive: true, force: true })
                .pipe(Effect.ignore),
            ),
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "interrupted",
                  `Managed realization of ${request.provision.packId} was interrupted.`,
                  cause,
                ),
          ),
          Effect.tapError((error) => {
            const provision = request.provision
            const target = selectManagedRuntimePackTarget(
              provision,
              request.target,
            )
            if (!target || isRuntimePackChannelManagedTarget(target))
              return Effect.void
            const generationFingerprint = decodeSha256ContentAddress(
              runtimePackManagedGenerationIdentity({
                provision,
                target,
                realizationRevision,
              }).generationFingerprint,
            )
            return Effect.gen(function* () {
              const publishedOnDisk = yield* fileSystem.exists(
                generationRoot(generationFingerprint),
              )
              if (!publishedOnDisk) {
                yield* writeManagedRealizationJournal({
                  generationFingerprint,
                  packId: provision.packId,
                  state: "failed",
                  failure: `${error.code}: ${error.message}`,
                })
                return
              }
              if (
                error.code === "invalid_document" ||
                error.code === "integrity_failed"
              ) {
                yield* writeQuarantineRecord({
                  packId: provision.packId,
                  contentAddress: generationFingerprint,
                  reason: `${error.code}: ${error.message}`,
                })
              }
            }).pipe(Effect.ignore)
          }),
        )

      const repairManagedUnlocked = (
        request: RuntimePackManagedRealizationRequest,
      ) =>
        Effect.gen(function* () {
          yield* ensureRoots
          const provision = yield* decodeManagedProvision(request.provision)
          yield* assertManagedPolicy({
            provision,
            policy: request.policy,
          })
          const target = selectManagedRuntimePackTarget(
            provision,
            request.target,
          )
          if (!target) {
            return yield* Effect.fail(
              runtimePackError(
                "unsupported_target",
                `Provision ${provision.packId} has no managed recipe for this computer.`,
              ),
            )
          }
          if (isRuntimePackChannelManagedTarget(target))
            return yield* repairChannel({ request, provision, target })
          const pointer = yield* readActivePointer(
            provision.packId,
            request.target,
          )
          if (pointer) {
            const active = yield* verifyManagedGeneration({
              provision,
              target: request.target,
              generationFingerprint: pointer.activeContentAddress,
            }).pipe(Effect.exit)
            if (active._tag === "Success") {
              return managedRealizationFromGeneration(active.value)
            }
            if (Cause.hasInterruptsOnly(active.cause)) {
              return yield* Effect.failCause(active.cause)
            }
            const activeRefusal = Option.getOrNull(
              Cause.findErrorOption(active.cause),
            )
            if (
              activeRefusal === null ||
              !(
                isIntegrityRefusal(activeRefusal) ||
                activeRefusal.code === "quarantined"
              )
            ) {
              return yield* Effect.failCause(active.cause)
            }
            const metadataPath = managedGenerationMetadataPath(
              pointer.activeContentAddress,
            )
            if (yield* fileSystem.exists(metadataPath)) {
              const metadata = yield* readJsonSchema(
                metadataPath,
                decodeManagedGenerationJson,
              ).pipe(Effect.option)
              if (
                metadata._tag === "Some" &&
                metadata.value.provisionFingerprint ===
                  provision.provisionFingerprint
              ) {
                yield* writeQuarantineRecord({
                  packId: provision.packId,
                  contentAddress: pointer.activeContentAddress,
                  reason: `integrity_failed: ${Cause.pretty(active.cause)}`,
                })
              }
            }
          }

          let realizationRevision = 1
          while (realizationRevision < 10_000) {
            const identity = runtimePackManagedGenerationIdentity({
              provision,
              target,
              realizationRevision,
            })
            const generationFingerprint = decodeSha256ContentAddress(
              identity.generationFingerprint,
            )
            if (
              !(yield* fileSystem.exists(generationRoot(generationFingerprint)))
            ) {
              break
            }
            const journalPath = managedRealizationJournalPath(
              generationFingerprint,
            )
            if (yield* fileSystem.exists(journalPath)) {
              const journal = yield* readJsonSchema(
                journalPath,
                decodeManagedRealizationJournalJson,
              ).pipe(Effect.option)
              if (
                journal._tag === "Some" &&
                (journal.value.state === "published" ||
                  (journal.value.state === "failed" &&
                    journal.value.failure?.startsWith("interrupted:") === true))
              ) {
                const published = yield* locked(
                  Effect.gen(function* () {
                    const verified = yield* verifyManagedGeneration({
                      provision,
                      target: request.target,
                      generationFingerprint,
                    }).pipe(Effect.option)
                    if (verified._tag === "None") return null
                    yield* activateManagedGeneration({
                      generation: verified.value,
                    })
                    yield* writeManagedRealizationJournal({
                      generationFingerprint,
                      packId: provision.packId,
                      state: "activated",
                    })
                    return managedRealizationFromGeneration(verified.value)
                  }),
                )
                if (published) return published
              }
            }
            realizationRevision += 1
          }
          if (realizationRevision >= 10_000) {
            return yield* Effect.fail(
              runtimePackError(
                "io",
                `Managed realization revision space for ${provision.packId} is exhausted.`,
              ),
            )
          }
          return yield* realizeManagedUnlocked(
            request,
            realizationRevision,
            true,
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackError
              ? cause
              : runtimePackError(
                  "interrupted",
                  `Managed repair of ${request.provision.packId} was interrupted.`,
                  cause,
                ),
          ),
        )

      const inspectManaged = (input: {
        readonly provision: AdmittedRuntimePackProvision
        readonly target: RuntimePackProvisionTarget
      }) =>
        locked(
          Effect.gen(function* () {
            yield* ensureRoots
            const provision = yield* decodeManagedProvision(input.provision)
            const managedTarget = selectManagedRuntimePackTarget(
              provision,
              input.target,
            )
            if (!managedTarget) return null
            const pointer = yield* readActivePointer(
              provision.packId,
              input.target,
            )
            if (!pointer) return null
            const metadata = yield* readJsonSchema(
              managedGenerationMetadataPath(pointer.activeContentAddress),
              decodeManagedGenerationJson,
            )
            const expectedFingerprint = isRuntimePackChannelManagedTarget(
              managedTarget,
            )
              ? metadata.release === undefined
                ? null
                : runtimePackChannelGenerationFingerprint({
                    provision: provisionAtRealization(provision, metadata),
                    target: managedTarget,
                    release: metadata.release,
                    realizationRevision: metadata.realizationRevision,
                  })
              : runtimePackManagedGenerationIdentity({
                  provision: provisionAtRealization(provision, metadata),
                  target: managedTarget,
                  realizationRevision: metadata.realizationRevision,
                }).generationFingerprint
            if (pointer.activeContentAddress !== expectedFingerprint) {
              return null
            }
            const generation = yield* verifyManagedGeneration({
              provision,
              target: input.target,
              generationFingerprint:
                decodeSha256ContentAddress(expectedFingerprint),
            })
            return managedRealizationFromGeneration(generation)
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackError
                ? cause
                : runtimePackError(
                    "io",
                    `Managed generation for ${input.provision.packId} could not be inspected.`,
                    cause,
                  ),
            ),
          ),
        )

      const resolveManagedPrivate: RuntimePackServiceApi["resolveManagedPrivate"] =
        (input) =>
          semaphore.withPermit(
            Effect.gen(function* () {
              yield* ensureRoots
              const provision = yield* decodeManagedProvision(input.provision)
              const generationFingerprint =
                yield* managedFingerprintFromPrivateReference(
                  input.privateRealizationRef,
                )
              const generation = yield* readJsonSchema(
                managedGenerationMetadataPath(generationFingerprint),
                decodeManagedGenerationJson,
              )
              if (
                generation.privateRealizationRef !==
                  input.privateRealizationRef ||
                generation.provisionFingerprint !==
                  provision.provisionFingerprint
              ) {
                return yield* Effect.fail(
                  runtimePackError(
                    "integrity_failed",
                    "Private managed realization does not match its admitted provision.",
                  ),
                )
              }
              const verified = yield* verifyManagedGeneration({
                provision,
                target: generation.target,
                generationFingerprint,
              })
              const entrypoint = verified.entrypoints.find(
                (candidate) => candidate.name === input.entrypoint,
              )
              if (!entrypoint) {
                return yield* Effect.fail(
                  runtimePackError(
                    "unavailable",
                    `Managed realization does not authorize entrypoint ${input.entrypoint}.`,
                  ),
                )
              }
              const filesRoot = yield* fileSystem.realPath(
                generationFilesRoot(generationFingerprint),
              )
              const command = yield* fileSystem.realPath(
                path.join(filesRoot, entrypoint.path),
              )
              if (
                command === filesRoot ||
                !command.startsWith(`${filesRoot}${path.sep}`)
              ) {
                return yield* Effect.fail(
                  runtimePackError(
                    "integrity_failed",
                    "Managed entrypoint escapes its exact generation root.",
                  ),
                )
              }
              const info = yield* fileSystem.stat(command)
              if (info.type !== "File") {
                return yield* Effect.fail(
                  runtimePackError(
                    "integrity_failed",
                    "Managed entrypoint is not a regular file.",
                  ),
                )
              }
              return {
                command,
                environment: {},
                witnessFingerprint: generationFingerprint,
                readPaths: [filesRoot],
                executablePaths: verified.files
                  .filter((file) => file.executable)
                  .map((file) => path.join(filesRoot, file.path)),
              } satisfies RuntimePackManagedPrivateResolution
            }).pipe(
              Effect.mapError((cause) =>
                cause instanceof RuntimePackError
                  ? cause
                  : runtimePackError(
                      "integrity_failed",
                      "Private managed realization failed closed.",
                      cause,
                    ),
              ),
            ),
          )

      const activePointers = Effect.gen(function* () {
        yield* ensureRoots
        const pointers: ActivePointer[] = []
        for (const packId of (yield* fileSystem.readDirectory(
          activeRoot,
        )).sort()) {
          const packRoot = path.join(activeRoot, packId)
          if ((yield* fileSystem.stat(packRoot)).type !== "Directory") continue
          for (const entry of (yield* fileSystem.readDirectory(
            packRoot,
          )).sort()) {
            if (!entry.endsWith(".json")) continue
            const pointerPath = path.join(packRoot, entry)
            const pointer = yield* readJsonSchema(
              pointerPath,
              decodeActivePointerJson,
            )
            if (
              pointer.packId !== packId ||
              entry !== `${runtimePackTargetKey(pointer.target)}.json`
            ) {
              return yield* Effect.fail(
                runtimePackError(
                  "invalid_document",
                  `Runtime-pack active pointer ${pointerPath} does not match its store identity.`,
                ),
              )
            }
            pointers.push(pointer)
          }
        }
        return pointers
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackError
            ? cause
            : runtimePackError(
                "io",
                "Runtime-pack active inventory could not be read.",
                cause,
              ),
        ),
      )

      const inventory = activePointers.pipe(
        Effect.map((pointers) =>
          pointers.map(
            (pointer): RuntimePackInventoryEntry => ({
              packId: pointer.packId,
              target: pointer.target,
              activeContentAddress: pointer.activeContentAddress,
              previousContentAddresses: pointer.previousContentAddresses,
            }),
          ),
        ),
      )

      const readReleaseIndex = (candidateFingerprint: `sha256:${string}`) =>
        fileSystem.exists(releaseIndexPath(candidateFingerprint)).pipe(
          Effect.mapError((cause) =>
            runtimePackError(
              "io",
              `Runtime-pack release index ${candidateFingerprint} could not be inspected.`,
              cause,
            ),
          ),
          Effect.flatMap((exists) =>
            exists
              ? readJsonSchema(
                  releaseIndexPath(candidateFingerprint),
                  decodeReleaseIndexRecordJson,
                ).pipe(
                  Effect.map((record) =>
                    record.candidateFingerprint === candidateFingerprint
                      ? record
                      : null,
                  ),
                  Effect.catch((error) =>
                    error.code === "invalid_document"
                      ? Effect.succeed(null)
                      : Effect.fail(error),
                  ),
                )
              : Effect.succeed(null),
          ),
        )

      const releaseIndexRecords = Effect.gen(function* () {
        const records: Array<{
          readonly path: string
          readonly record: ReleaseIndexRecord
        }> = []
        for (const entry of (yield* fileSystem.readDirectory(
          releasesRoot,
        )).sort()) {
          if (!/^[a-f0-9]{64}\.json$/u.test(entry)) continue
          const recordPath = path.join(releasesRoot, entry)
          records.push({
            path: recordPath,
            record: yield* readJsonSchema(
              recordPath,
              decodeReleaseIndexRecordJson,
            ),
          })
        }
        return records
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackError
            ? cause
            : runtimePackError(
                "io",
                "Runtime-pack release index could not be read.",
                cause,
              ),
        ),
      )

      const collectGarbage = (collectOptions?: {
        readonly retainPrevious?: number
        readonly protectedContentAddresses?: ReadonlyArray<`sha256:${string}`>
        readonly onlyContentAddresses?: ReadonlyArray<`sha256:${string}`>
      }) =>
        locked(
          Effect.gen(function* () {
            yield* ensureRoots
            const retainPrevious = Math.max(
              0,
              Math.floor(collectOptions?.retainPrevious ?? 2),
            )
            const pointers = yield* activePointers
            const protectedAddresses = new Set<string>()
            for (const address of collectOptions?.protectedContentAddresses ??
              []) {
              protectedAddresses.add(address)
            }
            for (const address of yield* managedRecoveryJournalAddresses) {
              protectedAddresses.add(address)
            }
            for (const pointer of pointers) {
              protectedAddresses.add(pointer.activeContentAddress)
              for (const previous of pointer.previousContentAddresses.slice(
                0,
                retainPrevious,
              )) {
                protectedAddresses.add(previous)
              }
            }
            const removed: Array<`sha256:${string}`> = []
            for (const directory of yield* fileSystem.readDirectory(casRoot)) {
              const address = yield* Schema.decodeUnknownEffect(
                Sha256ContentAddressSchema,
              )(`sha256:${directory}`).pipe(
                Effect.mapError((cause) =>
                  runtimePackError(
                    "invalid_document",
                    `Runtime-pack CAS directory ${directory} is malformed.`,
                    cause,
                  ),
                ),
              )
              if (
                protectedAddresses.has(address) ||
                (collectOptions?.onlyContentAddresses !== undefined &&
                  !collectOptions.onlyContentAddresses.includes(address))
              )
                continue
              yield* fileSystem.remove(path.join(casRoot, directory), {
                recursive: true,
                force: true,
              })
              removed.push(address)
            }
            const removedAddresses = new Set<string>(removed)
            for (const pointer of pointers) {
              const previousContentAddresses =
                pointer.previousContentAddresses.filter(
                  (address) => !removedAddresses.has(address),
                )
              if (
                previousContentAddresses.length ===
                pointer.previousContentAddresses.length
              ) {
                continue
              }
              yield* writeJsonAtomic(
                activePointerPath(pointer.packId, pointer.target),
                {
                  schemaVersion: ACTIVE_POINTER_SCHEMA_VERSION,
                  packId: pointer.packId,
                  target: pointer.target,
                  activeContentAddress: pointer.activeContentAddress,
                  previousContentAddresses,
                  updatedAt: now().toISOString(),
                } satisfies ActivePointer,
              )
            }
            for (const {
              path: recordPath,
              record,
            } of yield* releaseIndexRecords) {
              if (removedAddresses.has(record.generationFingerprint))
                yield* fileSystem.remove(recordPath, { force: true })
            }
            for (const entry of yield* fileSystem.readDirectory(
              generationAnchorsRoot,
            )) {
              const anchored = /^([a-f0-9]{64})\.json$/u.exec(entry)?.[1]
              if (
                anchored === undefined ||
                removedAddresses.has(`sha256:${anchored}`) ||
                !(yield* fileSystem.exists(path.join(casRoot, anchored)))
              )
                yield* fileSystem.remove(
                  path.join(generationAnchorsRoot, entry),
                  { force: true },
                )
            }
            return removed.sort()
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackError
                ? cause
                : runtimePackError(
                    "io",
                    "Runtime-pack garbage collection failed.",
                    cause,
                  ),
            ),
          ),
        )

      const retirePacks: RuntimePackServiceApi["retirePacks"] = (input) =>
        locked(
          Effect.gen(function* () {
            const retired: Array<`sha256:${string}`> = []
            for (const pointer of yield* activePointers) {
              if (!input.packIds.includes(pointer.packId)) continue
              yield* fileSystem.remove(
                activePointerPath(pointer.packId, pointer.target),
                { force: true },
              )
              retired.push(
                pointer.activeContentAddress,
                ...pointer.previousContentAddresses,
              )
            }
            return retired
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackError
                ? cause
                : runtimePackError(
                    "io",
                    "Runtime-pack active pointers could not be retired.",
                    cause,
                  ),
            ),
          ),
        )

      const retireOtherTargets: RuntimePackServiceApi["retireOtherTargets"] = (
        input,
      ) =>
        locked(
          Effect.gen(function* () {
            const hostKey = runtimePackTargetKey(input.hostTarget)
            const retired: Array<RuntimePackInventoryEntry> = []
            for (const pointer of yield* activePointers) {
              if (runtimePackTargetKey(pointer.target) === hostKey) continue
              yield* fileSystem.remove(
                activePointerPath(pointer.packId, pointer.target),
                { force: true },
              )
              retired.push({
                packId: pointer.packId,
                target: pointer.target,
                activeContentAddress: pointer.activeContentAddress,
                previousContentAddresses: pointer.previousContentAddresses,
              })
            }
            return retired
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackError
                ? cause
                : runtimePackError(
                    "io",
                    "Runtime-pack active pointers for other targets could not be retired.",
                    cause,
                  ),
            ),
          ),
        )

      const resolveRecipeArtifact: RuntimePackServiceApi["resolveRecipeArtifact"] =
        (input) =>
          Effect.gen(function* () {
            const targetKey = runtimePackTargetKey(input.target)
            const managed = input.provision.managedTargets.find(
              (candidate) =>
                runtimePackTargetKey(candidate.target) === targetKey &&
                candidate.entrypoints.some(
                  (entrypoint) => entrypoint.name === input.entrypoint,
                ),
            )
            if (managed === undefined)
              return yield* Effect.fail(
                runtimePackError(
                  "unsupported_target",
                  `Runtime pack ${input.provision.packId} has no ${targetKey} recipe with entrypoint ${input.entrypoint}.`,
                ),
              )
            if (isRuntimePackChannelManagedTarget(managed)) {
              const release = yield* resolveVendorRelease({
                source: managed.source,
                floor: input.provision.version,
                fetch: managedFetch,
              }).pipe(
                Effect.provideService(StreamingHash, streamingHash),
                Effect.mapError((cause) =>
                  cause instanceof RuntimePackVendorChannelError
                    ? vendorChannelFailure(cause)
                    : streamFailure(
                        `Vendor release channel ${managed.source.channelId} could not be resolved.`,
                      )(cause),
                ),
              )
              return {
                recipe: "vendor-release-channel" as const,
                version: release.version,
                url: release.assetUrl,
                sha256: release.assetSha256,
                integrity: null,
                bytes: release.assetBytes,
              }
            }
            switch (managed.source.kind) {
              case "npm-package":
                return {
                  recipe: "npm-package" as const,
                  version: input.provision.version,
                  url: npmTarballUrl(
                    managed.source.packageName,
                    managed.source.version,
                  ),
                  sha256: managed.source.tarballSha256,
                  integrity: managed.source.integrity,
                  bytes: managed.source.bytes,
                }
              case "https-archive":
                return {
                  recipe: "https-archive" as const,
                  version: input.provision.version,
                  url: managed.source.url,
                  sha256: managed.source.sha256,
                  integrity: null,
                  bytes: managed.source.bytes,
                }
              default:
                return yield* Effect.fail(
                  runtimePackError(
                    "unsupported_recipe",
                    `Runtime pack ${input.provision.packId} ships inside the host runtime and has no downloadable recipe for a VM.`,
                  ),
                )
            }
          })

      yield* ensureRoots
      return RuntimePackService.of({
        resolveRecipeArtifact,
        inspectManaged,
        realizeManaged: (request) =>
          withTargetLock(
            request.provision.packId,
            request.target,
            realizeManagedUnlocked(request),
          ),
        repairManaged: (request) =>
          withTargetLock(
            request.provision.packId,
            request.target,
            repairManagedUnlocked(request),
          ),
        resolveManagedPrivate,
        quarantine: writeQuarantineRecord,
        collectGarbage,
        retirePacks,
        inventory,
        retireOtherTargets,
      })
    }),
  )
}
