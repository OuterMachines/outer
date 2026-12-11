import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import * as Os from "node:os"
import { canonicalJson } from "@outer/utils/canonical-json"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import {
  type ComputerId,
  ComputerIdSchema,
} from "@outer/gate/contracts/computer-identity"
import {
  LEAD_WRITE_SCHEMA,
  leadComputerFolderMirrorsKey,
  LeadComputerFolderMirrorsSchema,
  leadFolderHeadKey,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import type {
  FolderMirrorPeerReply,
  FolderMirrorPeerRequest,
} from "@outer/gate/contracts/place-peer"
import {
  decodeSpaceFolderVersion,
  type FolderAuthoritySetInput,
  type FolderAuthoritySetResult,
  type FolderComputerMirrorSummary,
  type FolderLocalMirror,
  type FolderLocalMirrorSyncState,
  FolderLocalMirrorSyncStateSchema,
  type FolderMirrorBindInput,
  type FolderMirrorBindResult,
  type FolderMirrorInspectInput,
  type FolderMirrorInspectResult,
  type FolderMirrorSyncInput,
  type FolderMirrorSyncResult,
  type FolderMirrorUnbindInput,
  type FolderMirrorUnbindResult,
  type FolderMirrorUpdateInput,
  type FolderMirrorUpdateResult,
  type FolderMirrorsListInput,
  type FolderMirrorsListResult,
  type FolderVcsDivergencePolicy,
  FolderVcsDivergencePolicySchema,
  type ManagedFileTreeEntry,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderIdSchema,
  SpaceFolderReceiptIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, like } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Schedule,
  Schema,
  Stream,
  type Types,
} from "effect"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { ChildProcessSpawner } from "effect/process"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import {
  outerFolderCustodies,
  outerFolderLocalMirrors,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { folderStreamAuthor } from "#outer/folders/folder-stream"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import {
  readHostedRemotesFromLocalFolder,
  sanitizeFolderRemotes,
} from "#outer/folders/lead-vcs-bundles"
import {
  combineManagedFiles,
  holdsProtectedPaths,
  isProtectedHere,
} from "#outer/folders/native-managed-folder-provider"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  commitManagedTree,
  manifestAddressOf,
} from "#outer/folders/space-folder-files"
import { announceShownChange } from "#outer/journal/records-admitted"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadContent } from "#outer/lead/lead-content"
import { makeFolderClosurePuts } from "#outer/lead/lead-folder-puts"
import {
  openLeadFolderStore,
  type LeadFolderStore,
} from "#outer/lead/lead-folder-store"
import {
  LeadRecordSender,
  queueObjectWrite,
} from "#outer/lead/lead-record-sender"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import * as BunServices from "@outer/utils/bun-services"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { OuterUsersRepository } from "#outer/users/repository"

const PLAIN_DEBOUNCE_MS = 750
const VCS_DEBOUNCE_MS = 500
const PERIODIC_RECONCILE_INTERVAL = Duration.seconds(60)
const MASS_DELETE_MIN_FILES = 20
const MASS_DELETE_RATIO = 0.5
const MAX_CONFLICT_PATHS = 100

const PLAIN_TRANSIENT_NAMES = new Set([".DS_Store", "Thumbs.db", ".git", ".jj"])

const FORBIDDEN_SYSTEM_PREFIXES = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/private/etc",
  "/var",
  "/private/var",
  "/Library",
  "/Applications",
  "/proc",
  "/sys",
  "/dev",
]

const decodeMirrorsObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerFolderMirrorsSchema),
)

function mirrorError(
  code:
    | "descriptor_invalid"
    | "folder_missing"
    | "folder_authorization_denied"
    | "provider_unavailable"
    | "folder_head_conflict",
  message: string,
  folderId?: SpaceFolderId,
  cause?: unknown,
) {
  const fields: Types.Mutable<
    ConstructorParameters<typeof SpaceFolderError>[0]
  > = { code, message }
  if (folderId !== undefined) fields.folderId = folderId
  if (cause !== undefined) fields.cause = cause
  return new SpaceFolderError(fields)
}

function isPlainTransient(name: string) {
  return (
    PLAIN_TRANSIENT_NAMES.has(name) ||
    name.startsWith("._") ||
    name.startsWith(".outer-sync-tmp-") ||
    name.endsWith(".swp") ||
    name.endsWith("~")
  )
}

function pathsOverlap(left: string, right: string, sep: string) {
  if (left === right) return true
  const a = left.endsWith(sep) ? left : `${left}${sep}`
  const b = right.endsWith(sep) ? right : `${right}${sep}`
  return a.startsWith(b) || b.startsWith(a)
}

function conflictCopyPath(
  relativePath: string,
  computerName: string,
  dateIso: string,
) {
  const safeName = computerName
    .replaceAll(/[^A-Za-z0-9._ -]/gu, "")
    .trim()
    .slice(0, 40)
  const day = dateIso.slice(0, 10)
  const slash = relativePath.lastIndexOf("/")
  const dir = slash < 0 ? "" : relativePath.slice(0, slash + 1)
  const base = slash < 0 ? relativePath : relativePath.slice(slash + 1)
  const dot = base.lastIndexOf(".")
  const suffix = ` (conflict from ${safeName || "this computer"} ${day})`
  if (dot <= 0) return `${dir}${base}${suffix}`
  return `${dir}${base.slice(0, dot)}${suffix}${base.slice(dot)}`
}

function parseConflictPaths(json: string): ReadonlyArray<string> {
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : []
  } catch {
    return []
  }
}

const DescriptorBranchSchema = Schema.Struct({
  folder: Schema.optional(
    Schema.Struct({
      branch: Schema.optional(Schema.String),
      parent: Schema.optional(Schema.String),
    }),
  ),
  defaultBranch: Schema.optional(Schema.String),
  defaultBookmark: Schema.optional(Schema.String),
})
const decodeDescriptorBranch = Schema.decodeUnknownOption(
  DescriptorBranchSchema,
)

const CommitProviderRefSchema = Schema.Struct({
  folderCommitSha: Schema.optional(Schema.String),
  commitSha: Schema.optional(Schema.String),
  commitId: Schema.optional(Schema.String),
})
const decodeCommitProviderRef = Schema.decodeUnknownOption(
  CommitProviderRefSchema,
)
const decodeCommitProviderRefJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(CommitProviderRefSchema),
)

const decodeSyncPolicy = (value: string): "auto" | "paused" =>
  value === "paused" ? "paused" : "auto"

const decodeVcsDivergencePolicyOption = Schema.decodeUnknownOption(
  FolderVcsDivergencePolicySchema,
)
const decodeVcsDivergencePolicy = (value: string): FolderVcsDivergencePolicy =>
  Option.getOrElse(
    decodeVcsDivergencePolicyOption(value),
    () => "smart_rebase" as const,
  )

const decodeSyncStateOption = Schema.decodeUnknownOption(
  FolderLocalMirrorSyncStateSchema,
)
const decodeSyncState = (value: string): FolderLocalMirrorSyncState =>
  Option.getOrElse(decodeSyncStateOption(value), () => "error" as const)

const SAFE_TRACKED_BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/u

function safeTrackedBranch(candidate: string | undefined): string | undefined {
  if (candidate === undefined) return undefined
  const trimmed = candidate.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > 255 ||
    trimmed.startsWith("-") ||
    trimmed.includes("..") ||
    !SAFE_TRACKED_BRANCH.test(trimmed)
  )
    return undefined
  return trimmed
}

function trackedBranchOf(folder: SpaceFolder): string {
  const decoded = decodeDescriptorBranch(folder.descriptor)
  if (Option.isSome(decoded)) {
    const { folder: folderSpec, defaultBranch, defaultBookmark } = decoded.value
    const found =
      safeTrackedBranch(folderSpec?.branch) ??
      safeTrackedBranch(folderSpec?.parent) ??
      safeTrackedBranch(defaultBranch) ??
      safeTrackedBranch(defaultBookmark)
    if (found !== undefined) return found
  }
  return "main"
}

function commitIdOfVersion(version: SpaceFolderVersion): string | null {
  const decoded = decodeCommitProviderRef(version.ref.providerRef)
  if (Option.isNone(decoded)) return null
  return (
    decoded.value.folderCommitSha ??
    decoded.value.commitSha ??
    decoded.value.commitId ??
    null
  )
}

const decodeProviderRefObject = Schema.decodeUnknownOption(
  GatewayJsonObjectSchema,
)

function providerRefForCommit(
  folder: SpaceFolder,
  head: SpaceFolderVersion,
  commitId: string,
) {
  const prevDecoded = decodeCommitProviderRef(head.ref.providerRef)
  const prevObj = Option.getOrElse(
    decodeProviderRefObject(head.ref.providerRef),
    () => ({}),
  )
  if (folder.kindId === "outer.vcs.jj") {
    return {
      ...prevObj,
      kind: "jj_commit",
      commitId,
    }
  }
  return Option.isSome(prevDecoded) &&
    prevDecoded.value.folderCommitSha !== undefined
    ? {
        ...prevObj,
        kind: "git_commit",
        commitSha: commitId,
        folderCommitSha: commitId,
      }
    : {
        ...prevObj,
        kind: "git_commit",
        commitSha: commitId,
      }
}

type FolderMirrorsApi = {
  readonly list: (
    actor: OwnerPrincipalRef,
    input: FolderMirrorsListInput,
  ) => Effect.Effect<FolderMirrorsListResult, SpaceFolderError>
  readonly inspect: (
    actor: OwnerPrincipalRef,
    input: FolderMirrorInspectInput,
  ) => Effect.Effect<FolderMirrorInspectResult, SpaceFolderError>
  readonly bind: (
    actor: OwnerPrincipalRef,
    input: FolderMirrorBindInput,
  ) => Effect.Effect<FolderMirrorBindResult, SpaceFolderError>
  readonly unbind: (
    actor: OwnerPrincipalRef,
    input: FolderMirrorUnbindInput,
  ) => Effect.Effect<FolderMirrorUnbindResult, SpaceFolderError>
  readonly update: (
    actor: OwnerPrincipalRef,
    input: FolderMirrorUpdateInput,
  ) => Effect.Effect<FolderMirrorUpdateResult, SpaceFolderError>
  readonly sync: (
    actor: OwnerPrincipalRef,
    input: FolderMirrorSyncInput,
  ) => Effect.Effect<FolderMirrorSyncResult, SpaceFolderError>
  readonly convertAuthority: (
    actor: OwnerPrincipalRef,
    input: FolderAuthoritySetInput,
  ) => Effect.Effect<FolderAuthoritySetResult, SpaceFolderError>
  readonly answerPeer: (
    personId: string,
    request: FolderMirrorPeerRequest,
  ) => Effect.Effect<FolderMirrorPeerReply>
  readonly syncLocalMirrorNow: (
    folderId: SpaceFolderId,
    options?: {
      readonly force?: boolean
      readonly confirmMassDelete?: boolean
    },
  ) => Effect.Effect<FolderLocalMirror | null, SpaceFolderError>
}

export class FolderMirrors extends Context.Service<
  FolderMirrors,
  FolderMirrorsApi
>()("@outer/distro/FolderMirrors") {}

export const folderMirrorsLayer = Layer.effect(
  FolderMirrors,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const localIdentity = yield* LocalComputerIdentity
    const pairings = yield* OuterComputerPairingRepository
    const calls = yield* Effect.serviceOption(ComputerServiceCalls)
    const leadClients = yield* Effect.serviceOption(LeadClients)
    const leadSigner = yield* Effect.serviceOption(LeadSigner)
    const leadSender = yield* Effect.serviceOption(LeadRecordSender)
    const leadContent = yield* Effect.serviceOption(LeadContent)
    const placeAttachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    const usersRepository = yield* Effect.serviceOption(OuterUsersRepository)
    const folderStore = yield* openLeadFolderStore
    const runtimeRoots = yield* resolveOuterRuntimeRoots
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const scope = yield* Effect.scope

    const readRemotesAt = (folderPath: string) =>
      readHostedRemotesFromLocalFolder(folderPath).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      )

    const syncPermits = makeKeyedPermits()
    const syncQueue = yield* Queue.unbounded<SpaceFolderId>()
    const watchers = new Map<string, Array<Fs.FSWatcher>>()
    const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const echoSuppressUntil = new Map<string, number>()

    const localComputer = yield* localIdentity.current()
    const localComputerId = Schema.decodeUnknownSync(ComputerIdSchema)(
      localComputer.computerId,
    )
    const localComputerName = yield* localIdentity.named().pipe(
      Effect.map((named) => named.name),
      Effect.orElseSucceed(() => Os.hostname()),
    )

    const hostCommandEnv = () =>
      makeHostProcessEnvironment({
        purpose: "platform_observation",
        launchDeclaration: {
          PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
        },
      })

    const runCmdRaw = (
      cmd: string,
      args: ReadonlyArray<string>,
      cwd?: string,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentProjection = yield* hostCommandEnv()
          const handle = yield* spawnProjectedCommand(
            makeProjectedCommand(cmd, args, {
              environmentProjection,
              ...(cwd === undefined ? {} : { cwd }),
              stdin: "ignore",
            }),
          )
          const [stdout, stderr] = yield* Effect.all(
            [
              handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
              handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            ],
            { concurrency: 2 },
          )
          const code = Number(yield* handle.exitCode)
          if (code !== 0)
            return yield* Effect.fail(
              new Error(stderr.trim() || `${cmd} exited with code ${code}`),
            )
          return stdout
        }),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      )

    const runCmd = (cmd: string, args: ReadonlyArray<string>, cwd?: string) =>
      runCmdRaw(cmd, args, cwd).pipe(Effect.map((stdout) => stdout.trim()))

    const runCmdExit = (
      cmd: string,
      args: ReadonlyArray<string>,
      cwd?: string,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentProjection = yield* hostCommandEnv()
          const handle = yield* spawnProjectedCommand(
            makeProjectedCommand(cmd, args, {
              environmentProjection,
              ...(cwd === undefined ? {} : { cwd }),
              stdin: "ignore",
            }),
          )
          return Number(yield* handle.exitCode)
        }),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      )

    const rowToMirror = (
      row: typeof outerFolderLocalMirrors.$inferSelect,
    ): FolderLocalMirror => ({
      folderId: Schema.decodeUnknownSync(SpaceFolderIdSchema)(row.folderId),
      computerId: localComputerId,
      localPath: row.localPath,
      syncPolicy: decodeSyncPolicy(row.syncPolicy),
      vcsDivergencePolicy: decodeVcsDivergencePolicy(row.vcsDivergencePolicy),
      lastSyncedVersionId:
        row.lastSyncedVersionId === null
          ? null
          : Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
              row.lastSyncedVersionId,
            ),
      lastSyncedAt: row.lastSyncedAt,
      syncState: decodeSyncState(row.syncState),
      stateDetail: row.stateDetail,
      conflictPaths: parseConflictPaths(row.conflictPathsJson),
      missingSince: row.missingSince,
      updatedAt: row.updatedAt,
    })

    const ownerOfFolder = (folder: SpaceFolder): Effect.Effect<LeadOwner> =>
      readSpaceIdentity(database, folder.spaceId).pipe(
        Effect.map((identity) =>
          identity?.ownerKind === "collective"
            ? ({
                kind: "collective",
                collectiveContextId: identity.ownerId,
              } satisfies LeadOwner)
            : ({
                kind: "context_identity",
                contextIdentityId:
                  identity?.ownerId ??
                  (folder.registeredBy.kind === "context_identity"
                    ? folder.registeredBy.contextIdentityId
                    : folder.registeredBy.collectiveContextId),
              } satisfies LeadOwner),
        ),
        Effect.orElseSucceed(
          (): LeadOwner =>
            folder.registeredBy.kind === "context_identity"
              ? {
                  kind: "context_identity",
                  contextIdentityId: folder.registeredBy.contextIdentityId,
                }
              : {
                  kind: "collective",
                  collectiveContextId: folder.registeredBy.collectiveContextId,
                },
        ),
      )

    const publishMirrorStatusToLead = (owner: LeadOwner) =>
      Effect.gen(function* () {
        if (Option.isNone(leadSigner)) return
        const ownerPrincipalKind = owner.kind
        const ownerPrincipalId =
          owner.kind === "context_identity"
            ? owner.contextIdentityId
            : owner.collectiveContextId
        const rows = yield* database.db
          .select({ mirror: outerFolderLocalMirrors })
          .from(outerFolderLocalMirrors)
          .innerJoin(
            outerSpaceFolders,
            eq(outerFolderLocalMirrors.folderId, outerSpaceFolders.folderId),
          )
          .innerJoin(
            outerUserSpaces,
            eq(outerSpaceFolders.spaceId, outerUserSpaces.id),
          )
          .where(
            and(
              eq(outerUserSpaces.ownerPrincipalKind, ownerPrincipalKind),
              eq(outerUserSpaces.ownerPrincipalId, ownerPrincipalId),
            ),
          )
          .all()
          .pipe(Effect.map((joined) => joined.map((entry) => entry.mirror)))
        const key = leadComputerFolderMirrorsKey(localComputerId)
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()
        const payload = {
          computerId: localComputerId,
          mirrors: rows.map((row) => ({
            folderId: row.folderId,
            localPath: row.localPath,
            syncPolicy: decodeSyncPolicy(row.syncPolicy),
            syncState: decodeSyncState(row.syncState),
            stateDetail: row.stateDetail,
            conflictPaths: parseConflictPaths(row.conflictPathsJson),
            lastSyncedVersionId: row.lastSyncedVersionId,
            lastSyncedAt: row.lastSyncedAt,
            updatedAt: row.updatedAt,
          })),
          updatedAt: now,
        }
        if (Option.isSome(leadClients)) {
          const client = leadClients.value.of(owner)
          for (let tried = 0; tried < 3; tried += 1) {
            const answer = yield* client.read({ keys: [key] })
            if (answer.outcome !== "read") break
            const current = Option.fromUndefinedOr(answer.objects[0])
            const write = yield* leadSigner.value.write({
              schema: LEAD_WRITE_SCHEMA,
              author: localComputerId,
              owner,
              key,
              expected: Option.isSome(current) ? current.value.version : null,
              value: payload,
              content: [],
              writtenAt: now,
            })
            const written = yield* client.write({ write })
            if (written.outcome === "written") return
            if (written.reason !== "version_moved") break
          }
        }
        if (Option.isNone(leadSender)) return
        const ownerId = leadOwnerId(owner)
        const current = yield* database.db
          .select({ version: outerLeadObjects.version })
          .from(outerLeadObjects)
          .where(
            and(
              eq(outerLeadObjects.owner, ownerId),
              eq(outerLeadObjects.key, key),
            ),
          )
          .get()
        yield* queueObjectWrite(
          {
            sender: leadSender.value,
            signer: leadSigner.value,
            author: Effect.succeed(localComputerId),
          },
          {
            owner,
            key,
            base: current?.version ?? null,
            value: payload,
            content: [],
          },
        )
      }).pipe(Effect.ignore)

    const publishStatusForAllOwners = Effect.gen(function* () {
      const personIds = new Set<string>()
      if (Option.isSome(placeAttachments)) {
        const owner = yield* placeAttachments.value.hostOwner.pipe(
          Effect.orElseSucceed(() => null),
        )
        if (owner !== null) personIds.add(owner.contextIdentityId)
      }
      if (Option.isSome(usersRepository)) {
        const active = yield* usersRepository.value
          .listActivePersons()
          .pipe(Effect.orElseSucceed(() => []))
        for (const id of active) personIds.add(id)
      }
      for (const personId of personIds) {
        yield* publishMirrorStatusToLead({
          kind: "context_identity",
          contextIdentityId: personId,
        })
      }
    }).pipe(Effect.ignore)

    const updateMirrorRow = (
      folderId: string,
      patch: Partial<typeof outerFolderLocalMirrors.$inferInsert>,
      owner?: LeadOwner,
    ) =>
      Effect.gen(function* () {
        const existing = yield* database.db
          .select()
          .from(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, folderId))
          .get()
        if (existing !== undefined) {
          const changed =
            (patch.localPath !== undefined &&
              existing.localPath !== patch.localPath) ||
            (patch.syncPolicy !== undefined &&
              existing.syncPolicy !== patch.syncPolicy) ||
            (patch.syncState !== undefined &&
              existing.syncState !== patch.syncState) ||
            (patch.lastSyncedVersionId !== undefined &&
              existing.lastSyncedVersionId !== patch.lastSyncedVersionId) ||
            (patch.lastSyncedTreeDigest !== undefined &&
              existing.lastSyncedTreeDigest !== patch.lastSyncedTreeDigest) ||
            (patch.lastSyncedAt !== undefined &&
              existing.lastSyncedAt !== patch.lastSyncedAt) ||
            (patch.stateDetail !== undefined &&
              existing.stateDetail !== patch.stateDetail) ||
            (patch.conflictPathsJson !== undefined &&
              existing.conflictPathsJson !== patch.conflictPathsJson) ||
            (patch.missingSince !== undefined &&
              existing.missingSince !== patch.missingSince)
          if (!changed) return rowToMirror(existing)
        }
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()
        yield* database.db
          .update(outerFolderLocalMirrors)
          .set({ ...patch, updatedAt: now })
          .where(eq(outerFolderLocalMirrors.folderId, folderId))
          .run()
        const updated = yield* database.db
          .select()
          .from(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, folderId))
          .get()
        if (owner !== undefined) yield* publishMirrorStatusToLead(owner)
        else yield* publishStatusForAllOwners
        return updated === undefined ? null : rowToMirror(updated)
      }).pipe(
        Effect.mapError((cause) =>
          mirrorError(
            "provider_unavailable",
            "Could not update local mirror state.",
            Schema.decodeUnknownSync(SpaceFolderIdSchema)(folderId),
            cause,
          ),
        ),
      )

    const resolveSafeCandidatePath = (rawPath: string) =>
      Effect.gen(function* () {
        const trimmed = rawPath.trim()
        if (trimmed.length === 0 || !path.isAbsolute(trimmed))
          return yield* Effect.fail("Local folder path must be absolute.")
        const normalized = path.resolve(trimmed)
        let cursor = normalized
        const trailing: Array<string> = []
        while (true) {
          const exists = yield* fileSystem
            .exists(cursor)
            .pipe(Effect.orElseSucceed(() => false))
          if (exists) {
            const real = yield* fileSystem
              .realPath(cursor)
              .pipe(Effect.orElseSucceed(() => cursor))
            return trailing.length === 0
              ? real
              : path.join(real, ...trailing.reverse())
          }
          const parent = path.dirname(cursor)
          if (parent === cursor) return normalized
          trailing.push(path.basename(cursor))
          cursor = parent
        }
      })

    const checkPathSafety = (
      resolved: string,
      folderId: SpaceFolderId,
    ): Effect.Effect<string | null> =>
      Effect.gen(function* () {
        const home = Os.homedir()
        if (resolved === "/" || resolved === home)
          return "Cannot sync the filesystem root or your entire home directory."
        for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
          if (resolved === prefix || resolved.startsWith(`${prefix}/`))
            return `Cannot sync a system directory (${prefix}).`
        }
        const outerPaths = [
          runtimeRoots.root,
          ...(database.path === ":memory:"
            ? []
            : [path.dirname(database.path)]),
        ]
        for (const outerDir of outerPaths) {
          const realOuter = yield* fileSystem
            .realPath(outerDir)
            .pipe(Effect.orElseSucceed(() => path.resolve(outerDir)))
          if (pathsOverlap(resolved, realOuter, path.sep))
            return "Cannot sync Outer's own internal data or custody directory."
        }
        const existing = yield* database.db
          .select({
            folderId: outerFolderLocalMirrors.folderId,
            localPath: outerFolderLocalMirrors.localPath,
          })
          .from(outerFolderLocalMirrors)
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        for (const row of existing) {
          if (row.folderId === folderId) continue
          if (pathsOverlap(resolved, row.localPath, path.sep))
            return `This path overlaps an already-synced folder (${row.localPath}).`
        }
        return null
      })

    const inspectLocalPath = (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolderId,
      rawPath: string,
    ): Effect.Effect<FolderMirrorInspectResult, SpaceFolderError> =>
      Effect.gen(function* () {
        const folder = yield* repository.get(actor, folderId)
        const resolvedResult = yield* Effect.result(
          resolveSafeCandidatePath(rawPath),
        )
        if (resolvedResult._tag === "Failure") {
          return {
            status: "refused",
            resolvedPath: rawPath,
            message: resolvedResult.failure,
          } satisfies FolderMirrorInspectResult
        }
        const resolved = resolvedResult.success
        const unsafe = yield* checkPathSafety(resolved, folderId)
        if (unsafe !== null) {
          return {
            status: "refused",
            resolvedPath: resolved,
            message: unsafe,
          } satisfies FolderMirrorInspectResult
        }
        const exists = yield* fileSystem
          .exists(resolved)
          .pipe(Effect.orElseSucceed(() => false))
        if (!exists) {
          return {
            status: "empty_or_new",
            resolvedPath: resolved,
            message: `Will create ${resolved} and sync from ${folder.displayName}.`,
          } satisfies FolderMirrorInspectResult
        }
        const stat = yield* fileSystem
          .stat(resolved)
          .pipe(Effect.orElseSucceed(() => null))
        if (stat === null || stat.type !== "Directory") {
          return {
            status: "refused",
            resolvedPath: resolved,
            message: "The chosen path exists and is not a directory.",
          } satisfies FolderMirrorInspectResult
        }
        const entries = (yield* fileSystem
          .readDirectory(resolved)
          .pipe(Effect.orElseSucceed(() => []))).filter(
          (name) =>
            !isPlainTransient(name) || name === ".git" || name === ".jj",
        )
        if (entries.length === 0) {
          return {
            status: "empty_or_new",
            resolvedPath: resolved,
            message: `Empty folder ready to sync with ${folder.displayName}.`,
          } satisfies FolderMirrorInspectResult
        }
        if (folder.kindId === NativeManagedFileTreeKindMetadata.kindId) {
          return {
            status: "existing_plain_folder",
            resolvedPath: resolved,
            fileCount: entries.length,
            message: `Existing folder (${entries.length} top-level entries) — will merge cleanly with ${folder.displayName} without deleting local files.`,
          } satisfies FolderMirrorInspectResult
        }
        const hasGit = entries.includes(".git")
        const hasJj = entries.includes(".jj")
        if (!hasGit && !hasJj) {
          return {
            status: "refused",
            resolvedPath: resolved,
            message:
              "This folder already contains non-repository files. Choose an empty folder or an existing checkout of this repository.",
          } satisfies FolderMirrorInspectResult
        }
        const versionRows = yield* database.db
          .select({ providerRefJson: outerSpaceFolderVersions.providerRefJson })
          .from(outerSpaceFolderVersions)
          .where(eq(outerSpaceFolderVersions.folderId, folderId))
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        const knownCommits = new Set<string>()
        for (const row of versionRows) {
          const decoded = decodeCommitProviderRefJson(row.providerRefJson)
          if (Option.isNone(decoded)) continue
          if (decoded.value.commitId !== undefined)
            knownCommits.add(decoded.value.commitId)
          if (decoded.value.commitSha !== undefined)
            knownCommits.add(decoded.value.commitSha)
          if (decoded.value.folderCommitSha !== undefined)
            knownCommits.add(decoded.value.folderCommitSha)
        }
        let matches = false
        for (const commit of knownCommits) {
          const code = yield* runCmdExit(
            "git",
            ["cat-file", "-e", `${commit}^{commit}`],
            resolved,
          ).pipe(Effect.orElseSucceed(() => 1))
          if (code === 0) {
            matches = true
            break
          }
        }
        if (!matches && folder.remotes && folder.remotes.length > 0) {
          const localRemotes = yield* readRemotesAt(resolved)
          const folderUrls = new Set(folder.remotes.map((r) => r.url))
          matches = localRemotes.some((r) => folderUrls.has(r.url))
        }
        if (matches) {
          return {
            status: "existing_matching_repo",
            resolvedPath: resolved,
            message: `Found existing checkout matching ${folder.displayName} — will pre-seed locally and sync only missing commits.`,
          } satisfies FolderMirrorInspectResult
        }
        return {
          status: "refused",
          resolvedPath: resolved,
          message:
            "This directory contains a different Git/Jujutsu repository that shares no commits or remotes with this Folder.",
        } satisfies FolderMirrorInspectResult
      })

    const custodyGitDirFor = (folder: SpaceFolder) =>
      Effect.gen(function* () {
        const custodyRow = yield* database.db
          .select({ custodyRoot: outerFolderCustodies.custodyRoot })
          .from(outerFolderCustodies)
          .where(eq(outerFolderCustodies.folderId, folder.folderId))
          .limit(1)
          .get()
          .pipe(Effect.orElseSucceed(() => undefined))
        const custodyBase =
          custodyRow?.custodyRoot ??
          path.join(
            path.dirname(
              database.path === ":memory:" ? runtimeRoots.root : database.path,
            ),
            "space-folders",
            "custody",
            encodeURIComponent(folder.folderId),
          )
        const jjGit = path.join(custodyBase, "repository", ".git")
        if (
          yield* fileSystem
            .exists(jjGit)
            .pipe(Effect.orElseSucceed(() => false))
        )
          return jjGit
        const gitMirror = path.join(custodyBase, "mirror.git")
        if (
          yield* fileSystem
            .exists(gitMirror)
            .pipe(Effect.orElseSucceed(() => false))
        )
          return gitMirror
        return folder.kindId === "outer.vcs.jj" ? jjGit : gitMirror
      })

    const localGitDirOf = (localPath: string, isJj: boolean) =>
      Effect.gen(function* () {
        if (isJj) {
          const out = yield* runCmd(
            "jj",
            ["--ignore-working-copy", "git", "root"],
            localPath,
          ).pipe(Effect.option)
          if (Option.isSome(out) && out.value.length > 0) return out.value
        }
        return path.join(localPath, ".git")
      })

    const applyRemotesToLocalGit = (
      gitDir: string,
      remotes: SpaceFolder["remotes"],
    ) =>
      remotes === undefined || remotes.length === 0
        ? Effect.void
        : Effect.forEach(
            remotes,
            (remote) =>
              runCmd("git", [
                "--git-dir",
                gitDir,
                "config",
                `remote.${remote.name}.url`,
                remote.url,
              ]).pipe(
                Effect.andThen(
                  runCmd("git", [
                    "--git-dir",
                    gitDir,
                    "config",
                    `remote.${remote.name}.fetch`,
                    `+refs/heads/*:refs/remotes/${remote.name}/*`,
                  ]),
                ),
                Effect.ignore,
              ),
            { discard: true },
          )

    const plainFileStatCache = new WeakMap<
      object,
      Map<
        string,
        {
          readonly mtimeMs: number
          readonly ctimeMs: number
          readonly size: number
          readonly ino: number
          readonly dev: number
          readonly contentDigest: string
          readonly byteLength: number
        }
      >
    >()

    const scanPlainDirectory = (
      rootPath: string,
      store: LeadFolderStore,
    ): Effect.Effect<
      {
        readonly entries: ReadonlyArray<ManagedFileTreeEntry>
        readonly fileCount: number
      },
      SpaceFolderError
    > =>
      Effect.gen(function* () {
        let statCache = plainFileStatCache.get(store.content)
        if (statCache === undefined) {
          statCache = new Map()
          plainFileStatCache.set(store.content, statCache)
        }
        const realRoot = yield* fileSystem
          .realPath(rootPath)
          .pipe(Effect.orElseSucceed(() => rootPath))
        const scanStartedAtMs = yield* Clock.currentTimeMillis
        const entries: Array<ManagedFileTreeEntry> = []
        let fileCount = 0
        const walk = (
          dir: string,
          relPrefix: string,
        ): Effect.Effect<void, SpaceFolderError> =>
          Effect.gen(function* () {
            const names = (yield* fileSystem
              .readDirectory(dir)
              .pipe(Effect.orElseSucceed(() => []))).toSorted((left, right) =>
              left.localeCompare(right),
            )
            for (const name of names) {
              if (isPlainTransient(name)) continue
              const full = path.join(dir, name)
              const rel = relPrefix === "" ? name : `${relPrefix}/${name}`
              const lstat = yield* Effect.try({
                try: () => Fs.lstatSync(full),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
              if (lstat === null) continue
              if (lstat.isSymbolicLink()) {
                const targetReal = yield* fileSystem
                  .realPath(full)
                  .pipe(Effect.orElseSucceed(() => null))
                if (
                  targetReal === null ||
                  !pathsOverlap(targetReal, realRoot, path.sep)
                )
                  continue
              }
              if (lstat.isDirectory()) {
                entries.push({
                  kind: "directory",
                  path: rel,
                  mode: 0o755,
                })
                yield* walk(full, rel)
              } else if (lstat.isFile()) {
                const cached = statCache.get(full)
                let contentDigest: string
                let byteLength: number
                if (
                  cached !== undefined &&
                  cached.mtimeMs === lstat.mtimeMs &&
                  cached.ctimeMs === lstat.ctimeMs &&
                  cached.size === lstat.size &&
                  cached.ino === lstat.ino &&
                  cached.dev === lstat.dev
                ) {
                  contentDigest = cached.contentDigest
                  byteLength = cached.byteLength
                } else {
                  const imported = yield* store.content
                    .importFile(full)
                    .pipe(
                      Effect.mapError((cause) =>
                        mirrorError(
                          "provider_unavailable",
                          `Could not read local file ${rel}.`,
                          undefined,
                          cause,
                        ),
                      ),
                    )
                  contentDigest = imported.contentDigest
                  byteLength = imported.byteLength
                  const statSettled =
                    lstat.mtimeMs <= scanStartedAtMs - 1_000 &&
                    lstat.ctimeMs <= scanStartedAtMs - 1_000
                  if (statSettled) {
                    if (statCache.size >= 20_000) statCache.clear()
                    statCache.set(full, {
                      mtimeMs: lstat.mtimeMs,
                      ctimeMs: lstat.ctimeMs,
                      size: lstat.size,
                      ino: lstat.ino,
                      dev: lstat.dev,
                      contentDigest,
                      byteLength,
                    })
                  } else {
                    statCache.delete(full)
                  }
                }
                const executable = (lstat.mode & 0o111) !== 0
                entries.push({
                  kind: "file",
                  path: rel,
                  mode: executable ? 0o755 : 0o644,
                  blobAddress: contentDigest,
                  byteLength,
                })
                fileCount += 1
              }
            }
          })
        yield* walk(realRoot, "")
        return { entries, fileCount }
      })

    const materializePlainTreeToDisk = (input: {
      readonly folderId: string
      readonly rootPath: string
      readonly targetManifest: string
      readonly store: LeadFolderStore
    }) =>
      Effect.gen(function* () {
        const flat = yield* input.store.trees.flatten(input.targetManifest)
        const expectedDirs = new Set<string>()
        const expectedFiles = new Map<
          string,
          Extract<ManagedFileTreeEntry, { readonly kind: "file" }>
        >()
        for (const entry of flat) {
          if (entry.kind === "directory") expectedDirs.add(entry.path)
          else if (entry.kind === "file") expectedFiles.set(entry.path, entry)
        }
        yield* fileSystem
          .makeDirectory(input.rootPath, { recursive: true })
          .pipe(
            Effect.mapError((cause) =>
              mirrorError(
                "provider_unavailable",
                "Could not create synced folder directory.",
                undefined,
                cause,
              ),
            ),
          )
        const suppressUntil = Date.now() + 2_000
        echoSuppressUntil.set(input.folderId, suppressUntil)
        const ensureRealDir = (relDir: string) =>
          Effect.gen(function* () {
            let current = input.rootPath
            for (const segment of relDir.split("/")) {
              if (segment === "" || segment === ".") continue
              if (segment === "..") {
                yield* Effect.fail(
                  mirrorError(
                    "descriptor_invalid",
                    `Refused unsafe mirror path ${relDir}.`,
                  ),
                )
              }
              current = path.join(current, segment)
              const lstat = yield* Effect.try({
                try: () => Fs.lstatSync(current),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
              if (lstat !== null && !lstat.isDirectory()) {
                yield* fileSystem
                  .remove(current, { force: true })
                  .pipe(Effect.ignore)
              }
              yield* fileSystem
                .makeDirectory(current, { recursive: true })
                .pipe(Effect.ignore)
            }
          })
        for (const dir of [...expectedDirs].toSorted()) {
          yield* ensureRealDir(dir)
        }
        for (const [rel, file] of expectedFiles) {
          const relParent = path.dirname(rel)
          if (relParent !== "." && relParent !== "") {
            yield* ensureRealDir(relParent)
          }
          const dest = path.join(input.rootPath, rel)
          const parent = path.dirname(dest)
          const tmp = path.join(
            parent,
            `.outer-sync-tmp-${crypto.randomUUID().slice(0, 8)}`,
          )
          yield* input.store.content
            .exportFile({
              contentDigest: file.blobAddress,
              byteLength: file.byteLength,
              targetPath: tmp,
            })
            .pipe(
              Effect.mapError((cause) =>
                mirrorError(
                  "provider_unavailable",
                  `Could not materialize ${rel}.`,
                  undefined,
                  cause,
                ),
              ),
            )
          if ((file.mode & 0o111) !== 0) {
            yield* fileSystem.chmod(tmp, 0o755).pipe(Effect.ignore)
          }
          yield* fileSystem
            .rename(tmp, dest)
            .pipe(
              Effect.mapError((cause) =>
                mirrorError(
                  "provider_unavailable",
                  `Could not atomically replace ${rel}.`,
                  undefined,
                  cause,
                ),
              ),
            )
        }
        // Remove local files/dirs that are no longer in targetManifest
        const removeExtra = (
          dir: string,
          relPrefix: string,
        ): Effect.Effect<void> =>
          Effect.gen(function* () {
            const names = yield* fileSystem
              .readDirectory(dir)
              .pipe(Effect.orElseSucceed(() => []))
            for (const name of names) {
              if (isPlainTransient(name)) continue
              const full = path.join(dir, name)
              const rel = relPrefix === "" ? name : `${relPrefix}/${name}`
              const lstat = yield* Effect.try({
                try: () => Fs.lstatSync(full),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
              if (lstat === null) continue
              if (lstat.isDirectory()) {
                yield* removeExtra(full, rel)
                if (
                  !expectedDirs.has(rel) &&
                  ![...expectedFiles.keys()].some((k) =>
                    k.startsWith(`${rel}/`),
                  )
                ) {
                  yield* fileSystem
                    .remove(full, { recursive: true, force: true })
                    .pipe(Effect.ignore)
                }
              } else if (!expectedFiles.has(rel)) {
                yield* fileSystem
                  .remove(full, { force: true })
                  .pipe(Effect.ignore)
              }
            }
          })
        yield* removeExtra(input.rootPath, "")
        echoSuppressUntil.set(input.folderId, Date.now() + 1_500)
      })

    const syncPlainMirror = (input: {
      readonly actor: OwnerPrincipalRef
      readonly owner: LeadOwner
      readonly folder: SpaceFolder
      readonly row: typeof outerFolderLocalMirrors.$inferSelect
      readonly confirmMassDelete: boolean
    }): Effect.Effect<FolderLocalMirror | null, SpaceFolderError> =>
      Effect.gen(function* () {
        if (Option.isNone(folderStore))
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              syncState: "error",
              stateDetail: "Folder object store unavailable on this computer.",
            },
            input.owner,
          )
        const store = folderStore.value
        const head = yield* repository.head(input.actor, input.folder.folderId)
        const headRootOpt = manifestAddressOf(head)
        if (Option.isNone(headRootOpt)) return null
        const headRoot = headRootOpt.value

        yield* runtime
          .ensureVersionHere({
            spaceId: input.folder.spaceId,
            folderId: input.folder.folderId,
            versionId: head.ref.versionId,
            preferPairId: null,
          })
          .pipe(Effect.ignore)
        const headEntries = yield* store.trees.flatten(headRoot)
        yield* runtime
          .ensureManifestPaths({
            spaceId: input.folder.spaceId,
            folderId: input.folder.folderId,
            manifestAddress: headRoot,
            preferPairId: null,
            paths: headEntries
              .filter((e) => e.kind === "file")
              .map((e) => e.path),
          })
          .pipe(Effect.ignore)

        const dirExists = yield* fileSystem
          .exists(input.row.localPath)
          .pipe(Effect.orElseSucceed(() => false))
        if (!dirExists) {
          if (input.row.lastSyncedVersionId === null) {
            yield* materializePlainTreeToDisk({
              folderId: input.folder.folderId,
              rootPath: input.row.localPath,
              targetManifest: headRoot,
              store,
            })
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                lastSyncedVersionId: head.ref.versionId,
                lastSyncedTreeDigest: headRoot,
                lastSyncedAt: now,
                syncState: "in_sync",
                stateDetail: null,
                conflictPathsJson: "[]",
                missingSince: null,
              },
              input.owner,
            )
          }
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              syncState: "missing_path",
              missingSince: input.row.missingSince ?? now,
              stateDetail:
                "Synced folder path is missing or drive is unmounted. Deletions were NOT propagated.",
            },
            input.owner,
          )
        }

        const scanned = yield* scanPlainDirectory(input.row.localPath, store)
        const localRoot =
          scanned.entries.length === 0
            ? yield* store.trees.empty
            : yield* store.trees.fromEntries(scanned.entries)

        // First sync into empty directory -> hydrate from Lead
        if (
          input.row.lastSyncedVersionId === null &&
          scanned.entries.length === 0
        ) {
          yield* materializePlainTreeToDisk({
            folderId: input.folder.folderId,
            rootPath: input.row.localPath,
            targetManifest: headRoot,
            store,
          })
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: head.ref.versionId,
              lastSyncedTreeDigest: headRoot,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        const baseVersion =
          input.row.lastSyncedVersionId === null
            ? null
            : yield* repository
                .getVersion(
                  input.actor,
                  Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
                    input.row.lastSyncedVersionId,
                  ),
                )
                .pipe(Effect.option)
        const baseRoot =
          baseVersion !== null && Option.isSome(baseVersion)
            ? Option.getOrElse(
                manifestAddressOf(baseVersion.value),
                () => headRoot,
              )
            : yield* store.trees.empty

        // Mass deletion safety guard
        if (
          input.row.lastSyncedVersionId !== null &&
          !input.confirmMassDelete
        ) {
          const prevFiles = (yield* store.trees.flatten(baseRoot)).filter(
            (e) => e.kind === "file",
          )
          if (
            prevFiles.length >= MASS_DELETE_MIN_FILES &&
            prevFiles.length - scanned.fileCount >
              prevFiles.length * MASS_DELETE_RATIO
          ) {
            const removedCount = prevFiles.length - scanned.fileCount
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncPolicy: "paused",
                syncState: "paused",
                stateDetail: `Paused: ${removedCount} files were removed locally. Click Sync now to confirm deletions or restore the files.`,
              },
              input.owner,
            )
          }
        }

        const localChanged = localRoot !== baseRoot
        const leadChanged = input.row.lastSyncedVersionId !== head.ref.versionId

        if (!localChanged && !leadChanged) {
          return yield* updateMirrorRow(
            input.folder.folderId,
            { syncState: "in_sync", stateDetail: null, missingSince: null },
            input.owner,
          )
        }

        // Only Lead moved -> pull cleanly to disk
        if (!localChanged && leadChanged) {
          yield* materializePlainTreeToDisk({
            folderId: input.folder.folderId,
            rootPath: input.row.localPath,
            targetManifest: headRoot,
            store,
          })
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: head.ref.versionId,
              lastSyncedTreeDigest: headRoot,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        const now = new Date(yield* Clock.currentTimeMillis).toISOString()

        // Only Local moved -> push cleanly to Lead
        if (localChanged && !leadChanged) {
          const committed = yield* commitManagedTree({
            objects: store.objects,
            repository,
            folder: input.folder,
            head,
            root: localRoot,
            operationId: `mirror-push:${input.folder.folderId}:${crypto.randomUUID()}`,
            taskId: null,
            author: folderStreamAuthor(input.actor),
            at: now,
            changedRules: undefined,
          }).pipe(Effect.provide(BunCrypto.layer))
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: committed.ref.versionId,
              lastSyncedTreeDigest: localRoot,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        // Both Local and Lead changed -> Smart merge (combineManagedFiles), conflict copy on overlap/binary
        const merged = yield* store.trees.merge({
          original: baseRoot,
          proposal: localRoot,
          canonical: headRoot,
          isProtected:
            input.folder.role === "space_folder"
              ? isProtectedHere
              : () => false,
          guarded:
            input.folder.role === "space_folder"
              ? holdsProtectedPaths
              : () => false,
          resolutions: new Map(),
          combine: combineManagedFiles(store.content),
        })

        let finalRoot = merged.root
        const createdConflictCopies: Array<string> = []
        if (merged.conflicts.length > 0) {
          const edits: Array<{
            readonly path: string
            readonly entry: ManagedFileTreeEntry | undefined
          }> = []
          for (const conflictPath of merged.conflicts.slice(
            0,
            MAX_CONFLICT_PATHS,
          )) {
            const canonicalEntry = yield* store.trees.lookup(
              headRoot,
              conflictPath,
            )
            if (canonicalEntry !== undefined) {
              edits.push({
                path: conflictPath,
                entry: { ...canonicalEntry, path: conflictPath },
              })
            }
            const localEntry = yield* store.trees.lookup(
              localRoot,
              conflictPath,
            )
            if (localEntry !== undefined && localEntry.kind === "file") {
              const copyPath = conflictCopyPath(
                conflictPath,
                localComputerName,
                now,
              )
              edits.push({
                path: copyPath,
                entry: { ...localEntry, path: copyPath },
              })
              createdConflictCopies.push(copyPath)
            }
          }
          if (edits.length > 0) {
            finalRoot = yield* store.trees.edit(finalRoot, edits)
          }
        }

        const committed = yield* commitManagedTree({
          objects: store.objects,
          repository,
          folder: input.folder,
          head,
          root: finalRoot,
          operationId: `mirror-reconcile:${input.folder.folderId}:${crypto.randomUUID()}`,
          taskId: null,
          author: folderStreamAuthor(input.actor),
          at: now,
          changedRules: undefined,
        }).pipe(Effect.provide(BunCrypto.layer))

        yield* materializePlainTreeToDisk({
          folderId: input.folder.folderId,
          rootPath: input.row.localPath,
          targetManifest: finalRoot,
          store,
        })

        return yield* updateMirrorRow(
          input.folder.folderId,
          {
            lastSyncedVersionId: committed.ref.versionId,
            lastSyncedTreeDigest: finalRoot,
            lastSyncedAt: now,
            syncState: "in_sync",
            stateDetail:
              createdConflictCopies.length > 0
                ? `Saved ${createdConflictCopies.length} conflict copy(s) alongside the synced file(s).`
                : null,
            conflictPathsJson: JSON.stringify(createdConflictCopies),
            missingSince: null,
          },
          input.owner,
        )
      })

    const syncVcsMirror = (input: {
      readonly actor: OwnerPrincipalRef
      readonly owner: LeadOwner
      readonly folder: SpaceFolder
      readonly row: typeof outerFolderLocalMirrors.$inferSelect
    }): Effect.Effect<FolderLocalMirror | null, SpaceFolderError> =>
      Effect.gen(function* () {
        const isJj = input.folder.kindId === "outer.vcs.jj"
        const trackedBranch = trackedBranchOf(input.folder)
        const head = yield* repository.head(input.actor, input.folder.folderId)
        const leadCommit = commitIdOfVersion(head)
        if (leadCommit === null) return null

        const dirExists = yield* fileSystem
          .exists(input.row.localPath)
          .pipe(Effect.orElseSucceed(() => false))

        // Local pre-seed if existing repo is on disk before pulling from Lead
        const custodyGit = yield* custodyGitDirFor(input.folder)
        if (dirExists) {
          const existingGit = yield* localGitDirOf(input.row.localPath, isJj)
          if (
            (yield* fileSystem
              .exists(existingGit)
              .pipe(Effect.orElseSucceed(() => false))) &&
            (yield* fileSystem
              .exists(custodyGit)
              .pipe(Effect.orElseSucceed(() => false)))
          ) {
            const hasLead =
              (yield* runCmdExit("git", [
                "--git-dir",
                custodyGit,
                "cat-file",
                "-e",
                `${leadCommit}^{commit}`,
              ]).pipe(Effect.orElseSucceed(() => 1))) === 0
            if (!hasLead) {
              yield* runCmd("git", [
                "--git-dir",
                custodyGit,
                "fetch",
                "--no-tags",
                existingGit,
                "+refs/heads/*:refs/outer/preseed/*",
              ]).pipe(Effect.ignore)
            }
          }
        }

        // Hydrate Lead head into custody
        yield* runtime.ensureVersionCustody({
          spaceId: input.folder.spaceId,
          folderId: input.folder.folderId,
          versionId: head.ref.versionId,
          preferPairId: null,
        })

        // Git refuses fetching raw SHAs from local repos unless the commit is pointed to by an advertised ref.
        const fetchCommitFromCustody = (
          dst:
            | { readonly kind: "gitDir"; readonly gitDir: string }
            | { readonly kind: "workDir"; readonly dir: string },
          commitSha: string,
          dstRef: string,
        ) =>
          Effect.gen(function* () {
            const transferRef = `refs/outer/transfer/${crypto.randomUUID()}`
            yield* runCmd("git", [
              "--git-dir",
              custodyGit,
              "update-ref",
              transferRef,
              commitSha,
            ])
            yield* Effect.ensuring(
              runCmd(
                "git",
                dst.kind === "gitDir"
                  ? [
                      "--git-dir",
                      dst.gitDir,
                      "fetch",
                      "--no-tags",
                      custodyGit,
                      `+${transferRef}:${dstRef}`,
                    ]
                  : [
                      "-C",
                      dst.dir,
                      "fetch",
                      "--no-tags",
                      custodyGit,
                      `+${transferRef}:${dstRef}`,
                    ],
              ),
              runCmd("git", [
                "--git-dir",
                custodyGit,
                "update-ref",
                "-d",
                transferRef,
              ]).pipe(Effect.ignore),
            )
          })

        // Handle missing directory
        if (!dirExists) {
          if (input.row.lastSyncedVersionId !== null) {
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "missing_path",
                missingSince: input.row.missingSince ?? now,
                stateDetail:
                  "Synced repository folder is missing or unmounted.",
              },
              input.owner,
            )
          }
          // Fresh clone from custody into localPath
          yield* fileSystem.makeDirectory(input.row.localPath, {
            recursive: true,
          })
          yield* runCmd(
            "git",
            ["init", "-b", trackedBranch],
            input.row.localPath,
          )
          const newGitDir = path.join(input.row.localPath, ".git")
          yield* fetchCommitFromCustody(
            { kind: "gitDir", gitDir: newGitDir },
            leadCommit,
            "refs/outer/head",
          )
          yield* runCmd("git", [
            "--git-dir",
            newGitDir,
            "update-ref",
            `refs/heads/${trackedBranch}`,
            leadCommit,
          ])
          yield* runCmd(
            "git",
            ["checkout", "--force", trackedBranch],
            input.row.localPath,
          )
          yield* applyRemotesToLocalGit(newGitDir, input.folder.remotes)
          if (isJj) {
            yield* runCmd(
              "jj",
              ["git", "init", "--colocate"],
              input.row.localPath,
            ).pipe(Effect.ignore)
            yield* runCmd(
              "jj",
              ["bookmark", "track", "--", trackedBranch],
              input.row.localPath,
            ).pipe(Effect.ignore)
          }
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: head.ref.versionId,
              lastSyncedTreeDigest: leadCommit,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        // Existing directory: check if empty (initialize from custody)
        const dirEntries = (yield* fileSystem
          .readDirectory(input.row.localPath)
          .pipe(Effect.orElseSucceed(() => []))).filter(
          (name) => name !== ".DS_Store",
        )
        if (dirEntries.length === 0) {
          yield* runCmd(
            "git",
            ["init", "-b", trackedBranch],
            input.row.localPath,
          )
          const newGitDir = path.join(input.row.localPath, ".git")
          yield* fetchCommitFromCustody(
            { kind: "gitDir", gitDir: newGitDir },
            leadCommit,
            "refs/outer/head",
          )
          yield* runCmd("git", [
            "--git-dir",
            newGitDir,
            "update-ref",
            `refs/heads/${trackedBranch}`,
            leadCommit,
          ])
          yield* runCmd(
            "git",
            ["checkout", "--force", trackedBranch],
            input.row.localPath,
          )
          yield* applyRemotesToLocalGit(newGitDir, input.folder.remotes)
          if (isJj) {
            yield* runCmd(
              "jj",
              ["git", "init", "--colocate"],
              input.row.localPath,
            ).pipe(Effect.ignore)
          }
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: head.ref.versionId,
              lastSyncedTreeDigest: leadCommit,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        const localGit = yield* localGitDirOf(input.row.localPath, isJj)

        // Never mutate refs or push half-finished commits while a Git operation is in progress.
        const gitOpSentinels = [
          "rebase-merge",
          "rebase-apply",
          "MERGE_HEAD",
          "CHERRY_PICK_HEAD",
          "REVERT_HEAD",
          "BISECT_LOG",
          "index.lock",
        ]
        for (const sentinel of gitOpSentinels) {
          const inProgress = yield* fileSystem
            .exists(path.join(localGit, sentinel))
            .pipe(Effect.orElseSucceed(() => false))
          if (inProgress) {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "dirty_conflict",
                stateDetail:
                  "Paused while a Git operation (rebase, merge, or cherry-pick) is in progress in this folder.",
              },
              input.owner,
            )
          }
        }

        // Sync any newly added hosted remotes up to Folder metadata
        const currentRemotes = yield* readRemotesAt(input.row.localPath)
        if (
          currentRemotes.length > 0 &&
          JSON.stringify(currentRemotes) !==
            JSON.stringify(input.folder.remotes ?? [])
        ) {
          yield* repository
            .setRemotes(input.actor, {
              folderId: input.folder.folderId,
              remotes: currentRemotes,
            })
            .pipe(Effect.ignore)
        }

        // Read local commit on tracked branch / bookmark
        let localCommit: string
        if (isJj) {
          const escapedBookmark = trackedBranch
            .replaceAll("\\", "\\\\")
            .replaceAll('"', '\\"')
          const readJjTargets = () =>
            runCmd(
              "jj",
              [
                "--ignore-working-copy",
                "log",
                "-r",
                `bookmarks(exact:"${escapedBookmark}")`,
                "--no-graph",
                "-T",
                'commit_id ++ "\\n"',
              ],
              input.row.localPath,
            ).pipe(
              Effect.orElseSucceed(() => ""),
              Effect.map((out) =>
                out
                  .split(/\r?\n/u)
                  .map((line) => line.trim())
                  .filter((line) => /^[0-9a-f]{40}$/u.test(line)),
              ),
            )
          let jjTargets = yield* readJjTargets()
          // In a colocated jj+git repo, git commands (commit/pull/rebase/reset) move
          // refs/heads/<branch> without updating jj's bookmark until jj git import runs.
          // Reading jj with --ignore-working-copy skips automatic colocated import, so
          // import when git's ref differs from jj's bookmark.
          const gitBranchCommit = yield* runCmd("git", [
            "--git-dir",
            localGit,
            "rev-parse",
            "--verify",
            `refs/heads/${trackedBranch}`,
          ]).pipe(Effect.option)
          if (
            Option.isSome(gitBranchCommit) &&
            /^[0-9a-f]{40}$/u.test(gitBranchCommit.value) &&
            (jjTargets.length !== 1 || jjTargets[0] !== gitBranchCommit.value)
          ) {
            echoSuppressUntil.set(input.folder.folderId, Date.now() + 2_000)
            yield* runCmd("jj", ["git", "import"], input.row.localPath).pipe(
              Effect.ignore,
            )
            jjTargets = yield* readJjTargets()
          }
          if (jjTargets.length > 1) {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "diverged_conflict",
                stateDetail: `Tracked bookmark "${trackedBranch}" is conflicted in Jujutsu. Resolve the bookmark conflict to resume syncing.`,
              },
              input.owner,
            )
          }
          const resolvedJj = jjTargets[0]
          if (resolvedJj === undefined) {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "error",
                stateDetail: `Tracked branch/bookmark "${trackedBranch}" was not found in ${input.row.localPath}.`,
              },
              input.owner,
            )
          }
          const jjConflicted = yield* runCmd(
            "jj",
            [
              "--ignore-working-copy",
              "log",
              "-r",
              resolvedJj,
              "--no-graph",
              "-T",
              'if(conflict, "true", "false")',
            ],
            input.row.localPath,
          ).pipe(Effect.orElseSucceed(() => "false"))
          if (jjConflicted === "true") {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "dirty_conflict",
                stateDetail: `Tracked bookmark "${trackedBranch}" points to a commit with unresolved Jujutsu conflicts. Resolve them to resume syncing.`,
              },
              input.owner,
            )
          }
          localCommit = resolvedJj
        } else {
          const gitCommitOpt = yield* runCmd("git", [
            "--git-dir",
            localGit,
            "rev-parse",
            "--verify",
            `refs/heads/${trackedBranch}`,
          ]).pipe(Effect.option)
          if (
            Option.isNone(gitCommitOpt) ||
            !/^[0-9a-f]{40}$/u.test(gitCommitOpt.value)
          ) {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "error",
                stateDetail: `Tracked branch/bookmark "${trackedBranch}" was not found in ${input.row.localPath}.`,
              },
              input.owner,
            )
          }
          localCommit = gitCommitOpt.value
        }
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()

        // Already identical
        if (localCommit === leadCommit) {
          if (
            input.row.syncState === "in_sync" &&
            input.row.lastSyncedVersionId === head.ref.versionId &&
            input.row.lastSyncedTreeDigest === leadCommit &&
            input.row.stateDetail === null &&
            input.row.conflictPathsJson === "[]" &&
            input.row.missingSince === null
          )
            return rowToMirror(input.row)
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: head.ref.versionId,
              lastSyncedTreeDigest: leadCommit,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        // Resolve the last synced commit SHA so we can tell whether Lead, local, or both moved.
        let baseCommit: string | null =
          input.row.lastSyncedTreeDigest !== null &&
          /^[0-9a-f]{40}$/u.test(input.row.lastSyncedTreeDigest)
            ? input.row.lastSyncedTreeDigest
            : null
        if (baseCommit === null && input.row.lastSyncedVersionId !== null) {
          const lastVersionIdOpt = Schema.decodeUnknownOption(
            SpaceFolderVersionIdSchema,
          )(input.row.lastSyncedVersionId)
          if (Option.isSome(lastVersionIdOpt)) {
            const lastVersion = yield* repository
              .getVersion(input.actor, lastVersionIdOpt.value)
              .pipe(Effect.option)
            if (Option.isSome(lastVersion)) {
              const resolved = commitIdOfVersion(lastVersion.value)
              if (resolved !== null && /^[0-9a-f]{40}$/u.test(resolved)) {
                baseCommit = resolved
              }
            }
          }
        }
        const localUnchanged = baseCommit !== null && localCommit === baseCommit
        const leadUnchanged = baseCommit !== null && leadCommit === baseCommit

        // Fetch local commit into custody via advertised ref so ancestry checks and Smart Rebase always have it
        if (isJj) {
          echoSuppressUntil.set(input.folder.folderId, Date.now() + 2_000)
          yield* runCmd(
            "jj",
            ["--ignore-working-copy", "git", "export"],
            input.row.localPath,
          ).pipe(Effect.ignore)
        }
        const fetchedLocal = yield* runCmd("git", [
          "--git-dir",
          custodyGit,
          "fetch",
          "--no-tags",
          localGit,
          `+refs/heads/${trackedBranch}:refs/outer/mirror-local/${localComputerId}`,
        ]).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
        let custodyHasLocal =
          fetchedLocal &&
          (yield* runCmdExit("git", [
            "--git-dir",
            custodyGit,
            "cat-file",
            "-e",
            `${localCommit}^{commit}`,
          ]).pipe(Effect.orElseSucceed(() => 1))) === 0
        if (!custodyHasLocal) {
          yield* runCmd("git", [
            "--git-dir",
            custodyGit,
            "fetch",
            "--no-tags",
            localGit,
            `+HEAD:refs/outer/mirror-local/${localComputerId}`,
          ]).pipe(Effect.ignore)
          custodyHasLocal =
            (yield* runCmdExit("git", [
              "--git-dir",
              custodyGit,
              "cat-file",
              "-e",
              `${localCommit}^{commit}`,
            ]).pipe(Effect.orElseSucceed(() => 1))) === 0
        }
        if (!custodyHasLocal) {
          return yield* Effect.fail(
            mirrorError(
              "provider_unavailable",
              `Could not fetch local commit ${localCommit.slice(0, 8)} from ${input.row.localPath} into custody.`,
              input.folder.folderId,
            ),
          )
        }

        const leadIsAncestorOfLocal =
          (yield* runCmdExit("git", [
            "--git-dir",
            custodyGit,
            "merge-base",
            "--is-ancestor",
            leadCommit,
            localCommit,
          ]).pipe(Effect.orElseSucceed(() => 1))) === 0

        const localIsAncestorOfLead =
          (yield* runCmdExit("git", [
            "--git-dir",
            custodyGit,
            "merge-base",
            "--is-ancestor",
            localCommit,
            leadCommit,
          ]).pipe(Effect.orElseSucceed(() => 1))) === 0

        const commitVcsHeadToLead = (
          nextCommit: string,
          opPrefix: string,
        ): Effect.Effect<SpaceFolderVersion, SpaceFolderError> =>
          Effect.gen(function* () {
            const nextVersionId = Schema.decodeUnknownSync(
              SpaceFolderVersionIdSchema,
            )(`folder_version:${crypto.randomUUID()}`)
            const receiptId = Schema.decodeUnknownSync(
              SpaceFolderReceiptIdSchema,
            )(`receipt:${crypto.randomUUID()}`)
            const nextRef = providerRefForCommit(input.folder, head, nextCommit)
            const nextDigest = `sha256:${createHash("sha256")
              .update(canonicalJson(nextRef))
              .digest("hex")}`
            const candidate = decodeSpaceFolderVersion({
              ...head,
              ref: {
                ...head.ref,
                versionId: nextVersionId,
                ordinal: head.ref.ordinal + 1,
                providerRef: nextRef,
                providerRefDigest: nextDigest,
                providerAttestation: {
                  ...head.ref.providerAttestation,
                  digest: nextDigest,
                  details: {
                    ...head.ref.providerAttestation.details,
                    commitId: nextCommit,
                  },
                },
              },
              state: "available",
              parentVersionRef: head.ref,
              producerTaskRef: null,
              settlementReceiptId: receiptId,
              restoredFromVersionRef: null,
              createdAt: now,
            })
            const leadBundle = yield* runtime.exportLeadBundle({
              folder: input.folder,
              version: candidate,
              parentVersionId: head.ref.versionId,
            })
            yield* repository.commitSpaceFolderVersion({
              folder: input.folder,
              version: candidate,
              expectedVersionId: head.ref.versionId,
              operationId: `${opPrefix}:${crypto.randomUUID()}`,
              taskId: null,
              author: folderStreamAuthor(input.actor),
              rules: null,
              leadBundle,
            })
            return candidate
          })

        const applyCommitToLocalRepo = (
          targetCommit: string,
          targetVersionId: string,
        ): Effect.Effect<FolderLocalMirror | null, SpaceFolderError> =>
          Effect.gen(function* () {
            echoSuppressUntil.set(input.folder.folderId, Date.now() + 2_000)
            // Always fetch incoming commits into local git & update refs/outer/head
            yield* fetchCommitFromCustody(
              { kind: "gitDir", gitDir: localGit },
              targetCommit,
              "refs/outer/head",
            ).pipe(
              Effect.mapError((cause) =>
                mirrorError(
                  "provider_unavailable",
                  `Could not fetch incoming commit ${targetCommit.slice(0, 8)} into local folder: ${cause instanceof Error ? cause.message : String(cause)}`,
                  input.folder.folderId,
                  cause,
                ),
              ),
            )

            const incomingFiles = (yield* runCmd("git", [
              "--git-dir",
              localGit,
              "diff",
              "--name-only",
              localCommit,
              targetCommit,
            ]).pipe(Effect.orElseSucceed(() => "")))
              .split(/\r?\n/u)
              .map((line) => line.trim())
              .filter(Boolean)
            const incomingSet = new Set(incomingFiles)

            if (isJj) {
              // Snapshot the working copy and import any git HEAD movement BEFORE
              // mutating refs/heads/<branch>, so dirtyFiles reflects real uncommitted
              // edits and @ sits on localCommit rather than absorbing a spurious inverse
              // diff when git HEAD was attached to the tracked branch.
              yield* runCmd("jj", ["git", "import"], input.row.localPath).pipe(
                Effect.ignore,
              )
              const parentBeforeImport = yield* runCmd(
                "jj",
                [
                  "--ignore-working-copy",
                  "log",
                  "-r",
                  "@-",
                  "--no-graph",
                  "-T",
                  "commit_id",
                ],
                input.row.localPath,
              ).pipe(Effect.orElseSucceed(() => ""))
              const wasOnLocalCommit = parentBeforeImport === localCommit
              const dirtyFiles = (yield* runCmd(
                "jj",
                ["--ignore-working-copy", "diff", "--name-only", "-r", "@"],
                input.row.localPath,
              ).pipe(Effect.orElseSucceed(() => "")))
                .split(/\r?\n/u)
                .map((line) => line.trim())
                .filter(Boolean)
              const overlapping = dirtyFiles.filter((file) =>
                incomingSet.has(file),
              )
              // If git HEAD is attached to refs/heads/<branch>, detach it at localCommit
              // before updating the branch ref so git HEAD does not jump ahead of the
              // working tree (which would otherwise corrupt @ on dirty_conflict).
              const attachedHead = yield* runCmd("git", [
                "--git-dir",
                localGit,
                "symbolic-ref",
                "--quiet",
                "HEAD",
              ]).pipe(Effect.orElseSucceed(() => ""))
              if (attachedHead === `refs/heads/${trackedBranch}`) {
                yield* runCmd("git", [
                  "--git-dir",
                  localGit,
                  "update-ref",
                  "--no-deref",
                  "HEAD",
                  localCommit,
                ]).pipe(Effect.ignore)
              }
              yield* runCmd("git", [
                "--git-dir",
                localGit,
                "update-ref",
                `refs/heads/${trackedBranch}`,
                targetCommit,
              ]).pipe(Effect.ignore)
              yield* runCmd(
                "jj",
                ["--ignore-working-copy", "git", "import"],
                input.row.localPath,
              ).pipe(Effect.ignore)
              yield* runCmd(
                "jj",
                [
                  "--ignore-working-copy",
                  "bookmark",
                  "set",
                  "-r",
                  targetCommit,
                  "--allow-backwards",
                  "--",
                  trackedBranch,
                ],
                input.row.localPath,
              ).pipe(Effect.ignore)

              if (overlapping.length > 0) {
                return yield* updateMirrorRow(
                  input.folder.folderId,
                  {
                    syncState: "dirty_conflict",
                    conflictPathsJson: JSON.stringify(
                      overlapping.slice(0, MAX_CONFLICT_PATHS),
                    ),
                    stateDetail: `Updated "${trackedBranch}" bookmark, but paused rebasing working copy @ because uncommitted edits overlap: ${overlapping.slice(0, 5).join(", ")}.`,
                  },
                  input.owner,
                )
              }
              if (wasOnLocalCommit) {
                yield* runCmd(
                  "jj",
                  ["rebase", "-s", "@", "-d", targetCommit],
                  input.row.localPath,
                ).pipe(Effect.ignore)
              }
              echoSuppressUntil.set(input.folder.folderId, Date.now() + 2_000)
              return yield* updateMirrorRow(
                input.folder.folderId,
                {
                  lastSyncedVersionId: targetVersionId,
                  lastSyncedTreeDigest: targetCommit,
                  lastSyncedAt: now,
                  syncState: "in_sync",
                  stateDetail: null,
                  conflictPathsJson: "[]",
                  missingSince: null,
                },
                input.owner,
              )
            }

            // Git repo: check current checked-out branch
            const currentBranch = yield* runCmd(
              "git",
              ["symbolic-ref", "--short", "HEAD"],
              input.row.localPath,
            ).pipe(Effect.orElseSucceed(() => ""))
            if (currentBranch !== trackedBranch) {
              // Checked out on another branch or detached HEAD: update tracked branch ref quietly!
              yield* runCmd("git", [
                "--git-dir",
                localGit,
                "update-ref",
                `refs/heads/${trackedBranch}`,
                targetCommit,
              ]).pipe(Effect.ignore)
              echoSuppressUntil.set(input.folder.folderId, Date.now() + 2_000)
              return yield* updateMirrorRow(
                input.folder.folderId,
                {
                  lastSyncedVersionId: targetVersionId,
                  lastSyncedTreeDigest: targetCommit,
                  lastSyncedAt: now,
                  syncState: "in_sync",
                  stateDetail: `Updated ${trackedBranch} in background (currently on ${currentBranch || "detached HEAD"}).`,
                  conflictPathsJson: "[]",
                  missingSince: null,
                },
                input.owner,
              )
            }

            // On tracked branch: check overlapping uncommitted edits
            const dirtyRaw = yield* runCmdRaw(
              "git",
              ["status", "--porcelain", "-z"],
              input.row.localPath,
            ).pipe(Effect.orElseSucceed(() => ""))
            const dirtyParts = dirtyRaw.split("\0")
            const dirtyLines: Array<string> = []
            for (let i = 0; i < dirtyParts.length; i += 1) {
              const entry = dirtyParts[i]
              if (entry === undefined || entry.length < 4) continue
              const status = entry.slice(0, 2)
              const filePath = entry.slice(3)
              if (filePath.length > 0) dirtyLines.push(filePath)
              if (status.includes("R") || status.includes("C")) {
                const origPath = dirtyParts[i + 1]
                if (origPath !== undefined && origPath.length > 0)
                  dirtyLines.push(origPath)
                i += 1
              }
            }
            const overlapping = dirtyLines.filter((file) =>
              incomingSet.has(file),
            )
            if (overlapping.length > 0) {
              return yield* updateMirrorRow(
                input.folder.folderId,
                {
                  syncState: "dirty_conflict",
                  conflictPathsJson: JSON.stringify(
                    overlapping.slice(0, MAX_CONFLICT_PATHS),
                  ),
                  stateDetail: `Uncommitted edits overlap incoming changes on ${overlapping.slice(0, 5).join(", ")}. Commit, stash, or revert them to finish syncing.`,
                },
                input.owner,
              )
            }

            // Clean or disjoint dirty files -> read-tree -m -u preserves disjoint uncommitted edits!
            const readTreeExit = yield* runCmdExit(
              "git",
              ["read-tree", "-m", "-u", localCommit, targetCommit],
              input.row.localPath,
            ).pipe(Effect.orElseSucceed(() => 1))
            if (readTreeExit !== 0) {
              return yield* updateMirrorRow(
                input.folder.folderId,
                {
                  syncState: "dirty_conflict",
                  conflictPathsJson: JSON.stringify(
                    dirtyLines.slice(0, MAX_CONFLICT_PATHS),
                  ),
                  stateDetail:
                    "Could not safely update working tree around local uncommitted edits.",
                },
                input.owner,
              )
            }
            yield* runCmd("git", [
              "--git-dir",
              localGit,
              "update-ref",
              `refs/heads/${trackedBranch}`,
              targetCommit,
            ]).pipe(Effect.ignore)
            echoSuppressUntil.set(input.folder.folderId, Date.now() + 2_000)
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                lastSyncedVersionId: targetVersionId,
                lastSyncedTreeDigest: targetCommit,
                lastSyncedAt: now,
                syncState: "in_sync",
                stateDetail: null,
                conflictPathsJson: "[]",
                missingSince: null,
              },
              input.owner,
            )
          })

        // Case 2: Only local changed (fast-forward OR intentional rebase/amend/reset while Lead stayed at baseCommit)
        // -> push local commit to Lead without rewriting or moving local trackedBranch!
        if (leadIsAncestorOfLocal || (leadUnchanged && !localUnchanged)) {
          const committed = yield* commitVcsHeadToLead(
            localCommit,
            "mirror-push",
          )
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              lastSyncedVersionId: committed.ref.versionId,
              lastSyncedTreeDigest: localCommit,
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
            },
            input.owner,
          )
        }

        // Case 3: Only Lead changed (fast-forward OR rebased/rewritten by another computer while local stayed at baseCommit)
        // -> pull Lead cleanly to disk!
        if ((localUnchanged && !leadUnchanged) || localIsAncestorOfLead) {
          return yield* applyCommitToLocalRepo(leadCommit, head.ref.versionId)
        }

        // Case 4: True divergence! Both local and Lead moved independently (or first sync with diverged histories).
        // Always update refs/outer/head in local repo so Lead commits are reachable locally.
        yield* fetchCommitFromCustody(
          { kind: "gitDir", gitDir: localGit },
          leadCommit,
          "refs/outer/head",
        ).pipe(Effect.ignore)

        const policy = decodeVcsDivergencePolicy(input.row.vcsDivergencePolicy)
        if (policy === "ask") {
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              syncState: "diverged_conflict",
              stateDetail: `Local "${trackedBranch}" and Lead commits diverged. Lead head fetched to refs/outer/head.`,
            },
            input.owner,
          )
        }

        // Collect all non-Outer remote tracking refs for trackedBranch so we NEVER rewrite
        // any commit that is already reachable from a remote (even when local is ahead of origin!).
        const uniqueRemoteCommits = [
          ...new Set(
            (yield* runCmd("git", [
              "--git-dir",
              localGit,
              "for-each-ref",
              "--format=%(refname) %(objectname)",
              `refs/remotes/*/${trackedBranch}`,
            ]).pipe(Effect.orElseSucceed(() => "")))
              .split(/\r?\n/u)
              .map((line) => line.trim())
              .filter(Boolean)
              .flatMap((line) => {
                const space = line.indexOf(" ")
                if (space <= 0) return []
                const refName = line.slice(0, space)
                const sha = line.slice(space + 1).trim()
                const remoteName = refName.split("/")[2] ?? ""
                if (
                  remoteName.length === 0 ||
                  remoteName === "outer" ||
                  remoteName.startsWith("outer-") ||
                  !/^[0-9a-f]{40}$/u.test(sha)
                )
                  return []
                return [sha]
              }),
          ),
        ]

        // Returns true if candidateCommit contains any commit reachable from a remote tracking ref
        // that is NOT already reachable from otherCommit (so rebasing candidate onto other would rewrite public history).
        const hasRemoteCommitsNotIn = (
          candidateCommit: string,
          otherCommit: string,
        ) =>
          Effect.gen(function* () {
            for (const remoteSha of uniqueRemoteCommits) {
              const mergeBases = (yield* runCmd("git", [
                "--git-dir",
                localGit,
                "merge-base",
                "--all",
                candidateCommit,
                remoteSha,
              ]).pipe(Effect.orElseSucceed(() => "")))
                .split(/\r?\n/u)
                .map((line) => line.trim())
                .filter((line) => /^[0-9a-f]{40}$/u.test(line))
              for (const mb of mergeBases) {
                const inOther =
                  (yield* runCmdExit("git", [
                    "--git-dir",
                    localGit,
                    "merge-base",
                    "--is-ancestor",
                    mb,
                    otherCommit,
                  ]).pipe(Effect.orElseSucceed(() => 1))) === 0
                if (!inOther) return true
              }
            }
            return false
          })

        const localHasPushedCommits = yield* hasRemoteCommitsNotIn(
          localCommit,
          leadCommit,
        )
        const leadHasPushedCommits = yield* hasRemoteCommitsNotIn(
          leadCommit,
          localCommit,
        )

        // Smart Rebase:
        // - If local has no unshared pushed remote commits -> rebase local onto lead (standard).
        // - If local carries pushed remote commits not yet in lead, while lead has none -> rebase lead onto local
        //   (preserves public remote history with exact SHAs, cleanly replays unapplied Lead commits on top,
        //   and avoids empty merge commits when local already contains Lead's changes!).
        // - If both sides carry distinct pushed remote commits -> fall back to merge commit.
        const useRebase =
          policy === "smart_rebase" &&
          (!localHasPushedCommits || !leadHasPushedCommits)

        if (useRebase) {
          const rebaseBranch = localHasPushedCommits ? "lead" : "local"
          const rebaseOnto = localHasPushedCommits ? "local" : "lead"
          const scratchDir = yield* fileSystem.makeTempDirectory({
            prefix: "outer-mirror-rebase-",
          })
          const rebasedCommit = yield* Effect.ensuring(
            Effect.gen(function* () {
              yield* runCmd("git", ["init", "-q"], scratchDir)
              yield* fetchCommitFromCustody(
                { kind: "workDir", dir: scratchDir },
                leadCommit,
                "refs/heads/lead",
              )
              yield* fetchCommitFromCustody(
                { kind: "workDir", dir: scratchDir },
                localCommit,
                "refs/heads/local",
              )
              yield* runCmd("git", [
                "-C",
                scratchDir,
                "checkout",
                "-q",
                rebaseBranch,
              ])
              const rebaseCode = yield* runCmdExit("git", [
                "-C",
                scratchDir,
                "-c",
                "user.name=Outer Sync",
                "-c",
                "user.email=sync@outer.local",
                "rebase",
                rebaseOnto,
              ]).pipe(Effect.orElseSucceed(() => 1))
              if (rebaseCode !== 0) {
                const unmerged = (yield* runCmd("git", [
                  "-C",
                  scratchDir,
                  "diff",
                  "--name-only",
                  "--diff-filter=U",
                ]).pipe(Effect.orElseSucceed(() => "")))
                  .split(/\r?\n/u)
                  .filter(Boolean)
                return { kind: "conflict" as const, paths: unmerged }
              }
              const headSha = yield* runCmd("git", [
                "-C",
                scratchDir,
                "rev-parse",
                "HEAD",
              ])
              yield* runCmd("git", [
                "--git-dir",
                custodyGit,
                "fetch",
                "--no-tags",
                scratchDir,
                `+HEAD:refs/outer/mirror-rebased/${localComputerId}`,
              ])
              return { kind: "ok" as const, commit: headSha }
            }),
            fileSystem
              .remove(scratchDir, { recursive: true, force: true })
              .pipe(Effect.ignore),
          )

          if (rebasedCommit.kind === "conflict") {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                syncState: "diverged_conflict",
                conflictPathsJson: JSON.stringify(
                  rebasedCommit.paths.slice(0, MAX_CONFLICT_PATHS),
                ),
                stateDetail:
                  "Offline commits clashed with Lead commits during Smart Rebase. Lead head is at refs/outer/head — resolve with an Outer Task or merge locally.",
              },
              input.owner,
            )
          }

          const committed = yield* commitVcsHeadToLead(
            rebasedCommit.commit,
            "mirror-smart-rebase",
          )
          if (rebasedCommit.commit === localCommit) {
            return yield* updateMirrorRow(
              input.folder.folderId,
              {
                lastSyncedVersionId: committed.ref.versionId,
                lastSyncedTreeDigest: localCommit,
                lastSyncedAt: now,
                syncState: "in_sync",
                stateDetail: null,
                conflictPathsJson: "[]",
                missingSince: null,
              },
              input.owner,
            )
          }
          return yield* applyCommitToLocalRepo(
            rebasedCommit.commit,
            committed.ref.versionId,
          )
        }

        // Merge commit path (explicit merge_commit OR local commits already pushed to origin)
        const mergeTreeOut = yield* runCmd("git", [
          "--git-dir",
          custodyGit,
          "merge-tree",
          "--write-tree",
          leadCommit,
          localCommit,
        ]).pipe(Effect.option)

        if (Option.isNone(mergeTreeOut)) {
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              syncState: "diverged_conflict",
              stateDetail:
                "Offline commits clashed with Lead commits during merge. Lead head is at refs/outer/head — resolve with an Outer Task or merge locally.",
            },
            input.owner,
          )
        }
        const treeSha = mergeTreeOut.value.split(/\r?\n/u)[0]?.trim() ?? ""
        if (!/^[0-9a-f]{40}$/u.test(treeSha)) {
          return yield* updateMirrorRow(
            input.folder.folderId,
            {
              syncState: "diverged_conflict",
              stateDetail:
                "Offline commits clashed with Lead commits during merge. Lead head is at refs/outer/head.",
            },
            input.owner,
          )
        }
        const mergeCommit = yield* runCmd("git", [
          "--git-dir",
          custodyGit,
          "-c",
          `user.name=${localComputerName}`,
          "-c",
          "user.email=sync@outer.local",
          "commit-tree",
          treeSha,
          "-p",
          leadCommit,
          "-p",
          localCommit,
          "-m",
          `Merge synced changes from ${localComputerName}`,
        ])
        const committed = yield* commitVcsHeadToLead(
          mergeCommit,
          "mirror-merge-commit",
        )
        return yield* applyCommitToLocalRepo(
          mergeCommit,
          committed.ref.versionId,
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : mirrorError(
                "provider_unavailable",
                cause instanceof Error ? cause.message : String(cause),
                input.folder.folderId,
                cause,
              ),
        ),
      )

    const syncLocalMirrorNow: FolderMirrorsApi["syncLocalMirrorNow"] = (
      folderId,
      options,
    ) =>
      syncPermits.withPermit(
        folderId,
        Effect.gen(function* () {
          const row = yield* database.db
            .select()
            .from(outerFolderLocalMirrors)
            .where(eq(outerFolderLocalMirrors.folderId, folderId))
            .get()
            .pipe(Effect.orElseSucceed(() => undefined))
          if (row === undefined) return null
          if (row.syncPolicy === "paused" && options?.force !== true)
            return rowToMirror(row)
          const actor = yield* repository
            .ownerForFolder(folderId)
            .pipe(Effect.option)
          if (Option.isNone(actor)) return null
          const folder = yield* repository
            .get(actor.value, folderId)
            .pipe(Effect.option)
          if (Option.isNone(folder) || folder.value.status !== "active")
            return null
          if (folder.value.authority?.kind === "computer") {
            return yield* updateMirrorRow(folderId, {
              syncPolicy: "paused",
              syncState: "paused",
              stateDetail:
                "This folder is in Direct on one computer mode; local mirror sync is paused.",
            })
          }
          const owner = yield* ownerOfFolder(folder.value)
          if (row.syncState !== "in_sync")
            yield* updateMirrorRow(folderId, { syncState: "syncing" })
          const outcome =
            folder.value.kindId === NativeManagedFileTreeKindMetadata.kindId
              ? yield* syncPlainMirror({
                  actor: actor.value,
                  owner,
                  folder: folder.value,
                  row,
                  confirmMassDelete: options?.confirmMassDelete === true,
                })
              : yield* syncVcsMirror({
                  actor: actor.value,
                  owner,
                  folder: folder.value,
                  row,
                })
          return outcome
        }).pipe(
          Effect.catch((cause) =>
            updateMirrorRow(folderId, {
              syncState: "error",
              stateDetail:
                cause instanceof Error ? cause.message : String(cause),
            }).pipe(Effect.orElseSucceed(() => null)),
          ),
        ),
      )

    const stopWatchFor = (folderId: string) => {
      const existing = watchers.get(folderId)
      if (existing !== undefined) {
        for (const watcher of existing) {
          try {
            watcher.close()
          } catch {
            // ignore
          }
        }
        watchers.delete(folderId)
      }
      const timer = debounceTimers.get(folderId)
      if (timer !== undefined) {
        clearTimeout(timer)
        debounceTimers.delete(folderId)
      }
    }

    const scheduleDebouncedSync = (
      folderId: SpaceFolderId,
      delayMs: number,
    ) => {
      const existing = debounceTimers.get(folderId)
      if (existing !== undefined) clearTimeout(existing)
      debounceTimers.set(
        folderId,
        setTimeout(() => {
          debounceTimers.delete(folderId)
          const suppressed = echoSuppressUntil.get(folderId) ?? 0
          if (Date.now() < suppressed) return
          void Effect.runPromise(Queue.offer(syncQueue, folderId))
        }, delayMs),
      )
    }

    const ensureWatchFor = (row: typeof outerFolderLocalMirrors.$inferSelect) =>
      Effect.gen(function* () {
        stopWatchFor(row.folderId)
        if (row.syncPolicy === "paused") return
        const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
          row.folderId,
        )
        const folderRow = yield* database.db
          .select({ kindId: outerSpaceFolders.kindId })
          .from(outerSpaceFolders)
          .where(eq(outerSpaceFolders.folderId, row.folderId))
          .get()
        if (folderRow === undefined) return
        const isPlain =
          folderRow.kindId === NativeManagedFileTreeKindMetadata.kindId
        const handles: Array<Fs.FSWatcher> = []
        const watchPath = (
          target: string,
          recursive: boolean,
          delayMs: number,
        ) => {
          try {
            if (!Fs.existsSync(target)) return
            const w = Fs.watch(
              target,
              { recursive, persistent: false },
              (_event, filename) => {
                if (
                  typeof filename === "string" &&
                  isPlain &&
                  isPlainTransient(path.basename(filename))
                )
                  return
                scheduleDebouncedSync(folderId, delayMs)
              },
            )
            w.on("error", () => {
              // Self-healed by periodic reconcile
            })
            handles.push(w)
          } catch {
            // Unsupported recursive watch or missing path: periodic reconcile covers it
          }
        }
        if (isPlain) {
          watchPath(row.localPath, true, PLAIN_DEBOUNCE_MS)
        } else {
          const gitDir = path.join(row.localPath, ".git")
          watchPath(path.join(gitDir, "refs", "heads"), true, VCS_DEBOUNCE_MS)
          watchPath(path.join(gitDir, "HEAD"), false, VCS_DEBOUNCE_MS)
          watchPath(path.join(gitDir, "packed-refs"), false, VCS_DEBOUNCE_MS)
          const jjHeads = path.join(
            row.localPath,
            ".jj",
            "repo",
            "op_heads",
            "heads",
          )
          watchPath(jjHeads, false, VCS_DEBOUNCE_MS)
        }
        if (handles.length > 0) watchers.set(row.folderId, handles)
      }).pipe(Effect.ignore)

    const refreshAllWatchers = Effect.gen(function* () {
      const rows = yield* database.db
        .select()
        .from(outerFolderLocalMirrors)
        .all()
        .pipe(Effect.orElseSucceed(() => []))
      const activeIds = new Set(rows.map((r) => r.folderId))
      for (const existingId of Array.from(watchers.keys()))
        if (!activeIds.has(existingId)) stopWatchFor(existingId)
      for (const row of rows) {
        if (!watchers.has(row.folderId) && row.syncPolicy === "auto")
          yield* ensureWatchFor(row)
      }
    }).pipe(Effect.ignore)

    const callRemoteMirror = (input: {
      readonly personId: string
      readonly computerId: ComputerId
      readonly request: FolderMirrorPeerRequest
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(calls))
          return yield* Effect.fail(
            mirrorError(
              "provider_unavailable",
              "Paired computer calls are unavailable on this Gateway.",
            ),
          )
        const pair = yield* pairings
          .getPairedComputerByPeer({
            personId: input.personId,
            peerComputerId: input.computerId,
          })
          .pipe(Effect.orElseSucceed(() => null))
        return yield* calls.value
          .ask({
            personId: input.personId,
            computerId: input.computerId,
            computerName: pair?.peer.displayName ?? input.computerId,
            service: "folder-mirrors",
            name: "folder-mirror.request",
            value: input.request,
            within:
              input.request.action === "capture_for_lead" ||
              input.request.action === "bind" ||
              input.request.action === "sync"
                ? Duration.minutes(5)
                : Duration.minutes(2),
            what: "Managing synced folder on paired computer",
            cannot: "manage synced folders remotely",
            changes: input.request.action !== "inspect",
          })
          .pipe(
            Effect.mapError((cause) =>
              mirrorError(
                "provider_unavailable",
                cause.message,
                input.request.folderId,
                cause,
              ),
            ),
          )
      })

    const announceAccountFoldersChanged = (personId: string) =>
      announceShownChange({
        scope: "person",
        id: personId,
        subject: RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.ignore,
      )

    const requirePersonOwner = (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolderId,
    ) =>
      Effect.gen(function* () {
        if (actor.kind !== "context_identity")
          return yield* Effect.fail(
            mirrorError(
              "folder_authorization_denied",
              "Only a person can manage local folder syncing.",
              folderId,
            ),
          )
        const folder = yield* repository.get(actor, folderId)
        return { person: actor, folder }
      })

    const list: FolderMirrorsApi["list"] = (actor, input) =>
      Effect.gen(function* () {
        const accessible = yield* repository.accessible(actor)
        const accessibleIds = new Set(accessible.map((f) => f.folderId))
        const targetId = input.folderId

        const localRows = yield* database.db
          .select()
          .from(outerFolderLocalMirrors)
          .where(
            targetId === undefined
              ? undefined
              : eq(outerFolderLocalMirrors.folderId, targetId),
          )
          .all()
          .pipe(
            Effect.mapError((cause) =>
              mirrorError(
                "provider_unavailable",
                "Could not read local mirrors.",
                targetId,
                cause,
              ),
            ),
          )

        const summaries: Array<FolderComputerMirrorSummary> = []
        for (const row of localRows) {
          const fid = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
            row.folderId,
          )
          if (!accessibleIds.has(fid)) continue
          summaries.push({
            folderId: fid,
            computerId: localComputerId,
            computerName: localComputerName,
            localPath: row.localPath,
            syncPolicy: decodeSyncPolicy(row.syncPolicy),
            syncState: decodeSyncState(row.syncState),
            stateDetail: row.stateDetail,
            conflictPaths: parseConflictPaths(row.conflictPathsJson),
            lastSyncedVersionId:
              row.lastSyncedVersionId === null
                ? null
                : Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
                    row.lastSyncedVersionId,
                  ),
            lastSyncedAt: row.lastSyncedAt,
            updatedAt: row.updatedAt,
          })
        }

        // Read published summaries for the person's other paired computers (same owner only)
        if (actor.kind === "context_identity") {
          const pairs = yield* pairings
            .listActivePairedComputers({ personId: actor.contextIdentityId })
            .pipe(Effect.orElseSucceed(() => []))
          const peerNames = new Map(
            pairs.map((p) => [p.peer.computerId, p.peer.displayName] as const),
          )
          const objectRows = yield* database.db
            .select({
              key: outerLeadObjects.key,
              valueJson: outerLeadObjects.valueJson,
            })
            .from(outerLeadObjects)
            .where(
              and(
                eq(outerLeadObjects.owner, actor.contextIdentityId),
                like(outerLeadObjects.key, "computer/%/folder-mirrors"),
              ),
            )
            .all()
            .pipe(Effect.orElseSucceed(() => []))
          for (const obj of objectRows) {
            if (obj.valueJson === null) continue
            const decoded = decodeMirrorsObject(obj.valueJson)
            if (Option.isNone(decoded)) continue
            if (decoded.value.computerId === localComputerId) continue
            const peerName = peerNames.get(decoded.value.computerId)
            for (const m of decoded.value.mirrors) {
              const fidOpt = Schema.decodeUnknownOption(SpaceFolderIdSchema)(
                m.folderId,
              )
              if (Option.isNone(fidOpt)) continue
              if (targetId !== undefined && fidOpt.value !== targetId) continue
              if (!accessibleIds.has(fidOpt.value)) continue
              summaries.push({
                folderId: fidOpt.value,
                computerId: decoded.value.computerId,
                ...(peerName === undefined ? {} : { computerName: peerName }),
                localPath: m.localPath,
                syncPolicy: m.syncPolicy,
                syncState: m.syncState,
                stateDetail: m.stateDetail,
                conflictPaths: m.conflictPaths,
                lastSyncedVersionId:
                  m.lastSyncedVersionId === null
                    ? null
                    : Option.getOrNull(
                        Schema.decodeUnknownOption(SpaceFolderVersionIdSchema)(
                          m.lastSyncedVersionId,
                        ),
                      ),
                lastSyncedAt: m.lastSyncedAt,
                updatedAt: m.updatedAt,
              })
            }
          }
        }

        return {
          localComputerId,
          mirrors: summaries,
        } satisfies FolderMirrorsListResult
      })

    const inspect: FolderMirrorsApi["inspect"] = (actor, input) =>
      Effect.gen(function* () {
        const { person } = yield* requirePersonOwner(actor, input.folderId)
        if (
          input.computerId !== undefined &&
          input.computerId !== localComputerId
        ) {
          const reply = yield* callRemoteMirror({
            personId: person.contextIdentityId,
            computerId: input.computerId,
            request: {
              action: "inspect",
              person,
              folderId: input.folderId,
              localPath: input.localPath,
            },
          })
          if (reply.kind === "inspected") return reply.result
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              reply.kind === "refused"
                ? reply.message
                : "Unexpected reply while inspecting remote folder.",
              input.folderId,
            ),
          )
        }
        return yield* inspectLocalPath(actor, input.folderId, input.localPath)
      })

    const bindLocal = (
      actor: OwnerPrincipalRef,
      input: {
        readonly folderId: SpaceFolderId
        readonly localPath: string
        readonly vcsDivergencePolicy?: FolderVcsDivergencePolicy
        readonly allowNonEmptyPlain?: boolean
      },
    ): Effect.Effect<FolderMirrorBindResult, SpaceFolderError> =>
      Effect.gen(function* () {
        const folder = yield* repository.get(actor, input.folderId)
        if (folder.authority?.kind === "computer") {
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              "Switch this folder to Synced mode before syncing it to additional folders on your computers.",
              input.folderId,
            ),
          )
        }
        const inspected = yield* inspectLocalPath(
          actor,
          input.folderId,
          input.localPath,
        )
        if (inspected.status === "refused") {
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              inspected.message,
              input.folderId,
            ),
          )
        }
        if (
          inspected.status === "existing_plain_folder" &&
          input.allowNonEmptyPlain !== true
        ) {
          // Safe merge is allowed by default for plain folders unless rejected by preflight
        }
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()
        const existingMirror = yield* database.db
          .select({ localPath: outerFolderLocalMirrors.localPath })
          .from(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, input.folderId))
          .get()
          .pipe(Effect.orElseSucceed(() => undefined))
        const pathChanged =
          existingMirror !== undefined &&
          existingMirror.localPath !== inspected.resolvedPath
        yield* database.db
          .insert(outerFolderLocalMirrors)
          .values({
            folderId: input.folderId,
            localPath: inspected.resolvedPath,
            syncPolicy: "auto",
            vcsDivergencePolicy: input.vcsDivergencePolicy ?? "smart_rebase",
            lastSyncedVersionId: null,
            lastSyncedTreeDigest: null,
            lastSyncedAt: null,
            syncState: "syncing",
            stateDetail: null,
            conflictPathsJson: "[]",
            sentinelId: null,
            missingSince: null,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: outerFolderLocalMirrors.folderId,
            set: {
              localPath: inspected.resolvedPath,
              syncPolicy: "auto",
              vcsDivergencePolicy: input.vcsDivergencePolicy ?? "smart_rebase",
              ...(pathChanged
                ? {
                    lastSyncedVersionId: null,
                    lastSyncedTreeDigest: null,
                    lastSyncedAt: null,
                  }
                : {}),
              syncState: "syncing",
              stateDetail: null,
              conflictPathsJson: "[]",
              missingSince: null,
              updatedAt: now,
            },
          })
          .run()
          .pipe(
            Effect.mapError((cause) =>
              mirrorError(
                "descriptor_invalid",
                "Could not bind synced folder path (path may already be synced by another Folder).",
                input.folderId,
                cause,
              ),
            ),
          )
        const synced = yield* syncLocalMirrorNow(input.folderId, {
          force: true,
        })
        const row = yield* database.db
          .select()
          .from(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, input.folderId))
          .get()
          .pipe(
            Effect.mapError((cause) =>
              mirrorError(
                "provider_unavailable",
                "Could not read newly bound mirror.",
                input.folderId,
                cause,
              ),
            ),
          )
        if (row !== undefined) yield* ensureWatchFor(row)
        const mirror = synced ?? (row !== undefined ? rowToMirror(row) : null)
        if (mirror === null)
          return yield* Effect.fail(
            mirrorError(
              "provider_unavailable",
              "Mirror binding did not persist.",
              input.folderId,
            ),
          )
        return { mirror } satisfies FolderMirrorBindResult
      })

    const bind: FolderMirrorsApi["bind"] = (actor, input) =>
      Effect.gen(function* () {
        const { person } = yield* requirePersonOwner(actor, input.folderId)
        if (
          input.computerId !== undefined &&
          input.computerId !== localComputerId
        ) {
          const requestPayload: Types.Mutable<
            Extract<FolderMirrorPeerRequest, { action: "bind" }>
          > = {
            action: "bind",
            person,
            folderId: input.folderId,
            localPath: input.localPath,
          }
          if (input.vcsDivergencePolicy !== undefined)
            requestPayload.vcsDivergencePolicy = input.vcsDivergencePolicy
          if (input.allowNonEmptyPlain !== undefined)
            requestPayload.allowNonEmptyPlain = input.allowNonEmptyPlain
          const reply = yield* callRemoteMirror({
            personId: person.contextIdentityId,
            computerId: input.computerId,
            request: requestPayload,
          })
          if (reply.kind === "mirror") {
            yield* announceAccountFoldersChanged(person.contextIdentityId)
            return { mirror: reply.mirror }
          }
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              reply.kind === "refused"
                ? reply.message
                : "Unexpected reply while binding remote folder.",
              input.folderId,
            ),
          )
        }
        const bound = yield* bindLocal(actor, input)
        yield* announceAccountFoldersChanged(person.contextIdentityId)
        return bound
      })

    const unbindLocal = (
      folderId: SpaceFolderId,
    ): Effect.Effect<FolderMirrorUnbindResult, SpaceFolderError> =>
      Effect.gen(function* () {
        stopWatchFor(folderId)
        const existing = yield* database.db
          .select({ folderId: outerFolderLocalMirrors.folderId })
          .from(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, folderId))
          .get()
          .pipe(Effect.orElseSucceed(() => undefined))
        yield* database.db
          .delete(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, folderId))
          .run()
          .pipe(
            Effect.mapError((cause) =>
              mirrorError(
                "provider_unavailable",
                "Could not unlink synced folder.",
                folderId,
                cause,
              ),
            ),
          )
        yield* publishStatusForAllOwners
        return { unbound: existing !== undefined }
      })

    const unbind: FolderMirrorsApi["unbind"] = (actor, input) =>
      Effect.gen(function* () {
        const { person } = yield* requirePersonOwner(actor, input.folderId)
        if (
          input.computerId !== undefined &&
          input.computerId !== localComputerId
        ) {
          const reply = yield* callRemoteMirror({
            personId: person.contextIdentityId,
            computerId: input.computerId,
            request: {
              action: "unbind",
              person,
              folderId: input.folderId,
            },
          })
          if (reply.kind === "unbound") {
            yield* announceAccountFoldersChanged(person.contextIdentityId)
            return { unbound: reply.unbound }
          }
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              reply.kind === "refused"
                ? reply.message
                : "Unexpected reply while unlinking remote folder.",
              input.folderId,
            ),
          )
        }
        const res = yield* unbindLocal(input.folderId)
        yield* announceAccountFoldersChanged(person.contextIdentityId)
        return res
      })

    const updateLocal = (
      input: FolderMirrorUpdateInput,
    ): Effect.Effect<FolderMirrorUpdateResult, SpaceFolderError> =>
      Effect.gen(function* () {
        const existing = yield* database.db
          .select()
          .from(outerFolderLocalMirrors)
          .where(eq(outerFolderLocalMirrors.folderId, input.folderId))
          .get()
          .pipe(Effect.orElseSucceed(() => undefined))
        if (existing === undefined)
          return yield* Effect.fail(
            mirrorError(
              "folder_missing",
              "This folder is not synced on this computer.",
              input.folderId,
            ),
          )
        const nextPolicy =
          input.syncPolicy ?? decodeSyncPolicy(existing.syncPolicy)
        const nextVcsPolicy =
          input.vcsDivergencePolicy ??
          decodeVcsDivergencePolicy(existing.vcsDivergencePolicy)
        const updated = yield* updateMirrorRow(input.folderId, {
          syncPolicy: nextPolicy,
          vcsDivergencePolicy: nextVcsPolicy,
          ...(nextPolicy === "paused"
            ? { syncState: "paused", stateDetail: "Paused by user." }
            : {}),
        })
        if (nextPolicy === "paused") {
          stopWatchFor(input.folderId)
        } else {
          const row = yield* database.db
            .select()
            .from(outerFolderLocalMirrors)
            .where(eq(outerFolderLocalMirrors.folderId, input.folderId))
            .get()
            .pipe(Effect.orElseSucceed(() => undefined))
          if (row !== undefined) yield* ensureWatchFor(row)
          const synced = yield* syncLocalMirrorNow(input.folderId, {
            force: true,
          })
          if (synced !== null) return { mirror: synced }
        }
        if (updated === null)
          return yield* Effect.fail(
            mirrorError(
              "provider_unavailable",
              "Could not read updated mirror.",
              input.folderId,
            ),
          )
        return { mirror: updated }
      })

    const update: FolderMirrorsApi["update"] = (actor, input) =>
      Effect.gen(function* () {
        const { person } = yield* requirePersonOwner(actor, input.folderId)
        if (
          input.computerId !== undefined &&
          input.computerId !== localComputerId
        ) {
          const updateReq: Types.Mutable<
            Extract<FolderMirrorPeerRequest, { action: "update" }>
          > = {
            action: "update",
            person,
            folderId: input.folderId,
          }
          if (input.syncPolicy !== undefined)
            updateReq.syncPolicy = input.syncPolicy
          if (input.vcsDivergencePolicy !== undefined)
            updateReq.vcsDivergencePolicy = input.vcsDivergencePolicy
          const reply = yield* callRemoteMirror({
            personId: person.contextIdentityId,
            computerId: input.computerId,
            request: updateReq,
          })
          if (reply.kind === "mirror") return { mirror: reply.mirror }
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              reply.kind === "refused"
                ? reply.message
                : "Unexpected reply while updating remote mirror.",
              input.folderId,
            ),
          )
        }
        return yield* updateLocal(input)
      })

    const sync: FolderMirrorsApi["sync"] = (actor, input) =>
      Effect.gen(function* () {
        const { person } = yield* requirePersonOwner(actor, input.folderId)
        if (
          input.computerId !== undefined &&
          input.computerId !== localComputerId
        ) {
          const reply = yield* callRemoteMirror({
            personId: person.contextIdentityId,
            computerId: input.computerId,
            request: {
              action: "sync",
              person,
              folderId: input.folderId,
              ...(input.confirmMassDelete === undefined
                ? {}
                : { confirmMassDelete: input.confirmMassDelete }),
            },
          })
          if (reply.kind === "mirror") return { mirror: reply.mirror }
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              reply.kind === "refused"
                ? reply.message
                : "Unexpected reply while syncing remote mirror.",
              input.folderId,
            ),
          )
        }
        const mirror = yield* syncLocalMirrorNow(input.folderId, {
          force: true,
          confirmMassDelete: input.confirmMassDelete === true,
        })
        if (mirror === null)
          return yield* Effect.fail(
            mirrorError(
              "folder_missing",
              "This folder is not synced on this computer.",
              input.folderId,
            ),
          )
        return { mirror }
      })

    const capturePinnedForLeadHere = (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolderId,
    ) =>
      Effect.gen(function* () {
        const folder = yield* repository.get(actor, folderId)
        const source = yield* repository.source(actor, folderId)
        // Capture any pending commits/edits from the pinned local path first
        yield* runtime.syncFolderById(folderId).pipe(Effect.ignore)
        const head = yield* repository.head(actor, folderId)
        const owner = yield* ownerOfFolder(folder)
        const ownerId = leadOwnerId(owner)
        const remotes =
          source !== undefined &&
          folder.kindId !== NativeManagedFileTreeKindMetadata.kindId
            ? yield* readRemotesAt(source.path)
            : (folder.remotes ?? [])

        if (folder.kindId !== NativeManagedFileTreeKindMetadata.kindId) {
          const leadBundle = yield* runtime.exportLeadBundle({
            folder,
            version: head,
            parentVersionId: null,
            forceSnapshot: true,
          })
          yield* database.db
            .update(outerSpaceFolderVersions)
            .set({ leadBundleJson: JSON.stringify(leadBundle) })
            .where(eq(outerSpaceFolderVersions.versionId, head.ref.versionId))
            .run()
            .pipe(
              Effect.mapError((cause) =>
                mirrorError(
                  "provider_unavailable",
                  "Could not persist Lead snapshot bundle pointer.",
                  folderId,
                  cause,
                ),
              ),
            )
          // Push snapshot bundle to LeadContent synchronously before switching authority
          if (Option.isSome(leadClients) && Option.isSome(folderStore)) {
            const client = leadClients.value.of(owner)
            const keepsFiles = yield* client.keepsFiles
            if (keepsFiles) {
              const isLeadHere = yield* client.inProcess
              if (isLeadHere && Option.isSome(leadContent)) {
                yield* leadContent.value
                  .holdAddresses(ownerId, [leadBundle.address])
                  .pipe(Effect.ignore)
              } else {
                const puts = makeFolderClosurePuts(folderStore.value, database)
                const waiting = yield* puts
                  .putClosure(
                    client.put,
                    leadFolderHeadKey(folderId),
                    leadBundle.address,
                  )
                  .pipe(
                    Effect.mapError((cause) =>
                      mirrorError(
                        "provider_unavailable",
                        `Could not upload snapshot bundle to Lead: ${cause.message}`,
                        folderId,
                        cause,
                      ),
                    ),
                  )
                if (Option.isSome(waiting)) {
                  return yield* Effect.fail(
                    mirrorError(
                      "provider_unavailable",
                      `Could not upload snapshot bundle to Lead: ${waiting.value}`,
                      folderId,
                    ),
                  )
                }
              }
            }
          }
          // Record a clean version-bearing head advance carrying leadBundle so followers receive it in the feed!
          const receiptId = Schema.decodeUnknownSync(
            SpaceFolderReceiptIdSchema,
          )(`receipt:${crypto.randomUUID()}`)
          const nextVersionId = Schema.decodeUnknownSync(
            SpaceFolderVersionIdSchema,
          )(`folder_version:${crypto.randomUUID()}`)
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          const promotedVersion = decodeSpaceFolderVersion({
            ...head,
            ref: {
              ...head.ref,
              versionId: nextVersionId,
              ordinal: head.ref.ordinal + 1,
            },
            parentVersionRef: head.ref,
            producerTaskRef: null,
            settlementReceiptId: receiptId,
            restoredFromVersionRef: null,
            state: "available",
            createdAt: now,
          })
          yield* repository.commitSpaceFolderVersion({
            folder,
            version: promotedVersion,
            expectedVersionId: head.ref.versionId,
            operationId: `authority-sync-snapshot:${folderId}:${crypto.randomUUID()}`,
            taskId: null,
            author: folderStreamAuthor(actor),
            rules: null,
            leadBundle,
          })
        }

        const updatedFolder = yield* repository.setAuthority(actor, {
          folderId,
          authority: { kind: "lead" },
          source: null,
          ...(remotes.length > 0
            ? { remotes: sanitizeFolderRemotes(remotes) }
            : {}),
        })

        let localMirror: FolderLocalMirror | null = null
        if (source !== undefined) {
          const latestHead = yield* repository.head(actor, folderId)
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          yield* database.db
            .insert(outerFolderLocalMirrors)
            .values({
              folderId,
              localPath: source.path,
              syncPolicy: "auto",
              vcsDivergencePolicy: "smart_rebase",
              lastSyncedVersionId: latestHead.ref.versionId,
              lastSyncedTreeDigest: commitIdOfVersion(latestHead),
              lastSyncedAt: now,
              syncState: "in_sync",
              stateDetail: null,
              conflictPathsJson: "[]",
              sentinelId: null,
              missingSince: null,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: outerFolderLocalMirrors.folderId,
              set: {
                localPath: source.path,
                syncPolicy: "auto",
                lastSyncedVersionId: latestHead.ref.versionId,
                lastSyncedTreeDigest: commitIdOfVersion(latestHead),
                lastSyncedAt: now,
                syncState: "in_sync",
                stateDetail: null,
                conflictPathsJson: "[]",
                missingSince: null,
                updatedAt: now,
              },
            })
            .run()
            .pipe(Effect.ignore)
          const row = yield* database.db
            .select()
            .from(outerFolderLocalMirrors)
            .where(eq(outerFolderLocalMirrors.folderId, folderId))
            .get()
            .pipe(Effect.orElseSucceed(() => undefined))
          if (row !== undefined) {
            yield* ensureWatchFor(row)
            localMirror = rowToMirror(row)
          }
          yield* publishMirrorStatusToLead(owner)
        }
        return { folder: updatedFolder, localMirror }
      })

    const convertAuthority: FolderMirrorsApi["convertAuthority"] = (
      actor,
      input,
    ) =>
      Effect.gen(function* () {
        const { person, folder } = yield* requirePersonOwner(
          actor,
          input.folderId,
        )
        const sharing = yield* repository.sharing(actor, input.folderId)
        if (!ownerPrincipalRefsEqual(sharing.owner, actor))
          return yield* Effect.fail(
            mirrorError(
              "folder_authorization_denied",
              "Only the Folder's owner can change its sync mode.",
              input.folderId,
            ),
          )
        if (folder.role === "space_folder")
          return yield* Effect.fail(
            mirrorError(
              "descriptor_invalid",
              "A Space's own folder always stays in Synced (Lead) mode.",
              input.folderId,
            ),
          )

        if (input.authority.kind === "lead") {
          const source = yield* repository.source(actor, input.folderId)
          if (source !== undefined && source.computerId !== localComputerId) {
            const reply = yield* callRemoteMirror({
              personId: person.contextIdentityId,
              computerId: Schema.decodeUnknownSync(ComputerIdSchema)(
                source.computerId,
              ),
              request: {
                action: "capture_for_lead",
                person,
                folderId: input.folderId,
              },
            })
            if (reply.kind !== "captured") {
              return yield* Effect.fail(
                mirrorError(
                  "provider_unavailable",
                  reply.kind === "refused"
                    ? reply.message
                    : "The pinned computer must be online to convert this folder to Synced mode.",
                  input.folderId,
                ),
              )
            }
            const refreshed = yield* repository.get(actor, input.folderId)
            yield* announceAccountFoldersChanged(person.contextIdentityId)
            return {
              folder:
                refreshed.authority?.kind === "lead"
                  ? refreshed
                  : { ...refreshed, authority: { kind: "lead" } as const },
              localMirror: null,
            } satisfies FolderAuthoritySetResult
          }
          const captured = yield* capturePinnedForLeadHere(
            actor,
            input.folderId,
          )
          yield* announceAccountFoldersChanged(person.contextIdentityId)
          return captured
        }

        if (input.authority.kind === "computer") {
          const targetComputerId = input.authority.computerId
          let boundPath = input.localPath
          if (boundPath === undefined) {
            const listed = yield* list(actor, { folderId: input.folderId })
            const existing = listed.mirrors.find(
              (m) => m.computerId === targetComputerId,
            )
            boundPath = existing?.localPath
          }
          if (boundPath === undefined)
            return yield* Effect.fail(
              mirrorError(
                "descriptor_invalid",
                "Switching to Direct mode requires a local folder path on the target computer.",
                input.folderId,
              ),
            )
          let validatedPath: string
          if (targetComputerId === localComputerId) {
            const resolved = yield* resolveSafeCandidatePath(boundPath).pipe(
              Effect.mapError((message) =>
                mirrorError("descriptor_invalid", message, input.folderId),
              ),
            )
            const safety = yield* checkPathSafety(resolved, input.folderId)
            if (safety !== null)
              return yield* Effect.fail(
                mirrorError("descriptor_invalid", safety, input.folderId),
              )
            validatedPath = resolved
          } else {
            const normalized = path.normalize(boundPath.trim())
            if (
              !normalized.startsWith("/") ||
              normalized === "/" ||
              FORBIDDEN_SYSTEM_PREFIXES.some(
                (prefix) =>
                  normalized === prefix || normalized.startsWith(`${prefix}/`),
              )
            )
              return yield* Effect.fail(
                mirrorError(
                  "descriptor_invalid",
                  "Cannot switch Direct mode to a root or system directory.",
                  input.folderId,
                ),
              )
            validatedPath = normalized
          }
          const updated = yield* repository.setAuthority(actor, {
            folderId: input.folderId,
            authority: input.authority,
            source: { computerId: targetComputerId, path: validatedPath },
          })
          // Remove local mirror row on this computer (never deletes user disk files)
          yield* unbindLocal(input.folderId).pipe(Effect.ignore)
          yield* announceAccountFoldersChanged(person.contextIdentityId)
          return {
            folder: updated,
            localMirror: null,
          } satisfies FolderAuthoritySetResult
        }

        const updated = yield* repository.setAuthority(actor, {
          folderId: input.folderId,
          authority: input.authority,
          source: null,
        })
        yield* announceAccountFoldersChanged(person.contextIdentityId)
        return {
          folder: updated,
          localMirror: null,
        } satisfies FolderAuthoritySetResult
      })

    const answerPeer: FolderMirrorsApi["answerPeer"] = (personId, request) =>
      Effect.gen(function* () {
        const hostOwner = Option.isSome(placeAttachments)
          ? yield* placeAttachments.value.hostOwner.pipe(
              Effect.orElseSucceed(() => null),
            )
          : null
        if (
          hostOwner === null ||
          hostOwner.contextIdentityId !== personId ||
          !ownerPrincipalRefsEqual(hostOwner, request.person)
        ) {
          return {
            kind: "refused",
            message:
              "Only the person whose computer this is can manage its synced folders.",
          } satisfies FolderMirrorPeerReply
        }
        switch (request.action) {
          case "inspect": {
            const result = yield* inspectLocalPath(
              request.person,
              request.folderId,
              request.localPath,
            )
            return { kind: "inspected", result } satisfies FolderMirrorPeerReply
          }
          case "bind": {
            const bindInput: Types.Mutable<Parameters<typeof bindLocal>[1]> = {
              folderId: request.folderId,
              localPath: request.localPath,
            }
            if (request.vcsDivergencePolicy !== undefined)
              bindInput.vcsDivergencePolicy = request.vcsDivergencePolicy
            if (request.allowNonEmptyPlain !== undefined)
              bindInput.allowNonEmptyPlain = request.allowNonEmptyPlain
            const { mirror } = yield* bindLocal(request.person, bindInput)
            return { kind: "mirror", mirror } satisfies FolderMirrorPeerReply
          }
          case "unbind": {
            const { unbound } = yield* unbindLocal(request.folderId)
            return { kind: "unbound", unbound } satisfies FolderMirrorPeerReply
          }
          case "update": {
            const updateInput: Types.Mutable<FolderMirrorUpdateInput> = {
              folderId: request.folderId,
            }
            if (request.syncPolicy !== undefined)
              updateInput.syncPolicy = request.syncPolicy
            if (request.vcsDivergencePolicy !== undefined)
              updateInput.vcsDivergencePolicy = request.vcsDivergencePolicy
            const { mirror } = yield* updateLocal(updateInput)
            return { kind: "mirror", mirror } satisfies FolderMirrorPeerReply
          }
          case "sync": {
            const mirror = yield* syncLocalMirrorNow(request.folderId, {
              force: true,
              confirmMassDelete: request.confirmMassDelete === true,
            })
            if (mirror === null)
              return {
                kind: "refused",
                message: "This folder is not synced on this computer.",
              } satisfies FolderMirrorPeerReply
            return { kind: "mirror", mirror } satisfies FolderMirrorPeerReply
          }
          case "capture_for_lead": {
            const { localMirror } = yield* capturePinnedForLeadHere(
              request.person,
              request.folderId,
            )
            return {
              kind: "captured",
              folderId: request.folderId,
              localPath: localMirror?.localPath ?? null,
            } satisfies FolderMirrorPeerReply
          }
          default:
            return {
              kind: "refused",
              message: "Unknown synced folder action.",
            } satisfies FolderMirrorPeerReply
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed({
            kind: "refused",
            message: cause instanceof Error ? cause.message : String(cause),
          } satisfies FolderMirrorPeerReply),
        ),
      )

    // Background worker consuming syncQueue
    yield* Queue.take(syncQueue).pipe(
      Effect.flatMap((folderId) =>
        syncLocalMirrorNow(folderId).pipe(Effect.ignore),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("Local folder mirror sync iteration failed", {
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forever,
      Effect.forkIn(scope),
    )

    // Subscribe to Lead / local folder head changes -> pull into any bound local mirror immediately
    const headHub = yield* openFolderHeadHub(database)
    yield* Stream.fromPubSub(headHub).pipe(
      Stream.runForEach((change) =>
        Effect.gen(function* () {
          const fidOpt = Schema.decodeUnknownOption(SpaceFolderIdSchema)(
            change.folderId,
          )
          if (Option.isNone(fidOpt)) return
          const row = yield* database.db
            .select()
            .from(outerFolderLocalMirrors)
            .where(eq(outerFolderLocalMirrors.folderId, fidOpt.value))
            .get()
            .pipe(Effect.orElseSucceed(() => undefined))
          if (row !== undefined) {
            yield* ensureWatchFor(row)
            yield* publishStatusForAllOwners
            yield* Queue.offer(syncQueue, fidOpt.value)
          }
        }),
      ),
      Effect.catchCause(() => Effect.void),
      Effect.forkIn(scope),
    )

    // Periodic watcher refresh + reconciliation sweep (self-heals missed FS events, recovered drives, new initial mirrors)
    yield* refreshAllWatchers.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const rows = yield* database.db
            .select({
              folderId: outerFolderLocalMirrors.folderId,
              syncPolicy: outerFolderLocalMirrors.syncPolicy,
            })
            .from(outerFolderLocalMirrors)
            .all()
            .pipe(Effect.orElseSucceed(() => []))
          for (const row of rows) {
            if (row.syncPolicy !== "auto") continue
            const fidOpt = Schema.decodeUnknownOption(SpaceFolderIdSchema)(
              row.folderId,
            )
            if (Option.isSome(fidOpt))
              yield* Queue.offer(syncQueue, fidOpt.value)
          }
        }),
      ),
      Effect.repeat(Schedule.spaced(PERIODIC_RECONCILE_INTERVAL)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
      ),
      Effect.forkIn(scope),
    )

    // Clean up all OS file watchers on Gateway shutdown
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const folderId of Array.from(watchers.keys()))
          stopWatchFor(folderId)
      }),
    )

    // Start watchers for any already-bound mirrors right on boot; publish mirror
    // status to the lead in the background once the Gateway has started so
    // layer construction does not wait for lead connections before boot finishes.
    yield* refreshAllWatchers
    yield* publishStatusForAllOwners.pipe(
      afterGatewayStarted,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
      ),
      Effect.forkIn(scope),
    )

    return FolderMirrors.of({
      list,
      inspect,
      bind,
      unbind,
      update,
      sync,
      convertAuthority,
      answerPeer,
      syncLocalMirrorNow,
    })
  }),
).pipe(Layer.provide(BunServices.layer))
