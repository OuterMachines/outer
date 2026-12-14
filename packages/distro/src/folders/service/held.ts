import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  type SpaceFolder,
  SpaceFolderError,
  SpaceFolderIdSchema,
  type SpaceFolderVersion,
  type SpaceFolderVersionRef,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { mergeLines } from "@outermachines/holo/line-merge"
import { mergeRowBytes } from "@outermachines/holo/row-merge"
import {
  removeTaskCopyEntry,
  writeTaskCopyFile,
} from "@outer/services/sandbox/task-copy-entry"
import { Cause, Data, Duration, Effect, Option, Schema } from "effect"
import * as Hex from "effect/encoding/Hex"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  type EditCopy,
  heldBranchesOf,
  insertCopy,
  liveCopy,
  recordPulled,
  recordSealed,
  retireCopies,
} from "#outer/folders/copy-on-edit/copies"
import { removeFolderIfEmpty } from "#outer/folders/empty-folder"
import type { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import {
  COPY_EDIT_LOCK_WITHIN,
  processCopyOnEditLocks,
} from "#outer/folders/copy-on-edit/first-edit"
import {
  dropHeldPaths,
  type HeldPath,
  heldPathsOf,
  pathRead,
  putHeldPaths,
  recordPathReads,
} from "#outer/folders/copy-on-edit/held-paths"
import { inLeftOut } from "#outer/folders/copy-on-edit/place-holds"
import { heldBasesOf } from "#outer/folders/task-version-changes"
import type { SealedTaskCopy } from "#outer/folders/service"
import { mapRuntimeFailure, runtimeError } from "#outer/folders/service/shared"
import type { FolderRuntimeVersionsScope } from "#outer/folders/service/versions"
import {
  changeOntoBase,
  type SeenEntry,
} from "#outer/folders/service/version-apply"

export type HeldBranch = {
  readonly copyId: string
  readonly folderId: string
  readonly computerId: string
  readonly files: string
  readonly paths: ReadonlyArray<HeldPath>
}

export type FolderOrigin = {
  readonly path: string
  readonly versionId: string
  readonly ordinal: number
}

export type HeldChange = {
  readonly path: string
  readonly content: Uint8Array | null
  readonly mode: number
  readonly from: "held" | "origin" | "reads"
}

export type HeldAdvance = {
  readonly head: SpaceFolderVersion
  readonly clashes: ReadonlyArray<string>
  readonly combined: ReadonlyArray<string>
}

export class HeldClashesWithCheckout extends Data.TaggedError(
  "HeldClashesWithCheckout",
)<{
  readonly paths: ReadonlyArray<string>
}> {}

export type HeldCheckoutPlan = {
  readonly paths: ReadonlyArray<string>
  readonly lay: (copyRoot: string) => Effect.Effect<void, SpaceFolderError>
  readonly letGo: Effect.Effect<
    void,
    ExecutionCoreStoreError,
    SqliteGatewayDatabase
  >
  readonly cleared: Effect.Effect<void>
}

type Seen =
  | { readonly kind: "absent" | "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "file"
      readonly bytes: Uint8Array
      readonly executable: boolean
    }

type Moved =
  | { readonly kind: "same" | "gone" | "clash" }
  | {
      readonly kind: "combined"
      readonly bytes: Uint8Array
      readonly mode: number
    }

const ABSENT: Seen = { kind: "absent" }

const HELD_BASES_RECORDED = 4096

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return (
    left.byteLength === right.byteLength &&
    left.every((byte, index) => byte === right[index])
  )
}

function sameSeen(left: Seen, right: Seen) {
  if (left.kind === "file" && right.kind === "file")
    return (
      left.executable === right.executable && sameBytes(left.bytes, right.bytes)
    )
  if (left.kind === "symlink" && right.kind === "symlink")
    return left.target === right.target
  return left.kind === right.kind
}

function folded(name: string) {
  return name.normalize("NFC").toLowerCase()
}

function touches(changed: string, path: string) {
  const left = changed.split("/")
  const right = path.split("/")
  for (let depth = 0; depth < Math.min(left.length, right.length); depth++) {
    if (left[depth] === right[depth]) continue
    return folded(left[depth] ?? "") === folded(right[depth] ?? "")
  }
  return true
}

function executableMode(executable: boolean) {
  return executable ? 0o755 : 0o644
}

function underName(path: string, name: string) {
  return name === "" || path === name || path.startsWith(`${name}/`)
}

function outermostOf(paths: ReadonlyArray<string>) {
  return paths.filter(
    (path) =>
      !paths.some((other) => other !== path && path.startsWith(`${other}/`)),
  )
}

export function makeFolderRuntimeHeld(scope: FolderRuntimeVersionsScope) {
  const {
    repository,
    fileSystem,
    path,
    database,
    digestCrypto,
    localComputer,
    ownerFolders,
    taskFolders,
    folderVersionTree,
    versionChangedPaths,
    commitTaskFiles,
    sealTaskCopies: sealWorkingCopies,
    captureRemoteFolder,
  } = scope

  const recorded = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const together = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    withSqliteTransaction(recorded(effect), database)

  const oneAtATime = <A, E>(
    held: { readonly taskId: string; readonly folderId: string },
    body: Effect.Effect<A, E>,
  ) =>
    processCopyOnEditLocks.oneAtATime(
      [held.taskId, held.folderId].join("\u0000"),
      body,
    )

  const failed = (message: string) => (cause: unknown) =>
    mapRuntimeFailure(cause, message)

  const filesOf = (branch: Pick<EditCopy, "path">) =>
    path.join(branch.path, "files")

  const branchOf = (taskId: string, folderId: string) =>
    recorded(heldBranchesOf(taskId)).pipe(
      Effect.map(
        (branches) =>
          branches.find((branch) => branch.folderId === folderId) ?? null,
      ),
    )

  const heldFiles = (taskId: string) =>
    recorded(heldBranchesOf(taskId)).pipe(
      Effect.flatMap((branches) =>
        Effect.forEach(branches, (branch) =>
          recorded(
            heldPathsOf({ taskId: branch.taskId, folderId: branch.folderId }),
          ).pipe(
            Effect.map(
              (paths): HeldBranch => ({
                copyId: branch.copyId,
                folderId: branch.folderId,
                computerId: branch.computerId,
                files: filesOf(branch),
                paths,
              }),
            ),
          ),
        ),
      ),
      Effect.mapError(
        failed("The Task's changes without a checkout could not be read."),
      ),
    )

  const originAt = (
    folderId: SpaceFolder["folderId"],
  ): Effect.Effect<FolderOrigin, SpaceFolderError> =>
    Effect.gen(function* () {
      const here = yield* ownerFolders.folderOnThisComputer(folderId)
      const actor = yield* repository.ownerForFolder(folderId)
      if (here !== null) {
        const synced = yield* repository.folderSyncedVersionId(folderId)
        return {
          versionId: synced,
          ordinal: (yield* repository.getVersion(actor, synced)).ref.ordinal,
          path: here,
        }
      }
      yield* captureRemoteFolder(folderId)
      const head = yield* repository.head(actor, folderId)
      return {
        versionId: head.ref.versionId,
        ordinal: head.ref.ordinal,
        path: yield* taskFolders.originFolder(folderId),
      }
    }).pipe(
      Effect.mapError(failed("The Space's folder as it is now is unreadable.")),
    )

  const originNow = (folderId: SpaceFolder["folderId"]) =>
    ownerFolders.captureForAskingComputer(folderId).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "The Space's folder on this computer was not read before a change to it without a checkout; the change is based on its last recorded version.",
          { folderId, message: cause.message },
        ),
      ),
      Effect.andThen(originAt(folderId)),
    )

  const digestOf = (bytes: Uint8Array) =>
    digestCrypto
      .digest("SHA-256", new Uint8Array(bytes))
      .pipe(Effect.map(Hex.encode))

  const bytesDigest = (bytes: Uint8Array) =>
    digestOf(bytes).pipe(
      Effect.mapError(failed("A file's content could not be named.")),
    )

  const digestAt = (root: string, relative: string) =>
    fileSystem.readFile(path.join(root, relative)).pipe(
      Effect.flatMap(digestOf),
      Effect.orElseSucceed(() => null),
    )

  const recordRead = (read: {
    readonly taskId: string
    readonly folderId: string
    readonly path: string
    readonly versionId: string
    readonly content: Uint8Array
  }) =>
    Effect.gen(function* () {
      yield* recorded(
        recordPathReads({
          taskId: read.taskId,
          folderId: read.folderId,
          reads: [
            {
              path: read.path,
              versionId: read.versionId,
              contentDigest: yield* bytesDigest(read.content),
            },
          ],
          at: new Date().toISOString(),
        }),
      )
    }).pipe(
      Effect.mapError(failed("What the Task read could not be recorded.")),
    )

  const ordinalOf = (actor: OwnerPrincipalRef, versionId: string) =>
    decodeVersionId(versionId).pipe(
      Effect.flatMap((decoded) => repository.getVersion(actor, decoded)),
      Effect.map((version) => version.ref.ordinal),
    )

  const recordOwnRead = (read: {
    readonly taskId: string
    readonly folderId: string
    readonly path: string
    readonly baseVersionId: string
  }) =>
    Effect.gen(function* () {
      const known = yield* recorded(pathRead(read))
      if (known === null || known.versionId === read.baseVersionId) return
      const actor = yield* repository.ownerForFolder(
        yield* decodeFolderId(read.folderId),
      )
      const [before, now] = yield* Effect.all([
        ordinalOf(actor, known.versionId),
        ordinalOf(actor, read.baseVersionId),
      ])
      if (now <= before) return
      yield* recorded(
        recordPathReads({
          taskId: read.taskId,
          folderId: read.folderId,
          reads: [
            {
              path: read.path,
              versionId: read.baseVersionId,
              contentDigest: null,
            },
          ],
          at: new Date().toISOString(),
        }),
      )
    }).pipe(
      Effect.mapError(failed("What the Task read could not be recorded.")),
    )

  const withoutHeldFile = (files: string, relative: string) =>
    Effect.gen(function* () {
      yield* removeTaskCopyEntry({ root: files, relative })
      const parts = relative.split("/").slice(0, -1)
      while (parts.length > 0) {
        const emptied = yield* removeFolderIfEmpty(
          path.join(files, ...parts),
        ).pipe(Effect.orElseSucceed(() => false))
        if (!emptied) return
        parts.pop()
      }
    })

  const takesHeldChanges = new Set<string>()

  const branchFor = (held: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
  }) =>
    Effect.gen(function* () {
      const live = yield* branchOf(held.taskId, held.folderId)
      if (live !== null) return live
      const actor = yield* repository.ownerForFolder(held.folderId)
      const head = yield* repository.head(actor, held.folderId)
      const root = path.join(
        yield* taskFolders.ownFilesRootOf(held.taskId),
        "held",
        encodeURIComponent(held.folderId),
      )
      const files = path.join(root, "files")
      yield* taskFolders.clearRetiredAt({
        target: root,
        folderId: held.folderId,
      })
      yield* fileSystem.remove(root, { recursive: true, force: true })
      yield* fileSystem.makeDirectory(files, { recursive: true })
      if (!takesHeldChanges.has(held.folderId))
        yield* commitTaskFiles(actor, {
          taskId: held.taskId,
          copyId: "",
          title: "Nothing changed",
          base: head.ref,
          parent: head.ref,
          parentProvider: head.ref.providerRef,
          files,
          written: [],
          removed: [],
        })
      takesHeldChanges.add(held.folderId)
      yield* recorded(
        insertCopy({
          copyId: `held:${yield* digestCrypto.randomUUIDv4}`,
          taskId: held.taskId,
          folderId: held.folderId,
          attemptId: null,
          held: true,
          computerId: localComputer.computerId,
          path: root,
          base: { version: head.ref, provider: head.ref.providerRef },
          at: new Date().toISOString(),
        }),
      )
      const made = yield* branchOf(held.taskId, held.folderId)
      if (made === null)
        return yield* runtimeError(
          "provider_unavailable",
          "The Task's branch of the Folder was not kept.",
          held.folderId,
        )
      return made
    })

  const holdTaskFiles = (held: {
    readonly taskId: string
    readonly readerTaskId: string
    readonly folderId: SpaceFolder["folderId"]
    readonly origin: FolderOrigin
    readonly changes: ReadonlyArray<HeldChange>
  }) =>
    oneAtATime(
      held,
      Effect.gen(function* () {
        const branch = yield* branchFor(held)
        const files = filesOf(branch)
        const known = new Map(
          (yield* recorded(heldPathsOf(held))).map((row) => [row.path, row]),
        )
        const at = new Date().toISOString()
        const baseOf = (change: HeldChange) =>
          Effect.gen(function* () {
            const existing = known.get(change.path)
            if (change.from === "origin") return held.origin.versionId
            if (change.from === "held" && existing !== undefined)
              return existing.baseVersionId
            const read = yield* recorded(
              pathRead({
                taskId: held.readerTaskId,
                folderId: held.folderId,
                path: change.path,
              }),
            )
            if (read === null)
              return existing?.baseVersionId ?? held.origin.versionId
            return read.contentDigest !== null &&
              read.contentDigest ===
                (yield* digestAt(held.origin.path, change.path))
              ? held.origin.versionId
              : read.versionId
          })
        const kept: Array<HeldPath> = []
        const dropped: Array<string> = []
        for (const change of held.changes) {
          const existing = known.get(change.path)
          const row = {
            path: change.path,
            mode: change.mode,
            baseVersionId: yield* baseOf(change),
            updatedAt: at,
            combined: change.from === "held" && existing?.combined === true,
          }
          if (change.content !== null) {
            yield* writeTaskCopyFile({
              root: files,
              relative: change.path,
              content: change.content,
            })
            kept.push({ ...row, kind: "file" })
            continue
          }
          if (existing?.kind === "file")
            yield* withoutHeldFile(files, change.path)
          const inOrigin =
            Option.isSome(
              yield* fileSystem
                .readLink(path.join(held.origin.path, change.path))
                .pipe(Effect.option),
            ) ||
            (yield* fileSystem.exists(path.join(held.origin.path, change.path)))
          if (inOrigin) kept.push({ ...row, kind: "removed" })
          else dropped.push(change.path)
        }
        yield* together(
          Effect.gen(function* () {
            yield* putHeldPaths({ ...held, paths: kept })
            yield* dropHeldPaths({ ...held, paths: dropped })
            yield* recordPulled({ copyId: branch.copyId, base: null })
          }),
        )
      }),
    ).pipe(
      Effect.mapError(
        failed("The change could not be kept on the Task's branch."),
      ),
      Effect.withSpan("held_branch.hold"),
    )

  const seenAt = (root: string, relative: string): Effect.Effect<Seen> =>
    Effect.gen(function* () {
      const at = path.join(root, relative)
      const link = yield* fileSystem.readLink(at).pipe(Effect.option)
      if (Option.isSome(link))
        return { kind: "symlink", target: link.value } satisfies Seen
      const info = yield* fileSystem.stat(at).pipe(Effect.option)
      if (Option.isNone(info)) return ABSENT
      if (info.value.type === "Directory")
        return { kind: "directory" } satisfies Seen
      if (info.value.type !== "File") return ABSENT
      return {
        kind: "file",
        bytes: yield* fileSystem.readFile(at),
        executable: (info.value.mode & 0o111) !== 0,
      } satisfies Seen
    }).pipe(Effect.orElseSucceed(() => ABSENT))

  const blockedIn = (tree: string, relative: string) =>
    Effect.gen(function* () {
      const parts = relative.split("/")
      for (let depth = 0; depth < parts.length; depth++) {
        const above = parts.slice(0, depth).join("/")
        if (depth > 0) {
          const seen = yield* seenAt(tree, above)
          if (seen.kind === "absent") return false
          if (seen.kind !== "directory") return true
        }
        const part = parts[depth] ?? ""
        const names = yield* fileSystem
          .readDirectory(path.join(tree, above))
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        if (
          !names.includes(part) &&
          names.some((name) => folded(name) === folded(part))
        )
          return true
      }
      return false
    })

  const movedOnto = (moving: {
    readonly held: HeldPath
    readonly files: string
    readonly baseTree: string
    readonly ontoTree: string
  }): Effect.Effect<Moved, SpaceFolderError> =>
    Effect.gen(function* () {
      const { held } = moving
      if (yield* blockedIn(moving.ontoTree, held.path))
        return { kind: "clash" } satisfies Moved
      const [before, after] = yield* Effect.all([
        seenAt(moving.baseTree, held.path),
        seenAt(moving.ontoTree, held.path),
      ])
      if (held.kind === "removed") {
        if (after.kind === "absent") return { kind: "gone" } satisfies Moved
        return {
          kind: sameSeen(before, after) ? "same" : "clash",
        } satisfies Moved
      }
      if (sameSeen(before, after)) return { kind: "same" } satisfies Moved
      const ours = yield* seenAt(moving.files, held.path)
      if (ours.kind !== "file" || after.kind !== "file")
        return { kind: "clash" } satisfies Moved
      const base = before.kind === "file" ? before : null
      const rows = mergeRowBytes({
        path: held.path,
        base: base?.bytes ?? null,
        ours: ours.bytes,
        theirs: after.bytes,
      })
      const merged =
        rows.kind === "merged"
          ? rows
          : mergeLines({
              base: base?.bytes ?? null,
              ours: ours.bytes,
              theirs: after.bytes,
            })
      if (merged.kind !== "merged" || merged.bytes === null)
        return { kind: "clash" } satisfies Moved
      const executable =
        base !== null && base.executable !== after.executable
          ? after.executable
          : (held.mode & 0o111) !== 0
      return {
        kind: "combined",
        bytes: merged.bytes,
        mode: executableMode(executable),
      } satisfies Moved
    })

  const changedNames = (
    folderId: SpaceFolder["folderId"],
    from: string,
    to: string,
  ) =>
    Effect.all([decodeVersionId(from), decodeVersionId(to)]).pipe(
      Effect.flatMap(([before, after]) =>
        versionChangedPaths(folderId, before, after),
      ),
      Effect.orElseSucceed(() => Option.none<ReadonlyArray<string>>()),
    )

  const treeOf = (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolder["folderId"],
    versionId: string,
  ) =>
    decodeVersionId(versionId).pipe(
      Effect.flatMap((decoded) =>
        folderVersionTree(actor, { folderId, versionId: decoded }),
      ),
      Effect.flatMap(fileSystem.realPath),
    )

  const movesOnto = (moving: {
    readonly folderId: SpaceFolder["folderId"]
    readonly files: string
    readonly paths: ReadonlyArray<HeldPath>
    readonly onto: string
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const actor = yield* repository.ownerForFolder(moving.folderId)
        const moves = new Map<string, Moved>()
        const bases = new Set(moving.paths.map((held) => held.baseVersionId))
        for (const base of bases) {
          const group = moving.paths.filter(
            (held) => held.baseVersionId === base,
          )
          if (base === moving.onto) {
            for (const held of group) moves.set(held.path, { kind: "same" })
            continue
          }
          const names = yield* changedNames(moving.folderId, base, moving.onto)
          const looked = group.filter(
            (held) =>
              Option.isNone(names) ||
              names.value.some((changed) => touches(changed, held.path)),
          )
          for (const held of group) moves.set(held.path, { kind: "same" })
          if (looked.length === 0) continue
          const trees = yield* Effect.all([
            treeOf(actor, moving.folderId, base),
            treeOf(actor, moving.folderId, moving.onto),
          ]).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning(
                "A Folder version a Task's change without a checkout is based on could not be read, so the change clashes until the Task reads the file again.",
                { folderId: moving.folderId, base, cause },
              ),
            ),
            Effect.option,
          )
          for (const held of looked)
            moves.set(
              held.path,
              Option.isNone(trees)
                ? { kind: "clash" }
                : yield* movedOnto({
                    held,
                    files: moving.files,
                    baseTree: trees.value[0],
                    ontoTree: trees.value[1],
                  }),
            )
        }
        return moves
      }),
    )

  const advanceBranch = (branch: EditCopy) =>
    Effect.gen(function* () {
      const folderId = yield* decodeFolderId(branch.folderId)
      const actor = yield* repository.ownerForFolder(folderId)
      const head = yield* repository.head(actor, folderId)
      const held = { taskId: branch.taskId, folderId }
      const paths = yield* recorded(heldPathsOf(held))
      const files = filesOf(branch)
      const moves = yield* movesOnto({
        folderId,
        files,
        paths,
        onto: head.ref.versionId,
      })
      const clashes: Array<string> = []
      const combined: Array<string> = []
      const moved: Array<HeldPath> = []
      const gone: Array<string> = []
      for (const row of paths) {
        const move: Moved = moves.get(row.path) ?? { kind: "clash" }
        const onHead = { ...row, baseVersionId: head.ref.versionId }
        if (move.kind === "clash") clashes.push(row.path)
        else if (move.kind === "gone") gone.push(row.path)
        else if (move.kind !== "combined") moved.push(onHead)
        else {
          yield* writeTaskCopyFile({
            root: files,
            relative: row.path,
            content: move.bytes,
          })
          combined.push(row.path)
          moved.push({ ...onHead, mode: move.mode, combined: true })
        }
      }
      yield* together(
        Effect.gen(function* () {
          yield* putHeldPaths({ ...held, paths: moved })
          yield* dropHeldPaths({ ...held, paths: gone })
          yield* recordPulled({
            copyId: branch.copyId,
            base: { version: head.ref, provider: head.ref.providerRef },
          })
        }),
      )
      return { head, clashes, combined } satisfies HeldAdvance
    }).pipe(
      Effect.mapError(
        failed(
          "The Task's changes without a checkout could not be moved onto the folder's current version.",
        ),
      ),
      Effect.withSpan("held_branch.advance"),
    )

  const oldestBase = (
    actor: OwnerPrincipalRef,
    versionIds: ReadonlyArray<string>,
  ) =>
    Effect.forEach([...new Set(versionIds)], (versionId) =>
      decodeVersionId(versionId).pipe(
        Effect.flatMap((decoded) => repository.getVersion(actor, decoded)),
      ),
    ).pipe(
      Effect.map((versions) =>
        versions.reduce((oldest, version) =>
          version.ref.ordinal < oldest.ref.ordinal ? version : oldest,
        ),
      ),
    )

  const emptiedFolder = (input: {
    readonly tree: string
    readonly folderPath: string
    readonly removed: ReadonlySet<string>
  }): Effect.Effect<boolean> =>
    fileSystem.readDirectory(path.join(input.tree, input.folderPath)).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(names, (name) => {
          const child = `${input.folderPath}/${name}`
          return seenAt(input.tree, child).pipe(
            Effect.flatMap((seen) =>
              seen.kind === "directory"
                ? emptiedFolder({ ...input, folderPath: child })
                : Effect.succeed(input.removed.has(child)),
            ),
          )
        }),
      ),
      Effect.map((emptied) => emptied.every(Boolean)),
      Effect.orElseSucceed(() => false),
    )

  const removalsFrom = (input: {
    readonly actor: OwnerPrincipalRef
    readonly folderId: SpaceFolder["folderId"]
    readonly versionId: string
    readonly paths: ReadonlyArray<HeldPath>
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const removed = input.paths.flatMap((row) =>
          row.kind === "removed" ? [row.path] : [],
        )
        const above = new Set(
          removed.filter((folderPath) =>
            removed.some((other) => other.startsWith(`${folderPath}/`)),
          ),
        )
        const replacing = input.paths.flatMap((row) =>
          row.kind === "file" ? [row.path] : [],
        )
        const outermost = (entries: ReadonlyArray<string>) =>
          entries.filter(
            (entry) =>
              ![...replacing, ...entries].some((other) =>
                entry.startsWith(`${other}/`),
              ),
          )
        const leaves = removed.filter((entry) => !above.has(entry))
        if (above.size === 0) return outermost(leaves)
        const tree = yield* treeOf(input.actor, input.folderId, input.versionId)
        const gone = new Set(removed)
        const emptied = yield* Effect.filter([...above], (folderPath) =>
          input.paths.some(
            (row) =>
              row.kind === "file" && row.path.startsWith(`${folderPath}/`),
          )
            ? Effect.succeed(false)
            : emptiedFolder({ tree, folderPath, removed: gone }),
        )
        return outermost([...leaves, ...emptied])
      }),
    )

  const sealBranch = (sealing: {
    readonly actor: OwnerPrincipalRef
    readonly title: string
    readonly branch: EditCopy
    readonly copy: EditCopy | null
    readonly sealed: SealedTaskCopy | undefined
  }) =>
    Effect.gen(function* () {
      const { actor, branch, copy } = sealing
      const folderId = yield* decodeFolderId(branch.folderId)
      const advanced = yield* advanceBranch(branch)
      const rows = yield* recorded(
        heldPathsOf({ taskId: branch.taskId, folderId }),
      )
      if (rows.length === 0) return sealing.sealed ?? null
      const clashing = rows.filter((row) => advanced.clashes.includes(row.path))
      const parent =
        copy !== null
          ? copy.base.version
          : clashing.length === 0
            ? advanced.head.ref
            : (yield* oldestBase(
                actor,
                clashing.map((row) => row.baseVersionId),
              )).ref
      const sealedId =
        sealing.sealed?.sealedVersionId ??
        (sealing.sealed === undefined ? (copy?.sealedVersionId ?? null) : null)
      const base =
        sealedId === null
          ? parent
          : (yield* repository.getVersion(
              actor,
              yield* decodeVersionId(sealedId),
            )).ref
      return yield* commitTaskFiles(actor, {
        taskId: branch.taskId,
        copyId: copy?.copyId ?? branch.copyId,
        title: sealing.title,
        base,
        parent,
        leftOut: copy?.base.leftOut ?? [],
        heldBases: rows
          .flatMap((row) =>
            row.baseVersionId === parent.versionId
              ? []
              : [{ path: row.path, versionId: row.baseVersionId }],
          )
          .slice(0, HELD_BASES_RECORDED),
        parentProvider: copy?.base.provider ?? parent.providerRef,
        files: filesOf(branch),
        written: rows.flatMap((row) =>
          row.kind === "file"
            ? [{ path: row.path, executable: (row.mode & 0o111) !== 0 }]
            : [],
        ),
        removed: yield* removalsFrom({
          actor,
          folderId,
          versionId: parent.versionId,
          paths: rows,
        }),
      })
    })

  const unchangedSeal = (
    actor: OwnerPrincipalRef,
    branch: EditCopy,
    sealedVersionId: string,
  ) =>
    Effect.gen(function* () {
      const version = yield* repository.getVersion(
        actor,
        yield* decodeVersionId(sealedVersionId),
      )
      return {
        copyId: branch.copyId,
        folderId: branch.folderId,
        computerId: branch.computerId,
        baseVersionId:
          version.parentVersionRef?.versionId ?? branch.base.version.versionId,
        sealedVersionId,
        changeSet: null,
      } satisfies SealedTaskCopy
    })

  const sealTaskCopies: typeof sealWorkingCopies = (actor, input) =>
    Effect.gen(function* () {
      const working = yield* sealWorkingCopies(actor, input)
      const branches = (yield* recorded(heldBranchesOf(input.taskId))).filter(
        (branch) =>
          branch.computerId === localComputer.computerId &&
          !input.withheld.includes(branch.copyId) &&
          (input.folderIds?.includes(branch.folderId) ?? true),
      )
      const sealed = new Map(working.map((copy) => [copy.folderId, copy]))
      for (const branch of branches) {
        const folderId = yield* decodeFolderId(branch.folderId)
        const locked = yield* processCopyOnEditLocks.oneAtATimeWithin(
          [branch.taskId, branch.folderId].join("\u0000"),
          COPY_EDIT_LOCK_WITHIN,
          Effect.gen(function* () {
            const now = yield* branchOf(branch.taskId, branch.folderId)
            if (now === null) return null
            const copy = yield* recorded(
              liveCopy({
                taskId: branch.taskId,
                folderId: branch.folderId,
                attemptId: null,
              }),
            )
            if (
              input.which === "unsealed" &&
              now.sealedAt !== null &&
              !sealed.has(folderId)
            )
              return null
            if (
              copy === null &&
              now.sealedAt !== null &&
              now.sealedVersionId !== null
            )
              return yield* unchangedSeal(actor, now, now.sealedVersionId)
            return yield* sealBranch({
              actor,
              title: input.title,
              branch: now,
              copy,
              sealed: sealed.get(folderId),
            })
          }),
        )
        if (Option.isNone(locked)) {
          yield* Effect.logWarning(
            "Sealing a Task's branch waited too long for another change to that copy to finish.",
            {
              taskId: branch.taskId,
              folderId: branch.folderId,
              copyId: branch.copyId,
              waitedMs: Duration.toMillis(COPY_EDIT_LOCK_WITHIN),
            },
          )
          return yield* new SpaceFolderError({
            code: "folder_writer_unavailable",
            message: `Another change to this Task's copy of ${branch.folderId} is still running, so it could not be sealed right now. Try again in a moment.`,
            folderId,
          })
        }
        const made = locked.value
        if (made === null) continue
        sealed.set(folderId, made)
        if (made.copyId !== branch.copyId)
          yield* recorded(recordPulled({ copyId: branch.copyId, base: null }))
      }
      return [...sealed.values()]
    }).pipe(Effect.mapError(failed("The Task's changes could not be sealed.")))

  const versionOfBranch = (input: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
    readonly title: string
  }) =>
    Effect.gen(function* () {
      const actor = yield* repository.ownerForFolder(input.folderId)
      const sealed = yield* sealTaskCopies(actor, {
        taskId: input.taskId,
        title: input.title,
        which: "all",
        withheld: [],
        folderIds: [input.folderId],
      })
      return sealed.find((copy) => copy.folderId === input.folderId) ?? null
    }).pipe(
      Effect.mapError(
        failed("A version of the Task's branch of the Folder was not made."),
      ),
      Effect.withSpan("held_branch.version"),
    )

  const inVersion = (row: HeldPath, version: SpaceFolderVersion) =>
    row.updatedAt <= version.createdAt

  const rowsIn = (
    folderId: string,
    rows: ReadonlyArray<HeldPath>,
    version: SpaceFolderVersion,
  ) =>
    Effect.gen(function* () {
      const timed = rows.filter((row) => inVersion(row, version))
      const parent = version.parentVersionRef
      if (parent === null || timed.length === 0) return timed
      const names = yield* changedNames(
        yield* decodeFolderId(folderId),
        parent.versionId,
        version.ref.versionId,
      )
      if (Option.isNone(names)) return timed
      return timed.filter((row) =>
        names.value.some(
          (changed) =>
            changed === row.path || changed.startsWith(`${row.path}/`),
        ),
      )
    })

  const heldClashes = (asked: {
    readonly taskId: string
    readonly folderId: string
    readonly version: SpaceFolderVersion
  }) =>
    Effect.gen(function* () {
      const branch = yield* branchOf(asked.taskId, asked.folderId)
      if (branch === null) return { clashes: [], onto: null, files: [] }
      const rows = yield* rowsIn(
        asked.folderId,
        yield* recorded(heldPathsOf(asked)),
        asked.version,
      )
      const onto = branch.base.version.versionId
      return {
        onto,
        clashes: rows.flatMap((row) =>
          row.baseVersionId === onto ? [] : [row.path],
        ),
        files: rows.flatMap((row) =>
          row.kind === "file" && row.baseVersionId === onto ? [row.path] : [],
        ),
      }
    }).pipe(
      Effect.mapError(
        failed("The Task's changes without a checkout could not be read."),
      ),
    )

  const heldLanded = (landed: {
    readonly taskId: string
    readonly folderId: string
    readonly version: SpaceFolderVersion
    readonly headVersionId: string
    readonly exact: boolean
  }) =>
    oneAtATime(
      landed,
      Effect.gen(function* () {
        const branch = yield* branchOf(landed.taskId, landed.folderId)
        if (branch === null) return
        const rows = yield* recorded(heldPathsOf(landed))
        const there = yield* rowsIn(landed.folderId, rows, landed.version)
        const files = filesOf(branch)
        const digests = yield* Effect.forEach(
          landed.exact
            ? there.filter((row) => row.kind === "file" && !row.combined)
            : [],
          (row) =>
            digestAt(files, row.path).pipe(
              Effect.map((contentDigest) => ({ row, contentDigest })),
            ),
        )
        yield* together(
          Effect.gen(function* () {
            yield* dropHeldPaths({
              ...landed,
              paths: there.map((row) => row.path),
            })
            yield* recordPathReads({
              taskId: landed.taskId,
              folderId: landed.folderId,
              reads: digests.map(({ row, contentDigest }) => ({
                path: row.path,
                versionId: landed.headVersionId,
                contentDigest,
              })),
              at: new Date().toISOString(),
            })
            if (there.length === rows.length)
              yield* retireCopies({
                where: { kind: "copies", copyIds: [branch.copyId] },
                at: new Date().toISOString(),
              })
          }),
        )
        yield* Effect.forEach(
          there,
          (row) => withoutHeldFile(files, row.path),
          {
            discard: true,
          },
        )
        if (there.length === rows.length) yield* taskFolders.sweepRetired
      }),
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "What a merge landed could not be taken off the Task's branch, so its next merge carries it again beside what is new.",
              { taskId: landed.taskId, folderId: landed.folderId, cause },
            ),
      ),
    )

  const heldCheckoutStart = (checkout: {
    readonly taskId: string
    readonly folderId: string
    readonly leftOut: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const branch = yield* branchOf(checkout.taskId, checkout.folderId)
      if (branch === null) return null
      const folderId = yield* decodeFolderId(checkout.folderId)
      yield* originNow(folderId)
      const actor = yield* repository.ownerForFolder(folderId)
      const head = yield* repository.head(actor, folderId)
      const rows = (yield* recorded(heldPathsOf(checkout))).filter(
        (row) => !inLeftOut(checkout.leftOut, row.path),
      )
      if (rows.length === 0) return null
      const moves = yield* movesOnto({
        folderId,
        files: filesOf(branch),
        paths: rows,
        onto: head.ref.versionId,
      })
      const changed = rows.filter(
        (row) =>
          row.baseVersionId !== head.ref.versionId &&
          moves.get(row.path)?.kind !== "same",
      )
      return changed.length === 0
        ? head.ref
        : (yield* oldestBase(
            actor,
            changed.map((row) => row.baseVersionId),
          )).ref
    }).pipe(
      Effect.mapError(
        failed(
          "What the Task changed without a checkout could not be read for its checkout.",
        ),
      ),
    )

  const heldCheckoutPlan = (checkout: {
    readonly taskId: string
    readonly folderId: string
    readonly leftOut: ReadonlyArray<string>
    readonly base: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      const branch = yield* branchOf(checkout.taskId, checkout.folderId)
      if (branch === null) return null
      const folderId = yield* decodeFolderId(checkout.folderId)
      const all = yield* recorded(heldPathsOf(checkout))
      const rows = all.filter((row) => !inLeftOut(checkout.leftOut, row.path))
      if (rows.length === 0) return null
      const files = filesOf(branch)
      const moves = yield* movesOnto({
        folderId,
        files,
        paths: rows,
        onto: checkout.base.versionId,
      })
      const clashes = rows.filter(
        (row) => moves.get(row.path)?.kind === "clash",
      )
      if (clashes.length > 0)
        return yield* new HeldClashesWithCheckout({
          paths: clashes.map((row) => row.path),
        })
      const lay = (copyRoot: string) =>
        Effect.gen(function* () {
          const removed = rows
            .filter(
              (row) =>
                row.kind === "removed" && moves.get(row.path)?.kind !== "gone",
            )
            .map((row) => row.path)
          const folders = new Set(
            removed.filter((folderPath) =>
              removed.some((other) => other.startsWith(`${folderPath}/`)),
            ),
          )
          for (const gone of removed)
            if (!folders.has(gone))
              yield* removeTaskCopyEntry({ root: copyRoot, relative: gone })
          for (const emptied of [...folders].toSorted(
            (left, right) => right.length - left.length,
          ))
            yield* removeFolderIfEmpty(path.join(copyRoot, emptied)).pipe(
              Effect.ignore,
            )
          for (const row of rows) {
            if (row.kind !== "file") continue
            const move = moves.get(row.path)
            yield* writeTaskCopyFile({
              root: copyRoot,
              relative: row.path,
              content:
                move?.kind === "combined"
                  ? move.bytes
                  : yield* fileSystem.readFile(path.join(files, row.path)),
              mode: executableMode(
                ((move?.kind === "combined" ? move.mode : row.mode) & 0o111) !==
                  0,
              ),
            })
          }
        }).pipe(
          Effect.mapError(
            failed(
              "What the Task changed without a checkout could not be put in its copy.",
            ),
          ),
        )
      const letGo = Effect.gen(function* () {
        yield* dropHeldPaths({
          ...checkout,
          paths: rows.map((row) => row.path),
        })
        if (rows.length === all.length)
          yield* retireCopies({
            where: { kind: "copies", copyIds: [branch.copyId] },
            at: new Date().toISOString(),
          })
      })
      const cleared = Effect.forEach(
        rows,
        (row) => withoutHeldFile(files, row.path),
        { discard: true },
      ).pipe(
        Effect.andThen(taskFolders.sweepRetired),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "What a checkout took from a Task's branch stays on this computer's disk until its Task ends.",
                { taskId: checkout.taskId, cause },
              ),
        ),
      )
      return { paths: rows.map((row) => row.path), lay, letGo, cleared }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof HeldClashesWithCheckout
          ? cause
          : failed(
              "What the Task changed without a checkout could not be read for its checkout.",
            )(cause),
      ),
    )

  const commitHeldPaths = (input: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
    readonly title: string
    readonly names: ReadonlyArray<string>
  }) =>
    oneAtATime(
      input,
      Effect.gen(function* () {
        const branch = yield* branchOf(input.taskId, input.folderId)
        if (branch === null)
          return { outcome: "unchanged" as const, paths: input.names }
        const actor = yield* repository.ownerForFolder(input.folderId)
        const advanced = yield* advanceBranch(branch)
        const rows = yield* recorded(heldPathsOf(input))
        const unchanged = input.names.filter(
          (name) => !rows.some((row) => underName(row.path, name)),
        )
        if (unchanged.length > 0)
          return { outcome: "unchanged" as const, paths: unchanged }
        const selected = rows.filter((row) =>
          input.names.some((name) => underName(row.path, name)),
        )
        const clashing = selected.filter((row) =>
          advanced.clashes.includes(row.path),
        )
        const parent =
          clashing.length === 0
            ? advanced.head.ref
            : (yield* oldestBase(
                actor,
                clashing.map((row) => row.baseVersionId),
              )).ref
        const committed = yield* commitTaskFiles(actor, {
          taskId: input.taskId,
          copyId: branch.copyId,
          title: input.title,
          base: parent,
          parent,
          parentProvider: parent.providerRef,
          files: filesOf(branch),
          written: selected.flatMap((row) =>
            row.kind === "file"
              ? [{ path: row.path, executable: (row.mode & 0o111) !== 0 }]
              : [],
          ),
          removed: yield* removalsFrom({
            actor,
            folderId: input.folderId,
            versionId: parent.versionId,
            paths: selected,
          }),
        })
        return {
          outcome: "committed" as const,
          committed,
          paths: outermostOf(selected.map((row) => row.path)),
        }
      }),
    ).pipe(
      Effect.mapError(
        failed("The named files of the Task's branch could not be committed."),
      ),
      Effect.withSpan("held_branch.commit_named"),
    )

  const restoreHeld = (input: {
    readonly taskId: string
    readonly folderId: string
    readonly names: "all" | ReadonlyArray<string>
  }) =>
    oneAtATime(
      input,
      Effect.gen(function* () {
        const branch = yield* branchOf(input.taskId, input.folderId)
        const rows = branch === null ? [] : yield* recorded(heldPathsOf(input))
        const names = input.names
        const selected =
          names === "all"
            ? rows
            : rows.filter((row) =>
                names.some((name) => underName(row.path, name)),
              )
        const unchanged =
          names === "all"
            ? []
            : names.filter(
                (name) => !rows.some((row) => underName(row.path, name)),
              )
        if (branch === null || selected.length === 0)
          return { paths: [], unchanged }
        const emptied = selected.length === rows.length
        yield* together(
          Effect.gen(function* () {
            yield* dropHeldPaths({
              ...input,
              paths: selected.map((row) => row.path),
            })
            if (emptied)
              yield* retireCopies({
                where: { kind: "copies", copyIds: [branch.copyId] },
                at: new Date().toISOString(),
              })
          }),
        )
        const files = filesOf(branch)
        yield* Effect.forEach(
          selected.filter((row) => row.kind === "file"),
          (row) => withoutHeldFile(files, row.path),
          { discard: true },
        )
        if (emptied) yield* taskFolders.sweepRetired
        return {
          paths: outermostOf(selected.map((row) => row.path)),
          unchanged,
        }
      }),
    ).pipe(
      Effect.mapError(
        failed("The Task's changes without a checkout could not be restored."),
      ),
      Effect.withSpan("held_branch.restore"),
    )

  const heldEntryOf = (
    entry: SeenEntry,
  ): { readonly content: Uint8Array; readonly mode: number } | null =>
    entry.kind === "file"
      ? { content: entry.bytes, mode: executableMode(entry.executable) }
      : null

  const restoreHeldToVersion = (input: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
    readonly versionId: string
    readonly baseVersionId: string
    readonly names: "all" | ReadonlyArray<string>
    readonly within: (path: string) => boolean
  }) =>
    oneAtATime(
      input,
      Effect.scoped(
        Effect.gen(function* () {
          const actor = yield* repository.ownerForFolder(input.folderId)
          const made = yield* changedNames(
            input.folderId,
            input.baseVersionId,
            input.versionId,
          )
          if (Option.isNone(made))
            return yield* runtimeError(
              "provider_unavailable",
              "What that version changed could not be listed, so nothing was restored.",
              input.folderId,
            )
          const madeHere = new Set(made.value)
          const live = yield* branchOf(input.taskId, input.folderId)
          const rows = live === null ? [] : yield* recorded(heldPathsOf(input))
          const names = input.names
          const touched = [
            ...new Set([...made.value, ...rows.map((row) => row.path)]),
          ].filter(
            (path) =>
              input.within(path) &&
              (names === "all" || names.some((name) => underName(path, name))),
          )
          const unchanged =
            names === "all"
              ? []
              : names.filter(
                  (name) => !touched.some((path) => underName(path, name)),
                )
          if (unchanged.length > 0)
            return { outcome: "unchanged" as const, paths: unchanged }
          const head = yield* repository.head(actor, input.folderId)
          const [madeOn, version, current] = yield* Effect.all([
            treeOf(actor, input.folderId, input.baseVersionId),
            treeOf(actor, input.folderId, input.versionId),
            treeOf(actor, input.folderId, head.ref.versionId),
          ])
          const onto =
            names === "all" ? input.baseVersionId : head.ref.versionId
          const ontoTree = names === "all" ? madeOn : current
          const putting: Array<{
            readonly path: string
            readonly entry: SeenEntry
          }> = []
          const clashes: Array<string> = []
          for (const changed of touched) {
            const now = yield* seenAt(ontoTree, changed)
            if (!madeHere.has(changed)) {
              putting.push({ path: changed, entry: now })
              continue
            }
            const atVersion = yield* seenAt(version, changed)
            if (names === "all") {
              putting.push({ path: changed, entry: atVersion })
              continue
            }
            const applied = changeOntoBase({
              path: changed,
              madeOn: yield* seenAt(madeOn, changed),
              made: atVersion,
              now,
            })
            if (applied.kind === "clash") clashes.push(changed)
            else
              putting.push({
                path: changed,
                entry: applied.kind === "same" ? atVersion : applied.entry,
              })
          }
          const unheld = putting.filter(
            ({ entry }) =>
              entry.kind === "symlink" || entry.kind === "directory",
          )
          if (clashes.length > 0 || unheld.length > 0)
            return {
              outcome: "clash" as const,
              paths: [...clashes, ...unheld.map(({ path }) => path)],
            }
          if (live === null && putting.length === 0)
            return { outcome: "restored" as const, paths: [] }
          const branch = yield* branchFor(input)
          const files = filesOf(branch)
          const at = new Date().toISOString()
          const kept: Array<HeldPath> = []
          const dropped: Array<string> = []
          for (const { path: changed, entry } of putting) {
            const now = yield* seenAt(ontoTree, changed)
            const file = heldEntryOf(entry)
            const existing = rows.find((row) => row.path === changed)
            if (existing?.kind === "file")
              yield* withoutHeldFile(files, changed)
            if (sameSeen(entry, now)) {
              dropped.push(changed)
              continue
            }
            const row = {
              path: changed,
              baseVersionId: onto,
              updatedAt: at,
              combined: false,
            }
            if (file === null) {
              kept.push({ ...row, kind: "removed", mode: 0o644 })
              continue
            }
            yield* writeTaskCopyFile({
              root: files,
              relative: changed,
              content: file.content,
            })
            kept.push({ ...row, kind: "file", mode: file.mode })
          }
          const ontoRef = (yield* repository.getVersion(
            actor,
            yield* decodeVersionId(onto),
          )).ref
          yield* together(
            Effect.gen(function* () {
              yield* putHeldPaths({ ...input, paths: kept })
              yield* dropHeldPaths({ ...input, paths: dropped })
              yield* recordPulled({
                copyId: branch.copyId,
                base:
                  names === "all"
                    ? { version: ontoRef, provider: ontoRef.providerRef }
                    : null,
              })
            }),
          )
          return {
            outcome: "restored" as const,
            paths: outermostOf(touched),
          }
        }),
      ),
    ).pipe(
      Effect.mapError(
        failed(
          "The Task's changes without a checkout could not be restored to that version.",
        ),
      ),
      Effect.withSpan("held_branch.restore_version"),
    )

  const letGoOfBranch = (branch: EditCopy) =>
    Effect.gen(function* () {
      const rows = yield* recorded(heldPathsOf(branch))
      yield* together(
        Effect.gen(function* () {
          yield* dropHeldPaths({
            taskId: branch.taskId,
            folderId: branch.folderId,
            paths: rows.map((row) => row.path),
          })
          yield* retireCopies({
            where: { kind: "copies", copyIds: [branch.copyId] },
            at: new Date().toISOString(),
          })
        }),
      )
      yield* fileSystem.remove(branch.path, { recursive: true, force: true })
    })

  const takeUpHeldChanges = (input: {
    readonly taskId: string
    readonly folderId: string
    readonly baseVersionId: string
    readonly sealedVersionId: string
    readonly checkedOut: { readonly leftOut: ReadonlyArray<string> } | null
  }) =>
    oneAtATime(
      input,
      Effect.scoped(
        Effect.gen(function* () {
          const folderId = yield* decodeFolderId(input.folderId)
          const actor = yield* repository.ownerForFolder(folderId)
          const [base, sealed] = yield* Effect.all([
            decodeVersionId(input.baseVersionId).pipe(
              Effect.flatMap((versionId) =>
                repository.getVersion(actor, versionId),
              ),
            ),
            decodeVersionId(input.sealedVersionId).pipe(
              Effect.flatMap((versionId) =>
                repository.getVersion(actor, versionId),
              ),
            ),
          ])
          const listed = yield* changedNames(
            folderId,
            base.ref.versionId,
            sealed.ref.versionId,
          )
          if (Option.isNone(listed))
            return yield* runtimeError(
              "provider_unavailable",
              "What the Task changed without a checkout could not be listed.",
              folderId,
            )
          const { checkedOut } = input
          const paths = listed.value.filter(
            (changed) =>
              changed !== ACCOUNT_COPY_DIRECTORY &&
              !changed.startsWith(`${ACCOUNT_COPY_DIRECTORY}/`) &&
              (checkedOut === null || inLeftOut(checkedOut.leftOut, changed)),
          )
          const earlier = yield* branchOf(input.taskId, input.folderId)
          if (earlier !== null) yield* letGoOfBranch(earlier)
          if (paths.length === 0) return []
          const bases = new Map(
            heldBasesOf(sealed.ref).map((held) => [held.path, held.versionId]),
          )
          const tree = yield* treeOf(actor, folderId, sealed.ref.versionId)
          const root = path.join(
            yield* taskFolders.ownFilesRootOf(input.taskId),
            "held",
            encodeURIComponent(input.folderId),
          )
          const files = path.join(root, "files")
          yield* fileSystem.remove(root, { recursive: true, force: true })
          yield* fileSystem.makeDirectory(files, { recursive: true })
          const at = new Date().toISOString()
          const rows: Array<HeldPath> = []
          for (const changed of paths) {
            const seen = yield* seenAt(tree, changed)
            const row = {
              path: changed,
              baseVersionId: bases.get(changed) ?? base.ref.versionId,
              updatedAt: at,
              combined: false,
            }
            if (seen.kind === "file") {
              yield* writeTaskCopyFile({
                root: files,
                relative: changed,
                content: seen.bytes,
                mode: executableMode(seen.executable),
              })
              rows.push({
                ...row,
                kind: "file",
                mode: executableMode(seen.executable),
              })
            } else if (seen.kind === "absent")
              rows.push({ ...row, kind: "removed", mode: 0o644 })
          }
          const copyId = `held:${yield* digestCrypto.randomUUIDv4}`
          yield* together(
            Effect.gen(function* () {
              yield* insertCopy({
                copyId,
                taskId: input.taskId,
                folderId: input.folderId,
                attemptId: null,
                held: true,
                computerId: localComputer.computerId,
                path: root,
                base: { version: base.ref, provider: base.ref.providerRef },
                at,
              })
              yield* putHeldPaths({
                taskId: input.taskId,
                folderId: input.folderId,
                paths: rows,
              })
              yield* recordSealed({
                copyId,
                sealedVersionId: sealed.ref.versionId,
                at,
              })
            }),
          )
          return rows.map((row) => row.path)
        }),
      ),
    ).pipe(
      Effect.mapError(
        failed(
          "What the Task changed without a checkout on another computer could not be taken up here.",
        ),
      ),
      Effect.withSpan("held_branch.take_up"),
    )

  const letGoOfHeldChanges = (input: {
    readonly taskId: string
    readonly folderId: string
  }) =>
    oneAtATime(
      input,
      Effect.gen(function* () {
        const branch = yield* branchOf(input.taskId, input.folderId)
        if (branch !== null) yield* letGoOfBranch(branch)
      }),
    ).pipe(
      Effect.mapError(
        failed(
          "What the Task changed without a checkout could not be let go of here.",
        ),
      ),
    )

  const advanceHeldPaths = (taskId: string) =>
    recorded(heldBranchesOf(taskId)).pipe(
      Effect.mapError(
        failed("The Task's changes without a checkout could not be read."),
      ),
      Effect.flatMap((branches) =>
        Effect.forEach(
          branches.filter(
            (branch) => branch.computerId === localComputer.computerId,
          ),
          (branch) =>
            oneAtATime(branch, advanceBranch(branch)).pipe(
              Effect.map((advanced) => ({
                folderId: branch.folderId,
                ...advanced,
              })),
            ),
        ),
      ),
    )

  return {
    ...scope,
    sealTaskCopies,
    versionOfBranch,
    heldFiles,
    originAt,
    originNow,
    recordRead,
    recordOwnRead,
    holdTaskFiles,
    advanceHeldPaths,
    heldClashes,
    heldLanded,
    heldCheckoutStart,
    heldCheckoutPlan,
    commitHeldPaths,
    restoreHeld,
    restoreHeldToVersion,
    takeUpHeldChanges,
    letGoOfHeldChanges,
  }
}
