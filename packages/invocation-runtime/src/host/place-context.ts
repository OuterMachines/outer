import type { PlaceOperation } from "@outer/invocation-runtime-protocol/place"
import type { ExecutorPlaces } from "@outer/processor/executor"
import type { SandboxRunInput } from "@outer/services/sandbox"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { PLACE_FILES_AWAIT_CHECKOUT } from "@outer/gate/contracts/place-call"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, FileSystem, Option, Path, Result } from "effect"
import {
  PLACE_FOLDER_INSTRUCTIONS_READ_BYTES,
  placeFolderInstructionsTurnText,
  placeTaskFolderTurnText,
  rootInstructionsLabel,
  type PlaceFileStart,
} from "@outer/invocation-runtime/host/native-harness-runtime"
import {
  folderInstructionsFile,
  type FolderInstructionsFile,
} from "#runner-host/folder-instructions"
import * as Base64 from "effect/encoding/Base64"

export type PlaceContext = {
  readonly folder: () => Promise<string | undefined>
  readonly taskFolderText: () => Promise<string | undefined>
  readonly folderInstructions: () => Promise<string | undefined>
  readonly rootInstructions: (
    folderName: string,
  ) => Promise<FolderInstructionsFile | undefined>
  readonly messageFiles: (
    files: ReadonlyArray<{ readonly path: string }> | undefined,
    localFolder: string,
  ) => Promise<ReadonlyMap<string, PlacedMessageFile>>
  readonly warm: () => void
}

export const PLACE_SKILLS_DIRECTORY = `${MESSAGE_FILES_DIRECTORY}/skills`
const PLACE_OPEN_WAIT_MS = 100

export const PLACE_MESSAGE_FILES_INSTRUCTION = `Files sent or handed to this Task are in ${MESSAGE_FILES_DIRECTORY}/: task_files read reads them, checkout puts them where your tools work, and they never merge into the Space folder.`

export type PlacedMessageFile =
  | { readonly kind: "placed"; readonly path: string }
  | { readonly kind: "awaiting"; readonly place: string }
  | { readonly kind: "missing"; readonly place: string; readonly why: string }

export function messageFilePathsInPlace(
  text: string,
  placed: ReadonlyMap<string, PlacedMessageFile>,
) {
  return [...placed].reduce(
    (told, [path, inPlace]) =>
      told.replaceAll(
        ` at ${path}`,
        inPlace.kind === "placed"
          ? ` at ${inPlace.path}`
          : inPlace.kind === "awaiting"
            ? ` at ${path} among this Task's own files: task_files read looks at it now, and task_files checkout puts it in ${inPlace.place}`
            : ` at ${path}, which did not reach ${inPlace.place} with this message (${inPlace.why}), so it may be missing there`,
      ),
    text,
  )
}

type KnownPlaceFolder = {
  place: string
  folder: string | undefined
}

export function makePlaceContext(input: {
  readonly places: ExecutorPlaces
  readonly place: () => string
  readonly run: Pick<
    SandboxRunInput,
    "placeFolderExecutionDirectory" | "folderInstructionsMaxBytes"
  >
  readonly log: (message: string) => void
}): PlaceContext {
  const told = {
    folderExecutionDirectory: input.run.placeFolderExecutionDirectory,
    folderInstructionsMaxBytes: input.run.folderInstructionsMaxBytes,
  }
  const knownFor: KnownPlaceFolder = {
    place: input.place(),
    folder: undefined,
  }
  const folderDirectories = new Map<string, string>()
  const knownNow = () => {
    const place = input.place()
    if (place !== knownFor.place) {
      knownFor.place = place
      knownFor.folder = undefined
      folderDirectories.clear()
    }
    return knownFor.folder
  }
  const call = async (toolName: string, operation: PlaceOperation) => {
    const place = input.place()
    const answered = await input.places
      .call({
        placeId: place,
        toolCallId: `outer-context:${crypto.randomUUID()}`,
        toolName,
        operation,
        context: true,
      })
      .catch((cause: unknown) => {
        input.log(
          `${place} did not answer a call this Task's runner made for what its harness is told: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
        return undefined
      })
    if (answered !== undefined && !answered.ok && answered.code !== "failed")
      input.log(
        `${place} did not answer a call this Task's runner made for what its harness is told: ${answered.message}`,
      )
    return answered?.ok === true ? answered.answer : undefined
  }
  const bring = async (
    operation: PlaceOperation,
  ): Promise<
    | { readonly ok: true; readonly answer: { readonly kind: string } }
    | { readonly ok: false; readonly message: string }
  > => {
    const answered = await input.places
      .call({
        placeId: input.place(),
        toolCallId: `outer-context:${crypto.randomUUID()}`,
        toolName: "write",
        operation,
      })
      .catch((cause: unknown) => ({
        ok: false as const,
        message: cause instanceof Error ? cause.message : String(cause),
      }))
    return answered.ok
      ? { ok: true, answer: answered.answer }
      : { ok: false, message: answered.message }
  }
  const soon = <A>(waited: Promise<A>) =>
    Promise.race([
      waited,
      new Promise<undefined>((done) =>
        setTimeout(() => done(undefined), PLACE_OPEN_WAIT_MS),
      ),
    ])
  const folderPath = async () => {
    const known = knownNow()
    if (known !== undefined) return known
    const asked = knownFor.place
    const answer = await call("session", { kind: "session" })
    if (answer?.kind === "session" && knownNow() === undefined) {
      if (asked !== knownFor.place) return undefined
      knownFor.folder = answer.folder
      for (const folder of answer.folders ?? [])
        folderDirectories.set(folder.folderId, folder.folder)
    }
    return knownFor.folder
  }
  const read = async (path: string): Promise<PlaceFileStart | undefined> => {
    const answer = await call("read", {
      kind: "file.read",
      path,
      length: PLACE_FOLDER_INSTRUCTIONS_READ_BYTES,
    })
    if (answer?.kind !== "file.read") return undefined
    const bytes = Base64.decode(answer.content)
    return Result.isSuccess(bytes)
      ? {
          content: new TextDecoder().decode(bytes.success),
          size: answer.size,
        }
      : undefined
  }
  const messageFiles = async (
    files: ReadonlyArray<{ readonly path: string }> | undefined,
    localFolder: string,
  ) => {
    const placed = new Map<string, PlacedMessageFile>()
    if (files === undefined || files.length === 0) return placed
    const place = input.place()
    const placeFolder = knownNow() ?? (await soon(folderPath()))
    if (placeFolder === undefined) {
      void folderPath().then(() =>
        Promise.all(
          files.map((file) => bring({ kind: "file.message", path: file.path })),
        ),
      )
      for (const file of files)
        placed.set(file.path, {
          kind: "missing",
          place,
          why: "it was not open yet when this message was sent; the file is in this Task's files and reaches it once this Task checks out there",
        })
      return placed
    }
    for (const file of files) {
      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const target = path.join(placeFolder, file.path)
          const brought = yield* Effect.promise(() =>
            bring({ kind: "file.message", path: file.path }),
          )
          if (brought.ok && brought.answer.kind === "file.message")
            return { kind: "placed" as const, path: target }
          if (!brought.ok && brought.message === PLACE_FILES_AWAIT_CHECKOUT)
            return { kind: "awaiting" as const, place }
          const size = yield* fileSystem
            .stat(path.resolve(localFolder, file.path))
            .pipe(
              Effect.map((info) => Number(info.size)),
              Effect.option,
            )
          const there = yield* Effect.promise(() =>
            call("read", { kind: "file.stat", path: target }),
          )
          if (
            there?.kind === "file.stat" &&
            there.exists &&
            there.type === "file" &&
            Option.match(size, {
              onNone: () => true,
              onSome: (local) => there.size === local,
            })
          )
            return { kind: "placed" as const, path: target }
          return {
            kind: "missing" as const,
            place,
            why: brought.ok ? "it was not copied there" : brought.message,
          }
        }).pipe(
          Effect.orElseSucceed(() => ({
            kind: "missing" as const,
            place,
            why: "it could not be copied there",
          })),
          Effect.provide(BunFileSystem.layer),
          Effect.provide(BunPath.layer),
        ),
      )
      placed.set(file.path, outcome)
      if (outcome.kind === "missing")
        input.log(
          `${file.path} did not reach ${place}: ${outcome.why}. Its message says so.`,
        )
    }
    return placed
  }
  const directory = told.folderExecutionDirectory
  const primary =
    directory?.kind === "folder_workspace"
      ? directory.mounts.find(
          (mount) => mount.folderId === directory.primaryFolderId,
        )
      : undefined
  const readInPrimary = async (file: string) =>
    read(primary === undefined ? file : `${primary.folderName}/${file}`)
  const instructionsNow = () =>
    Effect.runPromise(
      placeFolderInstructionsTurnText({
        run: told,
        placeFolder: "",
        read: readInPrimary,
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.provide(BunPath.layer),
      ),
    )
  let warmed: Promise<string | undefined> | undefined
  return {
    folder: () => soon(folderPath()),
    messageFiles,
    rootInstructions: async (folderName) => {
      const label = rootInstructionsLabel(folderName)
      const found = await soon(read(label))
      return found === undefined
        ? undefined
        : folderInstructionsFile(label, found.content, found.size)
    },
    warm: () => {
      void folderPath()
      warmed = instructionsNow()
    },
    taskFolderText: async () => {
      const placeFolder = knownNow() ?? (await soon(folderPath()))
      return placeTaskFolderTurnText(
        told,
        placeFolder,
        input.place(),
        folderDirectories,
      )
    },
    folderInstructions: async () => {
      const asked = warmed ?? instructionsNow()
      const answered = await Promise.race([
        asked.then((text) => ({ text })),
        new Promise<undefined>((done) =>
          setTimeout(() => done(undefined), PLACE_OPEN_WAIT_MS),
        ),
      ])
      warmed = answered === undefined ? asked : undefined
      return answered?.text
    },
  }
}
