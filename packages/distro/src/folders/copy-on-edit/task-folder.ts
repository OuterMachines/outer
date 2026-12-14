import { providerRefusesRequest } from "#outer/folders/service/shared"
import {
  BEFORE_CHECKOUT_SUFFIX,
  TASK_EXTRA,
  TASK_PROCESSOR,
  TASK_WORKSPACE,
} from "@outer/gate/contracts/space-folders"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import type {
  PlaceFolderViews,
  TaskPlaceBinding,
} from "@outer/gate/contracts/place"
import type { ExecutionConfinementRequirement } from "@outer/gate/contracts/execution-host"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  type FolderProviderOpaqueValue,
  FolderProviderOpaqueValueSchema,
} from "@outer/gate/contracts/folder-kind-provider"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderError,
  type SpaceFolder,
  type SpaceFolderId,
  SpaceFolderIdSchema,
  type SpaceFolderVersionRef,
  type TaskFolderBinding,
} from "@outer/gate/contracts/space-folders"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { CheckoutHolds } from "#outer/folders/copy-on-edit/place-holds"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { MakeFolderEditCopyResponseSchema } from "@outer/services/folder-kind"
import { eq } from "drizzle-orm"
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Schema,
  type Scope,
  Semaphore,
} from "effect"
import { type CommitsInFolder, commitsMade } from "#outer/commits/commits-made"
import { FileSystem } from "effect/FileSystem"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  HELD_ASIDE,
  heldAsideIn,
  keptCopyRetired,
} from "@outer/services/folder-kind/copy-tree"
import { availableVolumeBytes } from "@outer/services/object-store"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import type { FolderKindRegistryApi } from "#outer/folders/kind-registry"
import type { FolderProviderContext } from "#outer/folders/service/shared"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import {
  removeSealedTree,
  removeTreeOutOfTheWay,
  sealTree,
} from "#outer/folders/current-tree-files"
import {
  setAsideFolderOf,
  stagingFolderOf,
} from "#outer/folders/staging-folders"
import {
  dropCopy,
  type EditCopy,
  liveCopiesOf,
  liveCopy,
  liveCopyAt,
  retireCopies,
  retiredCopiesOn,
} from "#outer/folders/copy-on-edit/copies"
import { taskFolderAdoptions } from "#outer/folders/copy-on-edit/schema"
import {
  makeViewReleases,
  SERVED_VIEW_GRACE,
} from "#outer/folders/version-tree-collection"
import { makeProviderViewCollection } from "#outer/folders/copy-on-edit/provider-view-collection"
import * as Crypto from "@outer/utils/crypto"
import { sha256Hex } from "#outer/crypto/hash"

type WorkspaceBinding = Extract<TaskFolderBinding, { kind: "workspace" }>

type MountGrant = {
  readonly grantId: string
  readonly mountPath: string
  readonly access: "read_only" | "read_write"
}

type ReadView = {
  readonly versionId: string
  readonly path: string
  readonly sharedReadPaths?: ReadonlyArray<string>
  readonly sharedWritePaths: ReadonlyArray<string>
  readonly boundaryRequirement: ExecutionConfinementRequirement | null
}

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const FOLDER_ANSWER_KEPT = Duration.seconds(60)

const READ_ONLY_CHECKOUTS_RECORD = "read-only-checkouts.json"

const ReadOnlyCheckoutSchema = Schema.Struct({
  folderId: Schema.String,
  path: Schema.String,
  versionId: Schema.String,
  baseVersion: FolderProviderOpaqueValueSchema,
  leftOut: Schema.Array(Schema.String),
})
type ReadOnlyCheckout = typeof ReadOnlyCheckoutSchema.Type

const ReadOnlyCheckoutsJson = Schema.fromJsonString(
  Schema.Array(ReadOnlyCheckoutSchema),
)
const decodeReadOnlyCheckouts = Schema.decodeUnknownEffect(
  ReadOnlyCheckoutsJson,
)
const encodeReadOnlyCheckouts = Schema.encodeEffect(ReadOnlyCheckoutsJson)

export type TaskFolderLink = {
  readonly folderId: SpaceFolderId
  readonly bindingId: WorkspaceBinding["bindingId"]
  readonly versionRef: SpaceFolderVersionRef
  readonly access: WorkspaceBinding["access"]
  readonly folderName: WorkspaceBinding["folderName"]
  readonly link: string
  readonly taskFolder: string
  readonly readView: string
  readonly sharedReadPaths?: ReadonlyArray<string>
  readonly sharedWritePaths: ReadonlyArray<string>
  readonly boundaryRequirement: ExecutionConfinementRequirement | null
  readonly editCopy: string | null
  readonly accountFiles: string | null
  readonly ownFiles?: string
}

export const INSTANCE_TASK_FOLDERS = "instances"

export const taskFolderName = (taskId: string) =>
  sha256Hex([taskId]).pipe(Effect.map((digest) => `task-${digest}`))

export const TASK_PRIVATE_FOLDERS = "task-private"
export const TASK_OWN_FILES_ROOTS = "task-own-files"

export const taskPrivateStoresRoot = (path: Path, workspaceRoot: string) =>
  path.dirname(workspaceRoot)
export const TASK_OUTER = ".outer"
export const TASK_ACCOUNT_VIEW_RECORD = "account-view"
export const TASK_ACCOUNT_BASE = "account-base"
export const TASK_TEMPORARY = "temporary"

const TASK_FOLDER_ENTRIES: ReadonlySet<string> = new Set([
  TASK_TEMPORARY,
  TASK_WORKSPACE,
  TASK_PROCESSOR,
  TASK_EXTRA,
])

export function freeTaskFolderName(handle: string, taken: ReadonlySet<string>) {
  const free = (candidate: string) =>
    !taken.has(candidate) && !TASK_FOLDER_ENTRIES.has(candidate)
  let candidate = handle
  for (let suffix = 2; !free(candidate); suffix++)
    candidate = `${handle.slice(0, 60)}-${suffix}`
  return candidate
}

export function setAsideFromTaskFolder(input: {
  readonly entry: string
  readonly privateFolder: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const linked = Option.isSome(
      yield* fileSystem.readLink(input.entry).pipe(Effect.option),
    )
    const present =
      linked ||
      Option.isSome(yield* fileSystem.stat(input.entry).pipe(Effect.option))
    if (!present) return null
    yield* fileSystem.makeDirectory(input.privateFolder, { recursive: true })
    const named = path.join(
      input.privateFolder,
      `${path.basename(input.entry)}${BEFORE_CHECKOUT_SUFFIX}`,
    )
    const aside = (yield* fileSystem.exists(named))
      ? `${named}-${yield* (yield* Crypto.Crypto).randomUUIDv4}`
      : named
    yield* fileSystem.rename(input.entry, aside)
    return aside
  })
}

function setAsideForTask(input: {
  readonly entry: string
  readonly taskFolder: string
  readonly privateFolder: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (
      Option.isNone(
        yield* fileSystem.readLink(input.entry).pipe(Effect.option),
      ) &&
      Option.isNone(yield* fileSystem.stat(input.entry).pipe(Effect.option))
    )
      return null
    return yield* setAsideFromTaskFolder({
      entry: input.entry,
      privateFolder: yield* realFolderInTaskFolder({
        taskFolder: input.taskFolder,
        privateFolder: input.privateFolder,
        relative: TASK_TEMPORARY,
      }),
    })
  })
}

function entryKindOf(entry: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (Option.isSome(yield* fileSystem.readLink(entry).pipe(Effect.option)))
      return "link" as const
    const info = yield* fileSystem.stat(entry).pipe(Effect.option)
    return Option.isNone(info)
      ? ("missing" as const)
      : info.value.type === "Directory"
        ? ("directory" as const)
        : ("file" as const)
  })
}

export function realFolderInTaskFolder(input: {
  readonly taskFolder: string
  readonly privateFolder: string
  readonly relative: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    let at = input.taskFolder
    for (const segment of input.relative.split("/")) {
      at = path.join(at, segment)
      const kind = yield* entryKindOf(at)
      if (kind === "directory") continue
      if (kind !== "missing")
        yield* setAsideFromTaskFolder({
          entry: at,
          privateFolder: input.privateFolder,
        })
      yield* directoryMadeAt(at)
    }
    return at
  })
}

function directoryMadeAt(entry: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem
      .makeDirectory(entry)
      .pipe(
        Effect.catch((cause) =>
          entryKindOf(entry).pipe(
            Effect.flatMap((madeMeanwhile) =>
              madeMeanwhile === "directory" ? Effect.void : Effect.fail(cause),
            ),
          ),
        ),
      )
  })
}

function linkError(message: string, cause: unknown) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    cause,
  })
}

type MadeCheckoutCopy = {
  current: typeof MakeFolderEditCopyResponseSchema.Type | null
}

function folderLinkError(
  message: string,
  folderId: SpaceFolderId,
  cause: unknown,
) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message,
    folderId,
    cause,
  })
}

export function makeTaskFolders(deps: {
  readonly workspaceRoot: (computerId: string) => string
  readonly computer: ComputerIdentityRef
  readonly repository: SpaceFolderRepositoryApi
  readonly database: SqliteGatewayDatabaseService
  readonly fileSystem: FileSystem
  readonly path: Path
  readonly digestCrypto: Crypto.Crypto
  readonly callProvider: FolderKindRegistryApi["call"]
  readonly custodyPath: (folder: SpaceFolder) => string
  readonly mountGrant: (
    path: string,
    access: "read_only" | "read_write",
  ) => MountGrant
  readonly providerContext: (folder: SpaceFolder) => FolderProviderContext
  readonly folderOnThisComputer: (
    folderId: SpaceFolderId,
  ) => Effect.Effect<string | null, SpaceFolderError>
  readonly captureHeldFolder: (
    folderId: SpaceFolderId,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly captureRemoteFolder: (folderId: SpaceFolderId) => Effect.Effect<void>
  readonly versionHere: (version: {
    readonly spaceId: string
    readonly folderId: string
    readonly versionId: string
  }) => Effect.Effect<void, SpaceFolderError>
  readonly taskCommits: (input: {
    readonly taskId: string
    readonly folderId: SpaceFolderId
  }) => Effect.Effect<CommitsInFolder>
  readonly background: Scope.Scope
}) {
  const { fileSystem, path, repository } = deps
  const releases = makeViewReleases()

  const adopted = new Map<string, string | null>()
  const adoptedFolder = (taskId: string) =>
    adopted.has(taskId)
      ? Effect.succeed(adopted.get(taskId) ?? null)
      : deps.database.db
          .select({ folder: taskFolderAdoptions.folder })
          .from(taskFolderAdoptions)
          .where(eq(taskFolderAdoptions.taskId, taskId))
          .get()
          .pipe(
            Effect.map((row) => {
              const folderPath = row?.folder ?? null
              adopted.set(taskId, folderPath)
              return folderPath
            }),
            Effect.mapError((cause) =>
              linkError("The Task's adopted folder could not be read.", cause),
            ),
          )
  const named = new Map<string, string>()
  const ownFolderName = (taskId: string) =>
    Effect.gen(function* () {
      const known = named.get(taskId)
      if (known !== undefined) return known
      const name = yield* taskFolderName(taskId).pipe(
        Effect.provideService(Crypto.Crypto, deps.digestCrypto),
        Effect.mapError((cause) =>
          linkError("The Task's folder name could not be made.", cause),
        ),
      )
      named.set(taskId, name)
      return name
    })
  const folderSegmentsOf = (taskId: string) =>
    adoptedFolder(taskId).pipe(
      Effect.flatMap((folderPath) =>
        folderPath === null
          ? ownFolderName(taskId).pipe(Effect.map((name) => [name]))
          : Effect.succeed(folderPath.split("/").map(encodeURIComponent)),
      ),
    )
  const folderOf = (taskId: string) =>
    folderSegmentsOf(taskId).pipe(
      Effect.map((segments) =>
        path.join(deps.workspaceRoot(deps.computer.computerId), ...segments),
      ),
    )
  const privateStores = taskPrivateStoresRoot(
    path,
    deps.workspaceRoot(deps.computer.computerId),
  )
  const privateFolderOf = (taskId: string) =>
    folderSegmentsOf(taskId).pipe(
      Effect.map((segments) =>
        path.join(privateStores, TASK_PRIVATE_FOLDERS, ...segments),
      ),
    )
  const withTaskFolderFiles = <A, E>(
    effect: Effect.Effect<A, E, FileSystem | Path | Crypto.Crypto>,
  ) =>
    effect.pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
      Effect.provideService(Crypto.Crypto, deps.digestCrypto),
    )
  const entryKind = (entry: string) =>
    entryKindOf(entry).pipe(Effect.provideService(FileSystem, fileSystem))
  const ownFilesRootOf = (taskId: string) =>
    folderSegmentsOf(taskId).pipe(
      Effect.map((segments) =>
        path.join(privateStores, TASK_OWN_FILES_ROOTS, ...segments),
      ),
    )
  const changedAt = (entry: string) =>
    fileSystem.stat(entry).pipe(
      Effect.map((info) =>
        Option.match(info.mtime, {
          onNone: () => 0,
          onSome: (at) => at.getTime(),
        }),
      ),
    )
  const mergeOwnFiles = (
    from: string,
    into: string,
  ): Effect.Effect<void, PlatformError> =>
    Effect.gen(function* () {
      for (const name of yield* fileSystem.readDirectory(from)) {
        const source = path.join(from, name)
        const target = path.join(into, name)
        const held = yield* entryKind(source)
        const there = yield* entryKind(target)
        if (there === "missing") yield* fileSystem.rename(source, target)
        else if (held === "directory" && there === "directory")
          yield* mergeOwnFiles(source, target)
        else if (
          held === "file" &&
          there === "file" &&
          (yield* changedAt(source)) > (yield* changedAt(target))
        )
          yield* fileSystem.rename(source, target)
      }
    })
  const mergingOwnFiles = Semaphore.makeUnsafe(1)
  const foldHeldOwnFiles = (held: string, placed: string) =>
    fileSystem.readDirectory(held).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.flatMap((names) =>
        names.length === 0
          ? Effect.void
          : mergingOwnFiles.withPermit(mergeOwnFiles(held, placed)),
      ),
      Effect.catch((cause) =>
        Effect.logWarning(
          "Own files of a Task written after its checkout could not be moved into its Task folder; the next checkout tries again.",
          { held, cause },
        ),
      ),
    )
  const ownFilesOf = (taskId: string) =>
    Effect.gen(function* () {
      const taskFolder = yield* folderOf(taskId)
      const held = yield* ownFilesRootOf(taskId)
      const placed =
        (yield* entryKind(path.join(taskFolder, TASK_OUTER))) === "directory" &&
        (yield* entryKind(path.join(taskFolder, MESSAGE_FILES_DIRECTORY))) ===
          "directory"
      if (placed)
        yield* foldHeldOwnFiles(
          path.join(held, MESSAGE_FILES_DIRECTORY),
          path.join(taskFolder, MESSAGE_FILES_DIRECTORY),
        )
      const root = placed ? taskFolder : held
      return {
        root,
        folder: path.join(root, MESSAGE_FILES_DIRECTORY),
        inTaskFolder: placed,
      }
    })
  const placeOwnFiles = (taskId: string) =>
    Effect.gen(function* () {
      const taskFolder = yield* folderOf(taskId)
      yield* fileSystem.makeDirectory(taskFolder, { recursive: true })
      const placed = yield* withTaskFolderFiles(
        realFolderInTaskFolder({
          taskFolder,
          privateFolder: yield* privateFolderOf(taskId),
          relative: MESSAGE_FILES_DIRECTORY,
        }),
      )
      const held = path.join(
        yield* ownFilesRootOf(taskId),
        MESSAGE_FILES_DIRECTORY,
      )
      if ((yield* entryKind(held)) === "directory")
        yield* mergingOwnFiles.withPermit(mergeOwnFiles(held, placed))
    }).pipe(
      Effect.mapError((cause) =>
        linkError(
          "The Task's own files could not be put in its Task folder.",
          cause,
        ),
      ),
    )
  const movedWithAdoption = (from: string, to: string) =>
    Effect.gen(function* () {
      if (from === to || (yield* entryKind(from)) !== "directory") return
      if ((yield* entryKind(to)) === "missing") {
        yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true })
        yield* fileSystem.rename(from, to)
        return
      }
      yield* mergingOwnFiles.withPermit(mergeOwnFiles(from, to))
      yield* removeAside(from, privateStores)
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "What Outer kept for a Task before it took its reserved folder could not be moved with it.",
          { from, to, cause },
        ),
      ),
    )
  const adoptFolder = (taskId: string, folderPath: string) =>
    Effect.gen(function* () {
      if (
        (yield* adoptedFolder(taskId)) !== null ||
        (yield* fileSystem
          .exists(yield* folderOf(taskId))
          .pipe(
            Effect.mapError((cause) =>
              linkError("The Task's folder could not be looked for.", cause),
            ),
          ))
      )
        return false
      const before = [
        yield* privateFolderOf(taskId),
        yield* ownFilesRootOf(taskId),
      ]
      yield* deps.database.db
        .insert(taskFolderAdoptions)
        .values({ taskId, folder: folderPath })
        .run()
        .pipe(
          Effect.mapError((cause) =>
            linkError("The Task could not adopt its reserved folder.", cause),
          ),
        )
      adopted.set(taskId, folderPath)
      const after = [
        yield* privateFolderOf(taskId),
        yield* ownFilesRootOf(taskId),
      ]
      yield* Effect.forEach(
        before,
        (from, index) => movedWithAdoption(from, after[index] ?? from),
        { discard: true },
      )
      return true
    })
  const adoptedBy = (folderPath: string) =>
    deps.database.db
      .select({ taskId: taskFolderAdoptions.taskId })
      .from(taskFolderAdoptions)
      .where(eq(taskFolderAdoptions.folder, folderPath))
      .get()
      .pipe(
        Effect.map((row) => row?.taskId ?? null),
        Effect.mapError((cause) =>
          linkError("The adopted folder's Task could not be read.", cause),
        ),
      )

  const copies = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(
      Effect.provideService(SqliteGatewayDatabase, deps.database),
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : linkError("The Task's edit copies could not be read.", cause),
      ),
    )

  const moveReadOnlyCheckoutAway = (checkout: string) =>
    Effect.gen(function* () {
      if ((yield* entryKind(checkout)) !== "directory") return
      const released = path.join(
        path.dirname(checkout),
        `.${path.basename(checkout)}.released-${yield* deps.digestCrypto.randomUUIDv4}`,
      )
      yield* fileSystem.rename(checkout, released)
      yield* removals
        .withPermit(removeTreeOutOfTheWay(released))
        .pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.ignore,
          Effect.forkIn(deps.background),
        )
    })
  const readOnlyRecordOf = (taskId: string) =>
    privateFolderOf(taskId).pipe(
      Effect.map((privateFolder) =>
        path.join(privateFolder, READ_ONLY_CHECKOUTS_RECORD),
      ),
    )
  const readOnlyCheckoutsOf = (taskId: string) =>
    readOnlyRecordOf(taskId).pipe(
      Effect.flatMap((record) =>
        fileSystem.readFileString(record).pipe(
          Effect.flatMap(decodeReadOnlyCheckouts),
          Effect.orElseSucceed((): ReadonlyArray<ReadOnlyCheckout> => []),
        ),
      ),
    )
  const recordReadOnlyCheckouts = (
    taskId: string,
    checkouts: ReadonlyArray<ReadOnlyCheckout>,
  ) =>
    Effect.gen(function* () {
      const record = yield* readOnlyRecordOf(taskId)
      yield* fileSystem.makeDirectory(path.dirname(record), {
        recursive: true,
      })
      const writing = `${record}.${yield* deps.digestCrypto.randomUUIDv4}.writing`
      yield* fileSystem.writeFileString(
        writing,
        yield* encodeReadOnlyCheckouts(checkouts),
      )
      yield* fileSystem.rename(writing, record)
    }).pipe(
      Effect.mapError((cause) =>
        linkError(
          "The record of the Task's read-only checkouts could not be written.",
          cause,
        ),
      ),
    )
  const releaseReadOnlyCheckout = (checkout: ReadOnlyCheckout) =>
    Effect.gen(function* () {
      yield* moveReadOnlyCheckoutAway(checkout.path)
      const folderId = yield* decodeFolderId(checkout.folderId)
      const owner = yield* repository.ownerForFolder(folderId)
      const folder = yield* repository.get(owner, folderId)
      const folderPath = yield* deps.folderOnThisComputer(folderId)
      yield* deps.callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "releaseEditCopy",
        payload: {
          context: deps.providerContext(folder),
          custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
          ...(folderPath === null
            ? {}
            : { folder: deps.mountGrant(folderPath, "read_write") }),
          target: deps.mountGrant(checkout.path, "read_write"),
          baseVersion: checkout.baseVersion,
        },
      })
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "A Task's read-only checkout could not be released; its files go with the Task's folder.",
          { folderId: checkout.folderId, path: checkout.path, cause },
        ),
      ),
    )
  const readOnlyCheckoutLocks = makeKeyedPermits()
  const readOnlyMetaLocks = makeKeyedPermits()
  const releaseReadOnlyCheckouts = (
    taskId: string,
    which: (checkout: ReadOnlyCheckout) => boolean,
  ) =>
    readOnlyMetaLocks.withPermit(
      taskId,
      Effect.gen(function* () {
        const held = yield* readOnlyCheckoutsOf(taskId)
        const released = held.filter(which)
        if (released.length === 0) return
        yield* Effect.forEach(released, releaseReadOnlyCheckout, {
          discard: true,
        })
        yield* recordReadOnlyCheckouts(
          taskId,
          held.filter((checkout) => !which(checkout)),
        ).pipe(Effect.ignore)
      }),
    )

  const dropReleasedLinks = (taskId: string) =>
    repository.getTaskRecord(taskId).pipe(
      Effect.flatMap((task) => {
        const released = new Set(
          task.folderBindings.bindings.flatMap((binding) =>
            binding.kind === "workspace" && binding.status !== "active"
              ? [binding.folderId]
              : [],
          ),
        )
        return released.size === 0
          ? Effect.void
          : releaseReadOnlyCheckouts(taskId, (checkout) =>
              released.has(checkout.folderId),
            )
      }),
    )

  const providerViews = makeProviderViewCollection({
    callProvider: deps.callProvider,
    custodyPath: deps.custodyPath,
    custodyGrant: (folder) =>
      deps.mountGrant(deps.custodyPath(folder), "read_write"),
    providerContext: deps.providerContext,
    viewsInUse: Effect.succeed([]),
    viewsReleased: releases,
    separator: path.sep,
    background: deps.background,
  })
  const viewsBuilding = new Map<
    string,
    Deferred.Deferred<ReadView, SpaceFolderError>
  >()
  const answers = new Map<
    string,
    { readonly view: ReadView; readonly askedAt: number }
  >()
  const answerKeptFor = (folderPath: string | null) =>
    folderPath === null
      ? Duration.toMillis(SERVED_VIEW_GRACE) / 2
      : Duration.toMillis(FOLDER_ANSWER_KEPT)
  const answerKey = (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
    readonly folderPath: string | null
  }) =>
    `${input.folder.folderId}\u0000${input.version.versionId}\u0000${input.folderPath ?? ""}`
  const answered = (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
    readonly folderPath: string | null
  }) =>
    Effect.gen(function* () {
      const known = answers.get(answerKey(input))
      if (known === undefined) return undefined
      if (
        (yield* Clock.currentTimeMillis) - known.askedAt >=
          answerKeptFor(input.folderPath) ||
        !(yield* fileSystem
          .exists(known.view.path)
          .pipe(Effect.orElseSucceed(() => false)))
      )
        return undefined
      return {
        ...known.view,
        boundaryRequirement: input.folder.boundaryRequirement,
      }
    })
  const asked = <E>(
    input: {
      readonly folder: SpaceFolder
      readonly version: SpaceFolderVersionRef
      readonly folderPath: string | null
    },
    asking: Effect.Effect<ReadView, E>,
  ) =>
    Effect.gen(function* () {
      const askedAt = yield* Clock.currentTimeMillis
      const view = yield* asking
      for (const [key, answer] of answers)
        if (askedAt - answer.askedAt >= Duration.toMillis(FOLDER_ANSWER_KEPT))
          answers.delete(key)
      answers.set(answerKey(input), { view, askedAt })
      return view
    })
  const readViewOf = (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
    readonly folderPath: string | null
  }) =>
    answered(input).pipe(
      Effect.flatMap((known) =>
        known !== undefined ? Effect.succeed(known) : askedReadView(input),
      ),
    )
  const askedReadView = (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
    readonly folderPath: string | null
  }) =>
    input.folderPath !== null
      ? asked(input, providerReadView(input))
      : Effect.suspend(() => {
          const key = `${input.folder.folderId}\u0000${input.version.versionId}`
          const building = viewsBuilding.get(key)
          if (building !== undefined) return Deferred.await(building)
          const built = Deferred.makeUnsafe<ReadView, SpaceFolderError>()
          viewsBuilding.set(key, built)
          return deps
            .versionHere({
              spaceId: input.folder.spaceId,
              folderId: input.folder.folderId,
              versionId: input.version.versionId,
            })
            .pipe(
              Effect.andThen(asked(input, providerReadView(input))),
              Effect.exit,
              Effect.flatMap((exit) =>
                Effect.sync(() => viewsBuilding.delete(key)).pipe(
                  Effect.andThen(Deferred.done(built, exit)),
                ),
              ),
              Effect.forkIn(deps.background),
              Effect.andThen(Deferred.await(built)),
            )
        })
  const readViewAhead = (arrived: {
    readonly folderId: SpaceFolderId
    readonly versionId: string
  }) =>
    Effect.gen(function* () {
      if ((yield* deps.folderOnThisComputer(arrived.folderId)) !== null) return
      const actor = yield* repository.ownerForFolder(arrived.folderId)
      const folder = yield* repository.get(actor, arrived.folderId)
      const head = yield* repository.head(actor, arrived.folderId)
      if (
        folder.status !== "active" ||
        head.ref.versionId !== arrived.versionId
      )
        return
      yield* readViewOf({ folder, version: head.ref, folderPath: null })
    })
  const originFolder = (folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const here = yield* deps.folderOnThisComputer(folderId)
      if (here !== null) return here
      const actor = yield* repository.ownerForFolder(folderId)
      const folder = yield* repository.get(actor, folderId)
      const head = yield* repository.head(actor, folderId)
      const view = yield* readViewOf({
        folder,
        version: head.ref,
        folderPath: null,
      })
      return view.path
    })
  const providerReadView = (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersionRef
    readonly folderPath: string | null
  }) =>
    providerViews.using(
      input.folder,
      deps
        .callProvider({
          kindId: input.folder.kindId,
          spaceId: input.folder.spaceId,
          operation: "readView",
          payload: {
            context: deps.providerContext(input.folder),
            custody: deps.mountGrant(
              deps.custodyPath(input.folder),
              "read_write",
            ),
            version: input.version,
            ...(input.folderPath === null
              ? {}
              : { folder: deps.mountGrant(input.folderPath, "read_only") }),
          },
        })
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : folderLinkError(
                  "The Folder's provider did not show its version on disk.",
                  input.folder.folderId,
                  cause,
                ),
          ),
          Effect.map(
            (view): ReadView => ({
              versionId: input.version.versionId,
              path: view.path,
              sharedReadPaths: [...(view.sharedReadPaths ?? [])],
              sharedWritePaths: [...view.sharedWritePaths],
              boundaryRequirement: input.folder.boundaryRequirement,
            }),
          ),
          Effect.tap((view) =>
            input.folderPath === null
              ? providerViews.shown(input.folder, input.version, view.path)
              : Effect.void,
          ),
        ),
    )

  const viewsAtLink = new Map<string, PlaceFolderViews>()
  const viewsAreCopies = (taskId: string) =>
    Effect.sync(() => viewsAtLink.get(taskId) === "copy")
  const copyHolds = new Map<string, number>()
  const holdCopies = (taskId: string) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        copyHolds.set(taskId, (copyHolds.get(taskId) ?? 0) + 1)
      }),
      () =>
        Effect.sync(() => {
          const left = (copyHolds.get(taskId) ?? 1) - 1
          if (left > 0) copyHolds.set(taskId, left)
          else copyHolds.delete(taskId)
        }),
    )
  const copiesHeld = (taskId: string) =>
    Effect.sync(() => copyHolds.has(taskId))

  const runnerFolderOf = (taskId: string) =>
    Effect.gen(function* () {
      const taskFolder = yield* folderOf(taskId)
      const ownFiles = path.join(
        yield* ownFilesRootOf(taskId),
        MESSAGE_FILES_DIRECTORY,
      )
      yield* Effect.gen(function* () {
        yield* fileSystem.makeDirectory(taskFolder, { recursive: true })
        yield* withTaskFolderFiles(
          realFolderInTaskFolder({
            taskFolder,
            privateFolder: yield* privateFolderOf(taskId),
            relative: TASK_TEMPORARY,
          }),
        )
        yield* fileSystem.makeDirectory(ownFiles, { recursive: true })
      }).pipe(
        Effect.mapError((cause) =>
          linkError("The Task's folder could not be made.", cause),
        ),
      )
      return { taskFolder, ownFiles }
    })

  const ensureLinks = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly primaryFolderId?: string | null
      readonly bindings: ReadonlyArray<WorkspaceBinding>
      readonly folderViews?: PlaceFolderViews
      readonly copiedIn?: boolean
    },
  ) =>
    Effect.gen(function* () {
      viewsAtLink.set(
        input.taskId,
        input.copiedIn === true ? "copy" : (input.folderViews ?? "live"),
      )
      const { taskFolder, ownFiles } = yield* runnerFolderOf(input.taskId)
      yield* dropReleasedLinks(input.taskId)
      const live = yield* copies(liveCopiesOf(input.taskId))
      const heads = yield* repository.headTaskBoundFolders(
        actor,
        input.taskId,
        input.bindings.map((binding) => binding.folderId),
      )
      return input.bindings.map((binding, index): TaskFolderLink => {
        const link = path.join(taskFolder, binding.folderName)
        const [folder, head] = heads[index]!
        const editCopy =
          binding.access === "read_write"
            ? (live.find(
                (copy) =>
                  copy.folderId === binding.folderId && copy.scope === "task",
              )?.path ?? null)
            : null
        return {
          folderId: binding.folderId,
          bindingId: binding.bindingId,
          versionRef: head.ref,
          access: binding.access,
          folderName: binding.folderName,
          link,
          taskFolder,
          readView: editCopy ?? link,
          sharedReadPaths: [],
          sharedWritePaths: [],
          boundaryRequirement: folder.boundaryRequirement,
          editCopy,
          accountFiles: null,
          ownFiles,
        }
      })
    })

  const clearRetiredAt = (input: {
    readonly folderId: SpaceFolderId
    readonly target: string
  }) =>
    Effect.gen(function* () {
      const retiredHere = copies(
        retiredCopiesOn(deps.computer.computerId),
      ).pipe(
        Effect.map((retired) =>
          retired.filter((copy) => copy.path === input.target),
        ),
      )
      const unswept = yield* sweeping.withPermit(
        retiredHere.pipe(
          Effect.tap((retired) =>
            Effect.forEach(retired, sweepCopy, { discard: true }),
          ),
          Effect.andThen(retiredHere),
        ),
      )
      if (unswept.length > 0)
        yield* new SpaceFolderError({
          code: "provider_unavailable",
          message: `The Task's earlier copy of this Folder at ${input.target} is not removed yet, so no new copy was made there; try again in a moment.`,
          folderId: input.folderId,
        })
    })

  const clearedForCopy = (input: {
    readonly taskId: string
    readonly folderId: SpaceFolderId
    readonly target: string
  }) =>
    Effect.gen(function* () {
      yield* clearRetiredAt(input)
      yield* setAsideForTask({
        entry: input.target,
        taskFolder: yield* folderOf(input.taskId),
        privateFolder: yield* privateFolderOf(input.taskId),
      }).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.provideService(Crypto.Crypto, deps.digestCrypto),
        Effect.mapError((cause) =>
          folderLinkError(
            "What was at the Task's copy's place could not be moved aside.",
            input.folderId,
            cause,
          ),
        ),
      )
      const stagingFolder = stagingFolderOf(
        path,
        deps.workspaceRoot(deps.computer.computerId),
      )
      yield* Effect.forEach(
        [path.dirname(input.target), stagingFolder],
        (made) => fileSystem.makeDirectory(made, { recursive: true }),
        { discard: true },
      ).pipe(
        Effect.mapError((cause) =>
          folderLinkError(
            "The Task's edit area could not be made.",
            input.folderId,
            cause,
          ),
        ),
      )
      const staging = path.join(
        stagingFolder,
        yield* deps.digestCrypto.randomUUIDv4,
      )
      return staging
    })

  const editCopy = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: string
      readonly target: string
      readonly place: TaskPlaceBinding
      readonly leftOut: ReadonlyArray<string>
      readonly version?: SpaceFolderVersionRef
      readonly startAt?: SpaceFolderVersionRef | undefined
      readonly cleanVersion?: boolean | undefined
    },
  ) =>
    Effect.gen(function* () {
      const task = yield* repository.getTaskRecord(input.taskId)
      const binding = task.folderBindings.bindings.find(
        (candidate): candidate is WorkspaceBinding =>
          candidate.kind === "workspace" &&
          candidate.status === "active" &&
          candidate.folderId === input.folderId,
      )
      if (binding === undefined)
        return yield* new SpaceFolderError({
          code: "binding_missing",
          message: `Task ${input.taskId} holds no active binding of Folder ${input.folderId} to copy.`,
        })
      if (input.place.taskId !== input.taskId)
        return yield* new SpaceFolderError({
          code: "binding_missing",
          message: `Task ${input.taskId}'s edit copy needs its own place binding.`,
          folderId: binding.folderId,
        })
      if (binding.access !== "read_write")
        return yield* new SpaceFolderError({
          code: "folder_authorization_denied",
          message: "This Task may read this Folder but not edit it.",
          folderId: binding.folderId,
        })
      const folder = yield* repository.getTaskBoundFolder(
        actor,
        input.taskId,
        binding.folderId,
      )
      const commitsRead = yield* Effect.forkChild(
        deps.taskCommits({
          taskId: input.taskId,
          folderId: binding.folderId,
        }),
      )
      yield* deps
        .captureHeldFolder(binding.folderId)
        .pipe(
          Effect.andThen(deps.captureRemoteFolder(binding.folderId)),
          Effect.withSpan("copy_on_edit.record"),
        )
      const rebased = yield* repository.rebaseTaskBinding(
        input.taskId,
        binding.folderId,
      )
      if (rebased.kind !== "workspace")
        return yield* new SpaceFolderError({
          code: "binding_missing",
          message: `Task ${input.taskId} holds Folder ${input.folderId} as a service, not as files.`,
          folderId: binding.folderId,
        })
      const version = input.startAt ?? input.version ?? rebased.baseVersionRef
      if (input.startAt !== undefined)
        yield* deps.versionHere({
          spaceId: folder.spaceId,
          folderId: folder.folderId,
          versionId: input.startAt.versionId,
        })
      const staging = yield* clearedForCopy({
        taskId: input.taskId,
        folderId: binding.folderId,
        target: input.target,
      })
      const folderPath =
        version.versionId === rebased.baseVersionRef.versionId
          ? yield* deps.folderOnThisComputer(binding.folderId)
          : null
      const request = {
        context: deps.providerContext(folder),
        custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
        version,
        staging: deps.mountGrant(staging, "read_write"),
        target: deps.mountGrant(input.target, "read_write"),
      }
      const commits = commitsMade(yield* Fiber.join(commitsRead))
      const committed =
        commits === undefined
          ? request
          : { ...request, committer: commits.committer, author: commits.author }
      const located =
        folderPath === null
          ? committed
          : { ...committed, folder: deps.mountGrant(folderPath, "read_write") }
      const starting =
        input.startAt === undefined && input.cleanVersion !== true
          ? located
          : { ...located, startsAtVersion: true }
      const payload =
        input.leftOut.length === 0
          ? starting
          : { ...starting, leftOutOfCheckout: input.leftOut }
      const made = yield* providerViews
        .using(
          folder,
          deps.callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "editCopy",
            payload,
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            input.startAt !== undefined && providerRefusesRequest(cause)
              ? new SpaceFolderError({
                  code: "kind_unavailable",
                  message: `The plugin that keeps ${folder.displayName} cannot start a checkout from a branch. Update the plugin, or check ${folder.displayName} out without one.`,
                  folderId: binding.folderId,
                  cause,
                })
              : cause instanceof SpaceFolderError
                ? cause
                : folderLinkError(
                    "The Folder's provider did not make the Task's edit copy.",
                    binding.folderId,
                    cause,
                  ),
          ),
          Effect.onError(() =>
            removeSealedTree(staging).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
              Effect.ignore,
              Effect.forkIn(deps.background),
            ),
          ),
          Effect.withSpan("copy_on_edit.provider"),
        )
      return {
        path: made.path,
        baseVersion: made.baseVersion,
        base: version,
        leftOut: made.leftOutOfCheckout ?? [],
      }
    })

  const branchCopy = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolderId
      readonly target: string
      readonly base: SpaceFolderVersionRef
      readonly sealed: SpaceFolderVersionRef | null
      readonly leftOut: ReadonlyArray<string>
    },
  ) =>
    Effect.gen(function* () {
      const task = yield* repository.getTaskRecord(input.taskId)
      const binding = task.folderBindings.bindings.find(
        (candidate): candidate is WorkspaceBinding =>
          candidate.kind === "workspace" &&
          candidate.status === "active" &&
          candidate.folderId === input.folderId,
      )
      if (binding === undefined || binding.access !== "read_write")
        return yield* new SpaceFolderError({
          code: "binding_missing",
          message: `Task ${input.taskId} holds no Folder ${input.folderId} it may edit, so its copy was not made again here.`,
          folderId: input.folderId,
        })
      const folder = yield* repository.getTaskBoundFolder(
        actor,
        input.taskId,
        input.folderId,
      )
      const staging = yield* clearedForCopy(input)
      const places = {
        context: deps.providerContext(folder),
        custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
        staging: deps.mountGrant(staging, "read_write"),
        target: deps.mountGrant(input.target, "read_write"),
        ...(input.leftOut.length === 0
          ? {}
          : { leftOutOfCheckout: input.leftOut }),
      }
      const made = yield* providerViews
        .using(
          folder,
          input.sealed === null
            ? deps
                .callProvider({
                  kindId: folder.kindId,
                  spaceId: folder.spaceId,
                  operation: "editCopy",
                  payload: { ...places, version: input.base },
                })
                .pipe(
                  Effect.map((answer) => ({
                    ...answer,
                    outcome: "made" as const,
                    copiedAt: undefined,
                  })),
                )
            : deps.callProvider({
                kindId: folder.kindId,
                spaceId: folder.spaceId,
                operation: "resumeEditCopy",
                payload: {
                  ...places,
                  base: input.base,
                  sealed: input.sealed,
                },
              }),
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceFolderError
              ? cause
              : folderLinkError(
                  "The Folder's provider did not make the Task's copy again.",
                  input.folderId,
                  cause,
                ),
          ),
          Effect.onError(() =>
            removeSealedTree(staging).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
              Effect.ignore,
              Effect.forkIn(deps.background),
            ),
          ),
          Effect.withSpan("copy_on_edit.branch_copy"),
        )
      if (made.outcome === "unsupported")
        return yield* new SpaceFolderError({
          code: "provider_unavailable",
          message: made.message,
          folderId: input.folderId,
        })
      return {
        path: made.path,
        baseVersion: made.baseVersion,
        base: input.base,
        leftOut: made.leftOutOfCheckout ?? [],
        copiedAt: made.copiedAt ?? null,
      }
    })

  const readOnlyCheckout = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: string
      readonly target: string
      readonly leftOut: CheckoutHolds
    },
  ) =>
    readOnlyCheckoutLocks.withPermit(
      `${input.taskId}\u0000${input.folderId}`,
      Effect.gen(function* () {
        const task = yield* repository.getTaskRecord(input.taskId)
        const binding = task.folderBindings.bindings.find(
          (candidate): candidate is WorkspaceBinding =>
            candidate.kind === "workspace" &&
            candidate.status === "active" &&
            candidate.folderId === input.folderId,
        )
        if (binding === undefined || binding.access !== "read_only")
          return yield* new SpaceFolderError({
            code: "binding_missing",
            message: `Task ${input.taskId} holds no read-only binding of Folder ${input.folderId} to check out.`,
          })
        const folder = yield* repository.getTaskBoundFolder(
          actor,
          input.taskId,
          binding.folderId,
        )
        yield* deps.captureRemoteFolder(binding.folderId)
        const version = yield* checkoutVersionOf(actor, binding.folderId)
        const folderPath = yield* deps.folderOnThisComputer(binding.folderId)
        if (folderPath === null)
          yield* deps.versionHere({
            spaceId: folder.spaceId,
            folderId: folder.folderId,
            versionId: version.versionId,
          })
        const earlier = (checkout: ReadOnlyCheckout) =>
          checkout.folderId === binding.folderId ||
          checkout.path === input.target
        const priorLeftOut = yield* readOnlyMetaLocks.withPermit(
          input.taskId,
          Effect.gen(function* () {
            const held = yield* readOnlyCheckoutsOf(input.taskId)
            const prev =
              held.find((checkout) => checkout.folderId === binding.folderId)
                ?.leftOut ?? null
            yield* Effect.forEach(
              held.filter(earlier),
              releaseReadOnlyCheckout,
              {
                discard: true,
              },
            )
            yield* recordReadOnlyCheckouts(
              input.taskId,
              held.filter((checkout) => !earlier(checkout)),
            )
            return prev
          }),
        )
        const wanted = yield* input.leftOut(priorLeftOut)
        yield* setAsideForTask({
          entry: input.target,
          taskFolder: yield* folderOf(input.taskId),
          privateFolder: yield* privateFolderOf(input.taskId),
        }).pipe(
          withTaskFolderFiles,
          Effect.mapError((cause) =>
            folderLinkError(
              "What was at the Task's read-only checkout's place could not be moved aside.",
              binding.folderId,
              cause,
            ),
          ),
        )
        const stagingFolder = stagingFolderOf(
          path,
          deps.workspaceRoot(deps.computer.computerId),
        )
        yield* Effect.forEach(
          [path.dirname(input.target), stagingFolder],
          (made) => fileSystem.makeDirectory(made, { recursive: true }),
          { discard: true },
        ).pipe(
          Effect.mapError((cause) =>
            folderLinkError(
              "The Task's folder could not be made for its read-only checkout.",
              binding.folderId,
              cause,
            ),
          ),
        )
        const staging = path.join(
          stagingFolder,
          yield* deps.digestCrypto.randomUUIDv4,
        )
        const request = {
          context: deps.providerContext(folder),
          custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
          version,
          staging: deps.mountGrant(staging, "read_write"),
          target: deps.mountGrant(input.target, "read_write"),
        }
        const located =
          folderPath === null
            ? request
            : { ...request, folder: deps.mountGrant(folderPath, "read_write") }
        const made = yield* providerViews
          .using(
            folder,
            deps.callProvider({
              kindId: folder.kindId,
              spaceId: folder.spaceId,
              operation: "editCopy",
              payload:
                wanted.length === 0
                  ? located
                  : { ...located, leftOutOfCheckout: wanted },
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              cause instanceof SpaceFolderError
                ? cause
                : folderLinkError(
                    "The Folder's provider did not make the Task's read-only checkout.",
                    binding.folderId,
                    cause,
                  ),
            ),
            Effect.onError(() =>
              removeSealedTree(staging).pipe(
                Effect.provideService(FileSystem, fileSystem),
                Effect.provideService(Path, path),
                Effect.ignore,
                Effect.forkIn(deps.background),
              ),
            ),
            Effect.withSpan("copy_on_edit.read_only_checkout"),
          )
        const leftOut = made.leftOutOfCheckout ?? []
        yield* readOnlyMetaLocks.withPermit(
          input.taskId,
          Effect.gen(function* () {
            const current = (yield* readOnlyCheckoutsOf(input.taskId)).filter(
              (checkout) => !earlier(checkout),
            )
            yield* recordReadOnlyCheckouts(input.taskId, [
              ...current,
              {
                folderId: binding.folderId,
                path: made.path,
                versionId: version.versionId,
                baseVersion: made.baseVersion,
                leftOut,
              },
            ])
          }),
        )
        yield* sealTree(made.path).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            folderLinkError(
              "The Task's read-only checkout could not be made unwritable.",
              binding.folderId,
              cause,
            ),
          ),
        )
        return { path: made.path, base: version, leftOut }
      }),
    )

  const widenCopy = (input: {
    readonly taskId: string
    readonly copyId: string
    readonly folderId: string
    readonly path: string
    readonly base: SpaceFolderVersionRef
    readonly baseVersion: FolderProviderOpaqueValue
    readonly folders: ReadonlyArray<string>
    readonly leftOut: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const folderId = yield* decodeFolderId(input.folderId)
      const owner = yield* repository.ownerForFolder(folderId)
      const folder = yield* repository.get(owner, folderId)
      const heldAside = yield* heldAsideIn(
        deps.workspaceRoot(deps.computer.computerId),
      ).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
      )
      const request = {
        context: deps.providerContext(folder),
        custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
        version: input.base,
        baseVersion: input.baseVersion,
        copy: deps.mountGrant(input.path, "read_write"),
        copyId: input.copyId,
        taskFolder: yield* folderOf(input.taskId),
        folders: input.folders,
        heldAside: deps.mountGrant(heldAside, "read_write"),
      }
      const decoded = yield* providerViews.using(
        folder,
        deps.callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "widenEditCopy",
          payload:
            input.leftOut.length === 0
              ? request
              : { ...request, leftOutOfCheckout: input.leftOut },
        }),
      )
      if (!decoded.widened)
        return yield* new SpaceFolderError({
          code: "provider_unavailable",
          message: `This folder's kind cannot bring ${input.folders.join(", ")} into a copy that left ${input.folders.length === 1 ? "it" : "them"} out.`,
          folderId,
        })
      return decoded.widened
    })

  const checkoutVersionOf = (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) =>
    deps.captureHeldFolder(folderId).pipe(
      Effect.withSpan("copy_on_edit.record"),
      Effect.andThen(repository.head(actor, folderId)),
      Effect.map((head) => head.ref),
    )

  const withCheckoutCopy = <A>(
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
    checkout: {
      readonly version: SpaceFolderVersionRef
      readonly requiredBytes: number
    },
    use: (copy: string) => Effect.Effect<A, SpaceFolderError>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const folder = yield* repository.get(actor, folderId)
        const folderPath = yield* deps.folderOnThisComputer(folderId)
        const stagingFolder = stagingFolderOf(
          path,
          deps.workspaceRoot(deps.computer.computerId),
        )
        yield* fileSystem
          .makeDirectory(stagingFolder, { recursive: true })
          .pipe(
            Effect.mapError((cause) =>
              folderLinkError(
                "The area a Folder's checkout is made in could not be made.",
                folderId,
                cause,
              ),
            ),
          )
        const free = yield* availableVolumeBytes(stagingFolder).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.mapError((cause) =>
            folderLinkError(
              "The free disk of the area a Folder's checkout is made in could not be read.",
              folderId,
              cause,
            ),
          ),
        )
        if (free < checkout.requiredBytes)
          return yield* new SpaceFolderError({
            code: "storage_insufficient",
            message: `A Folder's checkout for prewarm needs ${checkout.requiredBytes} free bytes where it is made, and the disk has ${free}.`,
            folderId,
          })
        const staging = path.join(
          stagingFolder,
          yield* deps.digestCrypto.randomUUIDv4,
        )
        const target = path.join(
          stagingFolder,
          yield* deps.digestCrypto.randomUUIDv4,
        )
        const grants = {
          context: deps.providerContext(folder),
          custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
          ...(folderPath === null
            ? {}
            : { folder: deps.mountGrant(folderPath, "read_write") }),
        }
        const removeTrees = (trees: ReadonlyArray<string>) =>
          Effect.forEach(
            trees,
            (tree) =>
              removeSealedTree(tree).pipe(
                Effect.provideService(FileSystem, fileSystem),
                Effect.provideService(Path, path),
                Effect.ignore,
              ),
            { discard: true },
          )
        const made: MadeCheckoutCopy = { current: null }
        yield* Effect.addFinalizer(() => {
          const copy = made.current
          return (
            copy === null
              ? removeTrees([staging, target])
              : deps
                  .callProvider({
                    kindId: folder.kindId,
                    spaceId: folder.spaceId,
                    operation: "releaseEditCopy",
                    payload: {
                      ...grants,
                      target: deps.mountGrant(copy.path, "read_write"),
                      baseVersion: copy.baseVersion,
                    },
                  })
                  .pipe(
                    Effect.ignore,
                    Effect.andThen(removeTrees([copy.path, staging, target])),
                  )
          ).pipe(Effect.forkIn(deps.background), Effect.asVoid)
        })
        made.current = yield* providerViews
          .using(
            folder,
            deps.callProvider({
              kindId: folder.kindId,
              spaceId: folder.spaceId,
              operation: "editCopy",
              payload: {
                ...grants,
                version: checkout.version,
                startsAtVersion: true,
                staging: deps.mountGrant(staging, "read_write"),
                target: deps.mountGrant(target, "read_write"),
              },
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              cause instanceof SpaceFolderError
                ? cause
                : folderLinkError(
                    "The Folder's provider did not make its checkout.",
                    folderId,
                    cause,
                  ),
            ),
          )
        return yield* use(made.current.path)
      }),
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : folderLinkError(
              "A Folder's checkout could not be made.",
              folderId,
              cause,
            ),
      ),
    )

  const releaseCopy = (copy: EditCopy) =>
    Effect.gen(function* () {
      const folderId = yield* decodeFolderId(copy.folderId)
      const owner = yield* repository.ownerForFolder(folderId)
      const folder = yield* repository.get(owner, folderId)
      const folderPath = yield* deps.folderOnThisComputer(folderId)
      yield* deps.callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "releaseEditCopy",
        payload: {
          context: deps.providerContext(folder),
          custody: deps.mountGrant(deps.custodyPath(folder), "read_write"),
          ...(folderPath === null
            ? {}
            : { folder: deps.mountGrant(folderPath, "read_write") }),
          target: deps.mountGrant(copy.path, "read_write"),
          baseVersion: copy.base.provider,
        },
      })
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The Folder's provider did not release the retired edit copy; its files are removed anyway.",
          { copyId: copy.copyId, folderId: copy.folderId, cause },
        ),
      ),
    )

  const removals = Semaphore.makeUnsafe(1)
  const removeAside = (
    tree: string,
    within = deps.workspaceRoot(deps.computer.computerId),
  ) =>
    Effect.gen(function* () {
      const setAside = setAsideFolderOf(path, within)
      const aside = path.join(setAside, yield* deps.digestCrypto.randomUUIDv4)
      const moved = yield* fileSystem
        .makeDirectory(setAside, { recursive: true })
        .pipe(
          Effect.andThen(fileSystem.rename(tree, aside)),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      if (moved)
        yield* removals
          .withPermit(removeTreeOutOfTheWay(aside))
          .pipe(Effect.ignore, Effect.forkIn(deps.background))
      else yield* removeSealedTree(tree)
    }).pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
    )

  const sweepCopy = (copy: EditCopy) =>
    Effect.gen(function* () {
      const reused = (yield* copies(liveCopyAt(copy.path))) !== null
      if (copy.scope === "held") {
        if (!reused) yield* removeAside(copy.path, privateStores)
        yield* copies(dropCopy(copy.copyId))
        return
      }
      if (!reused) yield* releaseCopy(copy)
      yield* keptCopyRetired({
        heldAside: path.join(
          deps.workspaceRoot(deps.computer.computerId),
          HELD_ASIDE,
        ),
        copyId: copy.copyId,
      }).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.provideService(Crypto.Crypto, deps.digestCrypto),
      )
      if (reused) {
        yield* copies(dropCopy(copy.copyId))
        return
      }
      yield* removeAside(copy.path)
      yield* copies(dropCopy(copy.copyId))
      copySweptFor.add(copy.taskId)
    }).pipe(
      Effect.withSpan("copy_on_edit.release"),
      Effect.catch((cause) =>
        Effect.logWarning(
          "A retired edit copy could not be removed; the next sweep removes it.",
          { copyId: copy.copyId, cause },
        ),
      ),
    )

  const viewsInUse: Effect.Effect<ReadonlyArray<string>> = Effect.succeed([])

  const copySweptFor = new Set<string>()
  const takeCopySwept = (taskId: string) =>
    Effect.sync(() => copySweptFor.delete(taskId))

  const sweeping = Semaphore.makeUnsafe(1)
  const sweepRetiredUnheld = Effect.gen(function* () {
    const retired = yield* copies(retiredCopiesOn(deps.computer.computerId))
    yield* Effect.forEach(retired, sweepCopy, { discard: true })
  })
  const sweepRetired = sweeping.withPermit(sweepRetiredUnheld)

  const withdrawReleasedFolders = (taskIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (!taskIds.length) return
      const affected = new Set(taskIds)
      yield* Effect.forEach(affected, dropReleasedLinks, { discard: true })
      yield* sweeping.withPermit(
        Effect.gen(function* () {
          const retired = yield* copies(
            retiredCopiesOn(deps.computer.computerId),
          )
          yield* Effect.forEach(
            retired.filter((copy) => affected.has(copy.taskId)),
            sweepCopy,
            { discard: true },
          )
        }),
      )
    })

  const removeFolder = (taskId: string) =>
    Effect.gen(function* () {
      yield* releaseReadOnlyCheckouts(taskId, () => true)
      yield* sweeping.withPermit(
        sweepRetiredUnheld.pipe(
          Effect.andThen(
            Effect.all([
              folderOf(taskId),
              privateFolderOf(taskId),
              ownFilesRootOf(taskId),
            ]),
          ),
          Effect.flatMap(([taskFolder, ...held]) =>
            Effect.forEach(
              [
                removeAside(taskFolder),
                ...held.map((folderPath) =>
                  removeAside(folderPath, privateStores),
                ),
              ],
              (removal) => removal.pipe(Effect.ignore),
              { discard: true },
            ),
          ),
        ),
      )
      viewsAtLink.delete(taskId)
      yield* deps.database.db
        .delete(taskFolderAdoptions)
        .where(eq(taskFolderAdoptions.taskId, taskId))
        .run()
        .pipe(
          Effect.mapError((cause) =>
            linkError("The Task's adopted folder could not be let go.", cause),
          ),
        )
      adopted.delete(taskId)
      named.delete(taskId)
      copySweptFor.delete(taskId)
    })

  const retire = (taskId: string) =>
    copies(
      retireCopies({
        where: { kind: "task", taskId },
        at: new Date().toISOString(),
      }),
    ).pipe(Effect.andThen(removeFolder(taskId)))

  const taskCopyPath = (input: {
    readonly taskId: string
    readonly folderId: string
  }) =>
    copies(
      liveCopy({
        taskId: input.taskId,
        folderId: input.folderId,
        attemptId: null,
      }),
    ).pipe(Effect.map((copy) => copy?.path ?? null))

  return {
    retire,
    removeFolder,
    sweepRetired,
    withdrawReleasedFolders,
    clearRetiredAt,
    takeCopySwept,
    folderOf,
    privateFolderOf,
    ownFilesRootOf,
    ownFilesOf,
    placeOwnFiles,
    runnerFolderOf,
    adoptFolder,
    adoptedFolder,
    adoptedBy,
    ensureLinks,
    viewsAreCopies,
    holdCopies,
    copiesHeld,
    readViewAhead,
    editCopy,
    branchCopy,
    readOnlyCheckout,
    widenCopy,
    checkoutVersionOf,
    withCheckoutCopy,
    taskCopyPath,
    originFolder,
    viewsInUse,
    viewReleases: releases,
  }
}
