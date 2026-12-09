import {
  RUNNER_ATTACHED_FILES_DIRECTORY,
  RUNNER_FILE_ABSENT,
  RUNNER_FILE_CHUNK_BYTES,
  RUNNER_FILE_NOT_ORDINARY,
  type RunnerWorkspaceFileAnswer,
  type RunnerWorkspaceFileOperation,
  type RunnerWorkspaceFilePage,
} from "@outer/invocation-runtime-protocol"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { ownFilesFolderNow } from "@outer/invocation-runtime/host/tool-files"
import {
  placeTaskCopyFileFrom,
  readTaskCopyChunk,
  taskCopyEntry,
  taskCopyFileSha256,
} from "@outer/services/sandbox/task-copy-entry"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as Base64 from "effect/encoding/Base64"

type IncomingFile = {
  readonly path: string
  readonly sizeBytes: number
  readonly staging: string
  readonly file: string
  nextOffset: number
}

type RunnerFileTransfer = Extract<
  RunnerWorkspaceFileOperation,
  { readonly action: "read" | "write" }
>

type IncomingPart = Extract<RunnerFileTransfer, { readonly action: "write" }>

type OutgoingPart = Extract<RunnerFileTransfer, { readonly action: "read" }>

const stagingFileSystem = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

const refused = (message: string) => ({ kind: "refused" as const, message })

export function runnerAttachedFolder(processorDirectory: string) {
  return `${processorDirectory}/attached`
}

function attachedAt(root: string, relative: string) {
  return FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.makeDirectory(root, { recursive: true }),
    ),
    Effect.as({ root, relative }),
  )
}

export function runnerWorkspaceFiles(folders: {
  readonly root: string
  readonly taskFolder?: string | undefined
  readonly ownFiles?: string | undefined
  readonly attached?: string | undefined
}) {
  const { root } = folders
  const incoming = new Map<string, IncomingFile>()
  const placed = (relative: string) =>
    folders.attached !== undefined &&
    relative.startsWith(`${RUNNER_ATTACHED_FILES_DIRECTORY}/`)
      ? attachedAt(
          folders.attached,
          relative.slice(RUNNER_ATTACHED_FILES_DIRECTORY.length + 1),
        )
      : relative.startsWith(`${MESSAGE_FILES_DIRECTORY}/`)
        ? ownFilesFolderNow({
            taskFolder: folders.taskFolder,
            ownFiles: folders.ownFiles,
          }).pipe(
            Effect.map((own) =>
              own === undefined
                ? { root, relative }
                : {
                    root: own.folder,
                    relative: relative.slice(
                      MESSAGE_FILES_DIRECTORY.length + 1,
                    ),
                  },
            ),
          )
        : Effect.succeed({ root, relative })

  const drop = (transferId: string) =>
    Effect.gen(function* () {
      const held = incoming.get(transferId)
      if (held === undefined) return
      incoming.delete(transferId)
      yield* (yield* FileSystem)
        .remove(held.staging, { recursive: true, force: true })
        .pipe(Effect.ignore)
    })

  const continues = (part: IncomingPart, bytes: Uint8Array) => {
    const held = incoming.get(part.transferId)
    return (
      (held === undefined
        ? part.offset === 0
        : held.path === part.path &&
          held.sizeBytes === part.sizeBytes &&
          held.nextOffset === part.offset) &&
      bytes.length <= RUNNER_FILE_CHUNK_BYTES &&
      bytes.length + part.offset <= part.sizeBytes &&
      (bytes.length > 0 || part.sizeBytes === 0)
    )
  }

  const opened = (part: IncomingPart) =>
    Effect.gen(function* () {
      const prior = incoming.get(part.transferId)
      if (prior !== undefined) return prior
      const staging = yield* (yield* FileSystem).makeTempDirectory({
        prefix: "outer-incoming-",
      })
      const held: IncomingFile = {
        path: part.path,
        sizeBytes: part.sizeBytes,
        staging,
        file: (yield* Path).join(staging, "file"),
        nextOffset: 0,
      }
      incoming.set(part.transferId, held)
      return held
    })

  const alreadyHeld = (part: IncomingPart) =>
    part.offset !== 0 ||
    part.sha256 === undefined ||
    incoming.has(part.transferId)
      ? Effect.succeed(false)
      : placed(part.path).pipe(
          Effect.flatMap((at) =>
            taskCopyFileSha256({ ...at, sizeBytes: part.sizeBytes }),
          ),
          Effect.map((held) => held === part.sha256),
          Effect.orElseSucceed(() => false),
        )

  const take = (part: IncomingPart) =>
    Effect.gen(function* () {
      if (
        !part.path.startsWith(`${MESSAGE_FILES_DIRECTORY}/`) &&
        !part.path.startsWith(`${RUNNER_ATTACHED_FILES_DIRECTORY}/`)
      )
        return refused("Incoming message files belong under .outer/files/.")
      if (yield* alreadyHeld(part))
        return {
          kind: "written" as const,
          nextOffset: part.sizeBytes,
          complete: true,
        }
      const bytes = yield* Effect.fromResult(Base64.decode(part.data))
      if (!continues(part, bytes)) {
        yield* drop(part.transferId)
        return refused(
          "The incoming message file does not continue its admitted transfer.",
        )
      }
      const fileSystem = yield* FileSystem
      const held = yield* opened(part)
      yield* fileSystem.writeFile(held.file, bytes, {
        flag: held.nextOffset === 0 ? "wx" : "a",
        mode: 0o600,
      })
      held.nextOffset += bytes.length
      const complete = held.nextOffset === held.sizeBytes
      if (complete) {
        const staged = Number((yield* fileSystem.stat(held.file)).size)
        if (staged !== held.sizeBytes)
          return yield* Effect.fail(
            new Error(
              `The incoming message file holds ${String(staged)} of its ${String(held.sizeBytes)} bytes.`,
            ),
          )
        yield* placeTaskCopyFileFrom({
          ...(yield* placed(held.path)),
          source: held.file,
          sizeBytes: held.sizeBytes,
          moving: true,
        })
        yield* drop(part.transferId)
      }
      return { kind: "written" as const, nextOffset: held.nextOffset, complete }
    }).pipe(
      Effect.catch((cause) =>
        drop(part.transferId).pipe(Effect.as(refused(cause.message))),
      ),
    )

  const beneath = (folder: string, path: Path, named: string) => {
    const relative = path.relative(folder, named)
    return relative.length === 0 ||
      relative === ".." ||
      relative.startsWith("../") ||
      path.isAbsolute(relative)
      ? null
      : relative
  }

  const give = (part: OutgoingPart) =>
    Effect.gen(function* () {
      const chunkIn = (folder: string, relative: string) =>
        readTaskCopyChunk({
          root: folder,
          relative,
          offset: part.offset,
          length: RUNNER_FILE_CHUNK_BYTES,
        })
      const path = yield* Path
      const inOwnFiles =
        part.path.startsWith("/") && folders.ownFiles !== undefined
          ? beneath(folders.ownFiles, path, part.path)
          : null
      const inRoot = part.path.startsWith("/")
        ? beneath(root, path, part.path)
        : part.path
      if (inRoot === null && inOwnFiles === null)
        return refused(
          `${part.path} is not in this Task's folder, so it is not read.`,
        )
      const at =
        inOwnFiles !== null && folders.ownFiles !== undefined
          ? { root: folders.ownFiles, relative: inOwnFiles }
          : yield* placed(inRoot ?? "")
      const entry = yield* taskCopyEntry(at)
      if (entry.state === "missing") return refused(RUNNER_FILE_ABSENT)
      if (entry.state !== "file") return refused(RUNNER_FILE_NOT_ORDINARY)
      const held = yield* chunkIn(at.root, at.relative)
      if (held === null || part.offset > held.sizeBytes)
        return refused(RUNNER_FILE_NOT_ORDINARY)
      return {
        kind: "read",
        byteLength: held.bytes.byteLength,
        offset: part.offset,
        sizeBytes: held.sizeBytes,
        revision: held.revision,
        bytes: held.bytes,
      } satisfies RunnerWorkspaceFilePage
    }).pipe(Effect.catch((cause) => Effect.succeed(refused(cause.message))))

  return {
    transfer: (
      operation: RunnerFileTransfer,
    ): Effect.Effect<RunnerWorkspaceFileAnswer> =>
      Effect.suspend(
        (): Effect.Effect<
          RunnerWorkspaceFileAnswer,
          never,
          FileSystem | Path
        > => (operation.action === "read" ? give(operation) : take(operation)),
      ).pipe(Effect.provide(stagingFileSystem)),
    release: Effect.suspend(() =>
      Effect.forEach([...incoming.keys()], drop, { discard: true }),
    ).pipe(Effect.provide(stagingFileSystem)),
  }
}
