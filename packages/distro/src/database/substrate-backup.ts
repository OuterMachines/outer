import { fleetCryptoLayers } from "#outer/fleet/roster-crypto"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  publishSubstrateSnapshotAttestation,
  SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME,
  SubstrateSnapshotAttestationSchema,
  verifySubstrateSnapshotAttestationSignature,
  type SubstrateSnapshotAttestationSource,
} from "#outer/database/substrate-snapshot-attestation"
import {
  assertSubstrateRestoreAdmitted,
  decodeRestoredSourceKey,
  readSubstrateRestorePending,
  SUBSTRATE_RESTORE_PENDING_FILENAME,
  SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME,
  type SubstrateRestorePending,
  writeSubstrateRestorePending,
  SUBSTRATE_RESTORE_PENDING_SCHEMA_VERSION,
} from "#outer/database/substrate-restore-admission"
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import {
  copySubstrateTreeContent,
  type SubstrateExportFileEntry,
  type SubstrateExportLinkEntry,
  type SubstrateExportSkippedEntry,
  COMPUTER_IDENTITY_DIRECTORY,
  COMPUTER_IDENTITY_FILENAME,
  COMPUTER_KEY_FILENAME,
  SubstrateLeaseService,
  SubstrateTreeContentManifest,
} from "@outer/gate/substrate"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { spaceFoldersRoot } from "#outer/folders/current-tree-files"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Data, Effect, Layer, Option, Predicate, Schema } from "effect"
import * as NodeCrypto from "@outer/utils/node-crypto"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { outerRuntimeRoots } from "#outer/runtime/services/plugin-runtime/runtime-paths"
import { RUNTIME_PACK_STORE_FOLDER } from "#outer/runtime/storage-roots"
import {
  type DistroCurrentSchemaIdentity,
  distroCurrentSchemaIdentity,
  preflightDistroCurrentSchemaPath,
  requireExactDistroCurrentSchema,
  upgradeDistroCurrentSchemaPath,
} from "#outer/database/current-schema-lifecycle"
import { distroCurrentSchemaGenerations } from "#outer/database/current-schema/roster"

export const SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME = "snapshot-manifest.json"
export const SUBSTRATE_SNAPSHOT_SQLITE_FILENAME = "gateway.sqlite"
const SUBSTRATE_SNAPSHOT_COMPUTER_IDENTITY_PATH = `${COMPUTER_IDENTITY_DIRECTORY}/${COMPUTER_IDENTITY_FILENAME}`
const SUBSTRATE_SNAPSHOT_COMPUTER_KEY_PATH = `${COMPUTER_IDENTITY_DIRECTORY}/${COMPUTER_KEY_FILENAME}`
const SPACE_FOLDERS_TREE = "space-folders"
const SPACE_FOLDER_FOLDERS_REMADE_AT_START = [
  "plugin-copies",
  "plugin-copy-verified-stamps",
  ".staging",
] as const
const SUBSTRATE_SNAPSHOT_RUNTIME_TREE_EXCLUDES = [
  "*.sqlite",
  "*-wal",
  "*-shm",
  "data/secret-store/**",
  `data/${RUNTIME_PACK_STORE_FOLDER}/**`,
  SUBSTRATE_SNAPSHOT_COMPUTER_IDENTITY_PATH,
  ...SPACE_FOLDER_FOLDERS_REMADE_AT_START.map(
    (folderPath) => `${SPACE_FOLDERS_TREE}/${folderPath}/**`,
  ),
] as const
const SUBSTRATE_LEASE_HOLDER_PREFIX = "gateway@"
const SnapshotManifestNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

export const SubstrateDatabaseSnapshotManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(3),
  currentSchemaIdentity: Schema.Struct({
    schemaId: SnapshotManifestNonEmptyStringSchema,
    generation: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
    ),
    catalogFingerprint: SnapshotManifestNonEmptyStringSchema,
  }),
  substrateRoot: SnapshotManifestNonEmptyStringSchema,
  snapshotDir: SnapshotManifestNonEmptyStringSchema,
  sqlite: Schema.Struct({
    path: Schema.Literal(SUBSTRATE_SNAPSHOT_SQLITE_FILENAME),
    sha256: SnapshotManifestNonEmptyStringSchema,
  }),
  leaseEpoch: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  ),
  holderId: SnapshotManifestNonEmptyStringSchema,
  createdAt: SnapshotManifestNonEmptyStringSchema,
  encryptedFileSecretStoreIncluded: Schema.Literal(false),
  sourceAttestation: Schema.optional(
    Schema.Literal(SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME),
  ),
  runtimeTreeExcludedFilePatterns: Schema.Array(
    SnapshotManifestNonEmptyStringSchema,
  ),
  runtimeTree: SubstrateTreeContentManifest,
}).check(
  Schema.makeFilter((manifest) => {
    const paths = [
      ...manifest.runtimeTree.directories,
      ...manifest.runtimeTree.files.map(({ path }) => path),
      ...(manifest.runtimeTree.links ?? []).map(({ path }) => path),
    ]
    return paths.some(
      (path) =>
        isSecretStoreArtifact(path) ||
        isComputerIdentityArtifact(path) ||
        path === SUBSTRATE_RESTORE_PENDING_FILENAME ||
        path.startsWith(`${SUBSTRATE_RESTORE_PENDING_FILENAME}/`) ||
        path === SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME ||
        path.startsWith(`${SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME}/`),
    )
      ? "Backup manifests cannot contain secret-store custody, computer identity, or reserved restore admission paths."
      : undefined
  }),
)
export type SubstrateDatabaseSnapshotManifest = Schema.Schema.Type<
  typeof SubstrateDatabaseSnapshotManifestSchema
>

export type SubstrateDatabaseSnapshot = {
  readonly snapshotDir: string
  readonly sqlitePath: string
  readonly manifestPath: string
  readonly manifest: SubstrateDatabaseSnapshotManifest
}

export type SubstrateSnapshotVerificationResult = {
  readonly ok: true
  readonly snapshotDir: string
  readonly verifiedRoot: string
  readonly manifest: SubstrateDatabaseSnapshotManifest
  readonly sqliteIntegrity: string
  readonly verifiedFiles: number
}

export type SubstrateSnapshotRestoreResult = {
  readonly recovery: SubstrateRestorePending
  readonly snapshotDir: string
  readonly targetRoot: string
  readonly manifest: SubstrateDatabaseSnapshotManifest
  readonly verification: SubstrateSnapshotVerificationResult
  readonly updated: {
    readonly fromGeneration: number
    readonly generation: number
  } | null
}

function snapshotIdentityRestorable(input: {
  readonly snapshot: DistroCurrentSchemaIdentity
  readonly runtime: DistroCurrentSchemaIdentity
}) {
  if (input.snapshot.schemaId !== input.runtime.schemaId) return false
  if (input.snapshot.generation === input.runtime.generation)
    return (
      input.snapshot.catalogFingerprint === input.runtime.catalogFingerprint
    )
  return distroCurrentSchemaGenerations.some(
    ({ generation, catalogFingerprint }) =>
      generation === input.snapshot.generation &&
      generation < input.runtime.generation &&
      catalogFingerprint === input.snapshot.catalogFingerprint,
  )
}

const decodeSnapshotManifest = Schema.decodeUnknownSync(
  SubstrateDatabaseSnapshotManifestSchema,
)
const decodeSnapshotManifestJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SubstrateDatabaseSnapshotManifestSchema),
)

class SubstrateBackupError extends Data.TaggedError("SubstrateBackupError")<{
  readonly message: string
  readonly details?: object
}> {}

function backupError(
  message: string,
  details?: SubstrateBackupError["details"],
) {
  return new SubstrateBackupError({ message, details })
}

function normalizeBackupError(error: unknown) {
  if (Predicate.isError(error)) return error
  if (
    Predicate.isObject(error) &&
    "message" in error &&
    Predicate.isString(error.message)
  ) {
    return backupError(error.message, { error })
  }
  return backupError("Unable to snapshot the gateway SQLite database.", {
    error,
  })
}

function snapshotTimestamp(createdAt: string) {
  return createdAt.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

function pathContains(input: {
  readonly path: Path
  readonly parent: string
  readonly child: string
}) {
  const relative = input.path.relative(input.parent, input.child)
  return (
    relative === "" ||
    (!relative.startsWith("..") && !input.path.isAbsolute(relative))
  )
}

function defaultBackupRoot(input: {
  readonly path: Path
  readonly substrateRoot: string
}) {
  return (
    process.env.OUTER_BACKUP_ROOT?.trim() ||
    input.path.join(
      input.path.dirname(input.substrateRoot),
      `${input.path.basename(input.substrateRoot)}-snapshots`,
    )
  )
}

function assertSnapshotDestination(input: {
  readonly path: Path
  readonly destinationRoot: string
  readonly dataRoot: string
  readonly storeRoot: string
  readonly workspacesRoot: string
}) {
  const stateRoots = [
    input.dataRoot,
    input.storeRoot,
    input.workspacesRoot,
  ].map((root) => input.path.resolve(root))
  const destinationRoot = input.path.resolve(input.destinationRoot)
  const containingRoot = stateRoots.find((stateRoot) =>
    pathContains({
      path: input.path,
      parent: stateRoot,
      child: destinationRoot,
    }),
  )
  if (!containingRoot) return Effect.void
  return Effect.fail(
    backupError(
      "Refusing to snapshot into a runtime state directory; choose a backup root outside data, store, and workspaces.",
      {
        destinationRoot,
        containingRoot,
      },
    ),
  )
}

const SNAPSHOT_HASH_CHUNK_BYTES = 4 * 1024 * 1024
const SNAPSHOT_SOURCE_BUSY_TIMEOUT_MS = 5_000
const IN_MEMORY_SQLITE_PATH = ":memory:"

const snapshotWorkerSource = `
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import { closeSync, openSync, readSync } from "node:fs"
const hashFile = (file, chunkBytes) => {
  const hash = createHash("sha256")
  const buffer = new Uint8Array(chunkBytes)
  const descriptor = openSync(file, "r")
  try {
    for (;;) {
      const read = readSync(descriptor, buffer, 0, chunkBytes, null)
      if (read === 0) break
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(descriptor)
  }
  return hash.digest("hex")
}
const vacuumInto = (source, destination, busyTimeoutMs) => {
  const database = new Database(source, { readonly: true })
  try {
    database.exec("PRAGMA busy_timeout = " + busyTimeoutMs)
    database.query("VACUUM INTO ?").run(destination)
  } finally {
    database.close()
  }
}
self.onmessage = (event) => {
  const message = event.data
  try {
    if (message.kind === "vacuum") vacuumInto(message.source, message.destination, message.busyTimeoutMs)
    postMessage({ kind: "done", sha256: hashFile(message.kind === "vacuum" ? message.destination : message.file, message.chunkBytes) })
  } catch (cause) {
    postMessage({ kind: "failed", message: cause instanceof Error ? cause.message : String(cause) })
  }
}
`

const SnapshotWorkerAnswerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("done"), sha256: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
])
const decodeSnapshotWorkerAnswer = Schema.decodeUnknownOption(
  SnapshotWorkerAnswerSchema,
)

type SnapshotWorkerRequest =
  | {
      readonly kind: "vacuum"
      readonly source: string
      readonly destination: string
    }
  | { readonly kind: "hash"; readonly file: string }

function inSnapshotWorker(request: SnapshotWorkerRequest) {
  return Effect.acquireUseRelease(
    Effect.sync(
      () =>
        new Worker(
          URL.createObjectURL(
            new Blob([snapshotWorkerSource], {
              type: "application/javascript",
            }),
          ),
        ),
    ),
    (worker) =>
      Effect.callback<string, SubstrateBackupError>((resume) => {
        worker.addEventListener("message", (event: MessageEvent) => {
          const answer = decodeSnapshotWorkerAnswer(event.data)
          if (Option.isNone(answer))
            resume(
              Effect.fail(
                backupError("The snapshot worker sent an unreadable answer."),
              ),
            )
          else if (answer.value.kind === "done")
            resume(Effect.succeed(answer.value.sha256))
          else resume(Effect.fail(backupError(answer.value.message)))
        })
        worker.addEventListener("error", (event: ErrorEvent) =>
          resume(
            Effect.fail(
              backupError(event.message || "The snapshot worker failed."),
            ),
          ),
        )
        worker.postMessage({
          ...request,
          chunkBytes: SNAPSHOT_HASH_CHUNK_BYTES,
          busyTimeoutMs: SNAPSHOT_SOURCE_BUSY_TIMEOUT_MS,
        })
      }),
    (worker) => Effect.sync(() => worker.terminate()),
  )
}

function sha256File(filePath: string) {
  return inSnapshotWorker({ kind: "hash", file: filePath })
}

function sha256AddressBytes(bytes: Uint8Array) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`
}

function writeManifest(input: {
  readonly manifest: SubstrateDatabaseSnapshotManifest
  readonly manifestPath: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.writeFileString(
      input.manifestPath,
      `${JSON.stringify(input.manifest, null, 2)}\n`,
    )
  })
}

function readSnapshotManifest(manifestPath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const manifestJson = yield* fileSystem.readFileString(manifestPath)
    return yield* decodeSnapshotManifestJson(manifestJson).pipe(
      Effect.mapError((error) =>
        backupError("Unable to decode a substrate snapshot manifest.", {
          manifestPath,
          error,
        }),
      ),
    )
  })
}

function vacuumIntoSnapshot(input: {
  readonly sqlite: SqliteGatewayDatabaseService
  readonly snapshotSqlitePath: string
}) {
  return input.sqlite.path === IN_MEMORY_SQLITE_PATH
    ? Effect.fail(backupError("An in-memory store has no file to snapshot."))
    : inSnapshotWorker({
        kind: "vacuum",
        source: input.sqlite.path,
        destination: input.snapshotSqlitePath,
      })
}

function isSecretStoreArtifact(relativePath: string) {
  return (
    relativePath === "data/secret-store" ||
    relativePath.startsWith("data/secret-store/")
  )
}

function isComputerIdentityArtifact(relativePath: string) {
  return relativePath === SUBSTRATE_SNAPSHOT_COMPUTER_IDENTITY_PATH
}

function isComputerKeyArtifact(relativePath: string) {
  return relativePath === SUBSTRATE_SNAPSHOT_COMPUTER_KEY_PATH
}

function restorableFiles(manifest: SubstrateDatabaseSnapshotManifest) {
  return manifest.runtimeTree.files.filter(
    (entry) => !isComputerKeyArtifact(entry.path),
  )
}

function backedUpComputerId(holderId: string) {
  return holderId.startsWith(SUBSTRATE_LEASE_HOLDER_PREFIX)
    ? Schema.decodeUnknownOption(ComputerIdSchema)(
        holderId.slice(SUBSTRATE_LEASE_HOLDER_PREFIX.length),
      )
    : Option.none()
}

type SnapshotRuntimeTree = {
  readonly directories: string[]
  readonly files: SubstrateExportFileEntry[]
  readonly skipped: SubstrateExportSkippedEntry[]
  readonly links: SubstrateExportLinkEntry[]
}

function isLiveSqliteArtifact(relativePath: string) {
  const fileName = relativePath.split("/").at(-1) ?? relativePath
  return (
    fileName.endsWith(".sqlite") ||
    fileName.endsWith("-wal") ||
    fileName.endsWith("-shm")
  )
}

function copyRuntimeTrees(input: {
  readonly roots: ReturnType<typeof outerRuntimeRoots>
  readonly databasePath: string
  readonly snapshotDir: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const secretStoreRoot = path.join(input.roots.dataRoot, "secret-store")
    const foldersRoot = spaceFoldersRoot(path, input.databasePath)
    const trees = [
      { sourceRoot: input.roots.dataRoot, relativeRoot: "data" },
      { sourceRoot: input.roots.storeRoot, relativeRoot: "store" },
      { sourceRoot: input.roots.workspacesRoot, relativeRoot: "workspaces" },
      { sourceRoot: foldersRoot, relativeRoot: SPACE_FOLDERS_TREE },
    ] as const
    const runtimeTree: SnapshotRuntimeTree = {
      directories: [],
      files: [],
      skipped: [],
      links: [],
    }
    const linkWithin = (target: string) => {
      for (const tree of trees) {
        const sourceRoot = path.resolve(tree.sourceRoot)
        if (!pathContains({ path, parent: sourceRoot, child: target })) continue
        const relative = path.relative(sourceRoot, target)
        return relative === ""
          ? tree.relativeRoot
          : `${tree.relativeRoot}/${relative.split(path.sep).join("/")}`
      }
      return undefined
    }
    for (const tree of trees) {
      const copied = yield* copySubstrateTreeContent({
        sourceRoot: tree.sourceRoot,
        targetRoot: input.snapshotDir,
        relativeRoot: tree.relativeRoot,
        includeRelativeRootDirectory: true,
        skipMissingSourceRoot: true,
        excludeSourceRoots: [
          secretStoreRoot,
          path.join(input.roots.dataRoot, RUNTIME_PACK_STORE_FOLDER),
          ...SPACE_FOLDER_FOLDERS_REMADE_AT_START.map((folderPath) =>
            path.join(foldersRoot, folderPath),
          ),
        ],
        shouldCopyFile: (relativePath) =>
          !isLiveSqliteArtifact(relativePath) &&
          !isComputerIdentityArtifact(relativePath),
        linkWithin,
      })
      runtimeTree.directories.push(...copied.directories)
      runtimeTree.files.push(...copied.files)
      runtimeTree.skipped.push(...copied.skipped)
      runtimeTree.links.push(...(copied.links ?? []))
    }
    return runtimeTree
  })
}

function assertSafeSnapshotRelativePath(relativePath: string) {
  const segments = relativePath.split("/")
  if (
    relativePath.startsWith("/") ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return Effect.fail(
      backupError("Snapshot manifest path escapes the restored root.", {
        path: relativePath,
      }),
    )
  }
  return Effect.succeed(relativePath)
}

function snapshotRelativePath(path: Path, root: string, relativePath: string) {
  return path.join(
    root,
    path.sep === "/" ? relativePath : relativePath.split("/").join(path.sep),
  )
}

function verifyFileEntry(input: {
  readonly path: Path
  readonly fileSystem: FileSystem
  readonly root: string
  readonly entry: SubstrateExportFileEntry
}) {
  return Effect.gen(function* () {
    yield* assertSafeSnapshotRelativePath(input.entry.path)
    const filePath = snapshotRelativePath(
      input.path,
      input.root,
      input.entry.path,
    )
    const bytes = yield* input.fileSystem.readFile(filePath)
    const contentAddress = sha256AddressBytes(bytes)
    if (
      contentAddress !== input.entry.contentAddress ||
      bytes.byteLength !== input.entry.bytes
    ) {
      return yield* Effect.fail(
        backupError(
          `Substrate snapshot file ${input.entry.path} does not match its manifest.`,
          {
            path: input.entry.path,
            expectedContentAddress: input.entry.contentAddress,
            actualContentAddress: contentAddress,
            expectedBytes: input.entry.bytes,
            actualBytes: bytes.byteLength,
          },
        ),
      )
    }
    return yield* Effect.void
  })
}

function sqliteIntegrityCheck(sqlitePath: string) {
  return Effect.try({
    try: () => {
      const database = new Database(sqlitePath, { readonly: true })
      try {
        const row = Schema.decodeUnknownSync(
          Schema.Struct({ integrity_check: Schema.String }),
        )(database.query("PRAGMA integrity_check").get())
        return row.integrity_check
      } finally {
        database.close()
      }
    },
    catch: (error) =>
      backupError("Unable to verify the snapshot SQLite database.", {
        sqlitePath,
        error,
      }),
  })
}

function assertTargetRootEmpty(targetRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const exists = yield* fileSystem.exists(targetRoot)
    if (!exists) return yield* Effect.void
    const entries = yield* fileSystem.readDirectory(targetRoot)
    if (entries.length === 0) return yield* Effect.void
    return yield* Effect.fail(
      backupError("Snapshot restore target root must be empty.", {
        targetRoot,
        entries,
      }),
    )
  })
}

function copySnapshotFile(input: {
  readonly path: Path
  readonly fileSystem: FileSystem
  readonly sourceRoot: string
  readonly targetRoot: string
  readonly entry: SubstrateExportFileEntry
}) {
  return Effect.gen(function* () {
    yield* assertSafeSnapshotRelativePath(input.entry.path)
    const sourcePath = snapshotRelativePath(
      input.path,
      input.sourceRoot,
      input.entry.path,
    )
    const targetPath = snapshotRelativePath(
      input.path,
      input.targetRoot,
      input.entry.path,
    )
    const bytes = yield* input.fileSystem.readFile(sourcePath)
    yield* input.fileSystem.makeDirectory(input.path.dirname(targetPath), {
      recursive: true,
    })
    const writeRestoredFile =
      input.entry.mode === undefined
        ? input.fileSystem.writeFile(targetPath, bytes)
        : input.fileSystem.writeFile(targetPath, bytes, {
            mode: input.entry.mode,
          })
    yield* writeRestoredFile
    if (input.entry.mode !== undefined) {
      yield* input.fileSystem.chmod(targetPath, input.entry.mode)
    }
  })
}

function climbsOnlyFirst(target: string) {
  const segments = target.split("/")
  const firstDown = segments.findIndex((segment) => segment !== "..")
  return (
    firstDown >= 0 &&
    segments
      .slice(firstDown)
      .every((segment) => segment !== "" && segment !== "." && segment !== "..")
  )
}

function restoredLinkTarget(input: {
  readonly path: Path
  readonly fileSystem: FileSystem
  readonly targetRoot: string
  readonly link: SubstrateExportLinkEntry
}) {
  return Effect.gen(function* () {
    yield* assertSafeSnapshotRelativePath(input.link.path)
    if (input.link.within !== undefined)
      yield* assertSafeSnapshotRelativePath(input.link.within)
    const root = yield* input.fileSystem.realPath(input.targetRoot)
    const parent = yield* input.fileSystem.realPath(
      input.path.dirname(
        snapshotRelativePath(input.path, input.targetRoot, input.link.path),
      ),
    )
    if (!pathContains({ path: input.path, parent: root, child: parent }))
      return Option.none<string>()
    if (
      !input.path.isAbsolute(input.link.target) &&
      climbsOnlyFirst(input.link.target) &&
      pathContains({
        path: input.path,
        parent: root,
        child: input.path.resolve(parent, input.link.target),
      })
    )
      return Option.some(input.link.target)
    return input.link.within === undefined
      ? Option.none<string>()
      : Option.some(snapshotRelativePath(input.path, root, input.link.within))
  })
}

function restoreLink(input: {
  readonly path: Path
  readonly fileSystem: FileSystem
  readonly targetRoot: string
  readonly link: SubstrateExportLinkEntry
}) {
  return Effect.gen(function* () {
    yield* assertSafeSnapshotRelativePath(input.link.path)
    const linkPath = snapshotRelativePath(
      input.path,
      input.targetRoot,
      input.link.path,
    )
    yield* input.fileSystem.makeDirectory(input.path.dirname(linkPath), {
      recursive: true,
    })
    const target = yield* restoredLinkTarget(input)
    if (Option.isNone(target)) return yield* Effect.void
    yield* input.fileSystem
      .remove(linkPath, { force: true })
      .pipe(Effect.ignore)
    return yield* input.fileSystem.symlink(target.value, linkPath)
  })
}

function verifyLinkEntry(input: {
  readonly path: Path
  readonly fileSystem: FileSystem
  readonly root: string
  readonly link: SubstrateExportLinkEntry
}) {
  return Effect.gen(function* () {
    const expected = yield* restoredLinkTarget({
      path: input.path,
      fileSystem: input.fileSystem,
      targetRoot: input.root,
      link: input.link,
    })
    if (Option.isNone(expected)) return yield* Effect.void
    const actual = yield* input.fileSystem.readLink(
      snapshotRelativePath(input.path, input.root, input.link.path),
    )
    if (actual !== expected.value)
      return yield* Effect.fail(
        backupError(
          `Restored link ${input.link.path} does not point where its manifest says.`,
          { path: input.link.path, expected: expected.value, actual },
        ),
      )
    return yield* Effect.void
  })
}

function listSubstrateSnapshotDirectories(input: {
  readonly backupRoot: string
}): Effect.Effect<ReadonlyArray<string>, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const backupRoot = path.resolve(input.backupRoot)
    const backupRootExists = yield* fileSystem.exists(backupRoot)
    if (!backupRootExists) return []

    const entries = yield* fileSystem.readDirectory(backupRoot)
    const snapshots: Array<{
      readonly snapshotDir: string
      readonly createdAt: string
    }> = []
    for (const entry of entries) {
      if (!entry.startsWith("snapshot-")) continue
      const snapshotDir = path.join(backupRoot, entry)
      const info = yield* fileSystem.stat(snapshotDir)
      if (info.type !== "Directory") continue
      const manifestPath = path.join(
        snapshotDir,
        SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME,
      )
      const manifestExists = yield* fileSystem.exists(manifestPath)
      if (!manifestExists) continue
      const manifest = yield* readSnapshotManifest(manifestPath).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.succeed(undefined),
          onSuccess: (snapshotManifest) => Effect.succeed(snapshotManifest),
        }),
      )
      if (manifest) {
        snapshots.push({
          snapshotDir,
          createdAt: manifest.createdAt,
        })
      }
    }
    return snapshots
      .sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) ||
          right.snapshotDir.localeCompare(left.snapshotDir),
      )
      .map((snapshot) => snapshot.snapshotDir)
  }).pipe(Effect.mapError(normalizeBackupError))
}

export type SubstrateSnapshotRetentionResult = {
  readonly backupRoot: string
  readonly retained: ReadonlyArray<string>
  readonly pruned: ReadonlyArray<string>
}

export function pruneSubstrateSnapshots(input: {
  readonly backupRoot: string
  readonly retainCount: number
}): Effect.Effect<SubstrateSnapshotRetentionResult, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    if (
      !Number.isInteger(input.retainCount) ||
      !Number.isFinite(input.retainCount) ||
      input.retainCount < 1
    ) {
      return yield* Effect.fail(
        backupError("Snapshot retain count must be a positive integer.", {
          retainCount: input.retainCount,
        }),
      )
    }

    const fileSystem = yield* FileSystem
    const path = yield* Path
    const backupRoot = path.resolve(input.backupRoot)
    const snapshots = yield* listSubstrateSnapshotDirectories({ backupRoot })
    const retained = snapshots.slice(0, input.retainCount)
    const pruned = snapshots.slice(input.retainCount)
    for (const snapshotDir of pruned) {
      yield* fileSystem.remove(snapshotDir, {
        recursive: true,
        force: true,
      })
    }
    return { backupRoot, retained, pruned }
  }).pipe(Effect.mapError(normalizeBackupError))
}

export function snapshotSubstrateDatabase(input?: {
  readonly destinationDir?: string
  readonly attestationSource?: SubstrateSnapshotAttestationSource
}): Effect.Effect<
  SubstrateDatabaseSnapshot,
  Error,
  SqliteGatewayDatabase | FileSystem | Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const sqlite = yield* SqliteGatewayDatabase
    const lease = yield* Effect.serviceOption(SubstrateLeaseService)
    const roots = outerRuntimeRoots(
      path,
      Option.isSome(lease)
        ? { substrateRoot: lease.value.hold.substrateRoot }
        : undefined,
    )
    if (
      Option.isSome(lease) &&
      !pathContains({
        path,
        parent: roots.root,
        child: path.resolve(sqlite.path),
      })
    )
      return yield* Effect.fail(
        backupError(
          "The snapshot database is outside the actually held source substrate.",
        ),
      )
    yield* assertSubstrateRestoreAdmitted(roots.root)
    const currentSchemaIdentity = yield* requireExactDistroCurrentSchema(sqlite)
    const destinationRoot = path.resolve(
      input?.destinationDir ??
        defaultBackupRoot({ path, substrateRoot: roots.root }),
    )
    yield* assertSnapshotDestination({
      path,
      destinationRoot,
      dataRoot: roots.dataRoot,
      storeRoot: roots.storeRoot,
      workspacesRoot: roots.workspacesRoot,
    })

    const createdAt = new Date().toISOString()
    const snapshotDir = path.join(
      destinationRoot,
      `snapshot-${snapshotTimestamp(createdAt)}-${crypto.randomUUID()}`,
    )
    const snapshotSqlitePath = path.join(
      snapshotDir,
      SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
    )
    const manifestPath = path.join(
      snapshotDir,
      SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME,
    )
    yield* fileSystem.makeDirectory(snapshotDir, { recursive: true })
    const sqliteSha256 = yield* vacuumIntoSnapshot({
      sqlite,
      snapshotSqlitePath,
    }).pipe(
      Effect.mapError((error) =>
        backupError("Unable to snapshot the gateway SQLite database.", {
          snapshotSqlitePath,
          error,
        }),
      ),
    )

    const runtimeTree = yield* copyRuntimeTrees({
      roots,
      databasePath: sqlite.path,
      snapshotDir,
    })
    const manifest = decodeSnapshotManifest({
      schemaVersion: 3,
      currentSchemaIdentity,
      substrateRoot: roots.root,
      snapshotDir,
      sqlite: {
        path: SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
        sha256: sqliteSha256,
      },
      ...(Option.isSome(lease) ? { leaseEpoch: lease.value.hold.epoch } : {}),
      holderId: Option.isSome(lease) ? lease.value.hold.holderId : "unleased",
      createdAt,
      encryptedFileSecretStoreIncluded: false,
      sourceAttestation:
        input?.attestationSource === undefined
          ? undefined
          : SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME,
      runtimeTreeExcludedFilePatterns: [
        ...SUBSTRATE_SNAPSHOT_RUNTIME_TREE_EXCLUDES,
      ],
      runtimeTree,
    })
    yield* writeManifest({ manifest, manifestPath })
    if (input?.attestationSource !== undefined) {
      const authors = yield* Effect.serviceOption(
        CertifiedComputerAuthorLifecycle,
      )
      const facts = yield* Effect.serviceOption(FleetFactRepository)
      const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
      if (
        Option.isNone(authors) ||
        Option.isNone(facts) ||
        Option.isNone(verifier)
      ) {
        return yield* Effect.fail(
          backupError(
            "Signed snapshots require the actual admitted source author, fact repository, and verifier.",
          ),
        )
      }
      yield* publishSubstrateSnapshotAttestation({
        manifestPath,
        currentSchemaIdentity,
        source: input.attestationSource,
      }).pipe(
        Effect.provideService(CertifiedComputerAuthorLifecycle, authors.value),
        Effect.provideService(FleetFactRepository, facts.value),
        Effect.provideService(FleetEd25519Verifier, verifier.value),
      )
    }
    return {
      snapshotDir,
      sqlitePath: snapshotSqlitePath,
      manifestPath,
      manifest,
    }
  }).pipe(Effect.mapError(normalizeBackupError))
}

export function verifySubstrateSnapshot(input: {
  readonly snapshotDir: string
  readonly restoredRoot?: string
}): Effect.Effect<
  SubstrateSnapshotVerificationResult,
  Error,
  FileSystem | Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const snapshotDir = path.resolve(input.snapshotDir)
    const verifiedRoot = path.resolve(input.restoredRoot ?? snapshotDir)
    const manifest = yield* readSnapshotManifest(
      path.join(snapshotDir, SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME),
    )
    if (manifest.sourceAttestation !== undefined) {
      const attestation = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(SubstrateSnapshotAttestationSchema),
        { onExcessProperty: "error" },
      )(
        yield* fileSystem.readFileString(
          path.join(snapshotDir, manifest.sourceAttestation),
        ),
      )
      yield* verifySubstrateSnapshotAttestationSignature({
        attestation,
        manifestSha256: `sha256:${yield* sha256File(path.join(snapshotDir, SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME))}`,
      }).pipe(
        Effect.provide(
          fleetCryptoLayers(globalThis.crypto.subtle).pipe(
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      )
      if (
        JSON.stringify(attestation.payload.currentSchemaIdentity) !==
        JSON.stringify(manifest.currentSchemaIdentity)
      )
        return yield* Effect.fail(
          backupError(
            "Signed snapshot schema identity does not match its manifest.",
          ),
        )
    }
    const expectedCurrentSchemaIdentity = yield* distroCurrentSchemaIdentity()
    if (
      !snapshotIdentityRestorable({
        snapshot: manifest.currentSchemaIdentity,
        runtime: expectedCurrentSchemaIdentity,
      })
    ) {
      return yield* Effect.fail(
        backupError(
          manifest.currentSchemaIdentity.schemaId ===
            expectedCurrentSchemaIdentity.schemaId &&
            manifest.currentSchemaIdentity.generation >
              expectedCurrentSchemaIdentity.generation
            ? "This backup is from a newer Outer: update Outer to restore it."
            : "Snapshot current-schema identity is neither this runtime's nor a released generation it updates.",
          {
            expected: expectedCurrentSchemaIdentity,
            actual: manifest.currentSchemaIdentity,
          },
        ),
      )
    }
    const sqlitePath = path.join(
      verifiedRoot,
      SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
    )
    yield* preflightDistroCurrentSchemaPath({
      path: sqlitePath,
      allowEmpty: false,
    })
    const sqliteSha256 = yield* sha256File(sqlitePath)
    if (sqliteSha256 !== manifest.sqlite.sha256) {
      return yield* Effect.fail(
        backupError("Snapshot SQLite file does not match its manifest.", {
          path: SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
          expectedSha256: manifest.sqlite.sha256,
          actualSha256: sqliteSha256,
        }),
      )
    }
    const sqliteIntegrity = yield* sqliteIntegrityCheck(sqlitePath)
    if (sqliteIntegrity !== "ok") {
      return yield* Effect.fail(
        backupError("Snapshot SQLite integrity check failed.", {
          path: SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
          integrity: sqliteIntegrity,
        }),
      )
    }
    for (const directory of manifest.runtimeTree.directories) {
      yield* assertSafeSnapshotRelativePath(directory)
    }
    const verifiedEntries =
      verifiedRoot === snapshotDir
        ? manifest.runtimeTree.files
        : restorableFiles(manifest)
    for (const entry of verifiedEntries) {
      yield* verifyFileEntry({
        path,
        fileSystem,
        root: verifiedRoot,
        entry,
      })
    }
    if (verifiedRoot !== snapshotDir)
      for (const link of manifest.runtimeTree.links ?? [])
        yield* verifyLinkEntry({
          path,
          fileSystem,
          root: verifiedRoot,
          link,
        })
    return {
      ok: true as const,
      snapshotDir,
      verifiedRoot,
      manifest,
      sqliteIntegrity,
      verifiedFiles: verifiedEntries.length + 1,
    }
  }).pipe(Effect.mapError(normalizeBackupError))
}

export function restoreSubstrateSnapshot(input: {
  readonly snapshotDir: string
  readonly targetRoot: string
}): Effect.Effect<SubstrateSnapshotRestoreResult, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const snapshotDir = path.resolve(input.snapshotDir)
    const targetRoot = path.resolve(input.targetRoot)
    yield* verifySubstrateSnapshot({ snapshotDir })
    const manifest = yield* readSnapshotManifest(
      path.join(snapshotDir, SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME),
    )
    const snapshotManifestSha256 = `sha256:${yield* sha256File(path.join(snapshotDir, SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME))}`
    const pendingPath = path.join(
      targetRoot,
      SUBSTRATE_RESTORE_PENDING_FILENAME,
    )
    const sqlitePath = path.join(targetRoot, SUBSTRATE_SNAPSHOT_SQLITE_FILENAME)
    const resumeIncompleteRestore =
      (yield* fileSystem.exists(pendingPath)) &&
      !(yield* fileSystem.exists(sqlitePath))
    const sourceKey = manifest.runtimeTree.files.find((entry) =>
      isComputerKeyArtifact(entry.path),
    )
    const sourceKeyComputerId =
      sourceKey === undefined
        ? Option.none()
        : yield* fileSystem
            .readFileString(
              snapshotRelativePath(path, snapshotDir, sourceKey.path),
            )
            .pipe(
              Effect.flatMap(decodeRestoredSourceKey),
              Effect.map(({ computerId }) => computerId),
              Effect.option,
            )
    const recovery = resumeIncompleteRestore
      ? yield* readSubstrateRestorePending(targetRoot)
      : yield* Effect.gen(function* () {
          yield* assertTargetRootEmpty(targetRoot)
          yield* fileSystem.makeDirectory(targetRoot, { recursive: true })
          return yield* writeSubstrateRestorePending({
            targetRoot,
            pending: {
              schemaVersion: SUBSTRATE_RESTORE_PENDING_SCHEMA_VERSION,
              state: "recovery_required",
              snapshotManifestSha256,
              currentSchemaIdentity: manifest.currentSchemaIdentity,
              sourceComputerId: Option.getOrUndefined(
                Option.orElse(sourceKeyComputerId, () =>
                  backedUpComputerId(manifest.holderId),
                ),
              ),
              restoredAt: new Date().toISOString(),
            },
          })
        })
    if (
      recovery.snapshotManifestSha256 !== snapshotManifestSha256 ||
      recovery.currentSchemaIdentity.schemaId !==
        manifest.currentSchemaIdentity.schemaId ||
      recovery.currentSchemaIdentity.generation !==
        manifest.currentSchemaIdentity.generation ||
      recovery.currentSchemaIdentity.catalogFingerprint !==
        manifest.currentSchemaIdentity.catalogFingerprint
    ) {
      return yield* Effect.fail(
        backupError(
          "Incomplete restore pending marker does not bind this snapshot.",
          {
            targetRoot,
            expected: snapshotManifestSha256,
            actual: recovery.snapshotManifestSha256,
          },
        ),
      )
    }
    yield* fileSystem.writeFile(
      sqlitePath,
      yield* fileSystem.readFile(
        path.join(snapshotDir, SUBSTRATE_SNAPSHOT_SQLITE_FILENAME),
      ),
    )
    for (const directory of manifest.runtimeTree.directories) {
      yield* assertSafeSnapshotRelativePath(directory)
      yield* fileSystem.makeDirectory(
        snapshotRelativePath(path, targetRoot, directory),
        { recursive: true },
      )
    }
    for (const entry of restorableFiles(manifest)) {
      if (isComputerIdentityArtifact(entry.path)) {
        return yield* Effect.fail(
          backupError(
            "Snapshot restore cannot plant a computer identity or recovery generation.",
            { path: entry.path },
          ),
        )
      }
      yield* copySnapshotFile({
        path,
        fileSystem,
        sourceRoot: snapshotDir,
        targetRoot,
        entry,
      })
    }
    for (const link of manifest.runtimeTree.links ?? [])
      yield* restoreLink({ path, fileSystem, targetRoot, link })
    if (sourceKey !== undefined)
      yield* fileSystem.writeFile(
        path.join(targetRoot, SUBSTRATE_RESTORE_SOURCE_KEY_FILENAME),
        yield* fileSystem.readFile(
          snapshotRelativePath(path, snapshotDir, sourceKey.path),
        ),
        { mode: 0o600 },
      )
    const verification = yield* verifySubstrateSnapshot({
      snapshotDir,
      restoredRoot: targetRoot,
    })
    const runtime = yield* distroCurrentSchemaIdentity()
    const updated =
      manifest.currentSchemaIdentity.generation < runtime.generation
        ? yield* upgradeDistroCurrentSchemaPath(sqlitePath)
        : null
    return {
      recovery,
      snapshotDir,
      targetRoot,
      manifest,
      verification,
      updated,
    }
  }).pipe(Effect.mapError(normalizeBackupError))
}
