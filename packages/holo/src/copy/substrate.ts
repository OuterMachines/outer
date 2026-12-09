import { Context, Data, Effect, FileSystem, Path } from "effect"

type Platform = FileSystem.FileSystem | Path.Path

export type TaskCopyEntryKind = "link" | "file" | "directory" | "other"

export type TaskCopyEntry =
  | { readonly state: "missing" }
  | { readonly state: "file" | "directory"; readonly path: string }
  | {
      readonly state: "blocked"
      readonly path: string
      readonly by: Exclude<TaskCopyEntryKind, "directory">
    }

export class TaskCopyEntryError extends Data.TaggedError("TaskCopyEntryError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type CopyPath = { readonly root: string; readonly relative: string }

export type ClonedEntry = { readonly from: string; readonly to: string }

export type UncloneableTreeCopy = "copy" | "link"

export type CopySubstrateApi = {
  readonly accountDirectory: string
  readonly entry: (
    input: CopyPath,
  ) => Effect.Effect<TaskCopyEntry, TaskCopyEntryError>
  readonly readBytes: (
    input: CopyPath,
  ) => Effect.Effect<Uint8Array | null, TaskCopyEntryError>
  readonly remove: (
    input: CopyPath,
  ) => Effect.Effect<TaskCopyEntry, TaskCopyEntryError>
  readonly replaceFile: (
    input: CopyPath & {
      readonly bytes: Uint8Array
      readonly makeParents?: boolean
    },
  ) => Effect.Effect<void, TaskCopyEntryError>
  readonly cloneFiles: (
    entries: ReadonlyArray<ClonedEntry>,
  ) => Effect.Effect<void, Error, Platform>
  readonly cloneTree: (input: {
    readonly source: string
    readonly target: string
    readonly uncloneable: UncloneableTreeCopy
  }) => Effect.Effect<void, Error, Platform>
  readonly volumeCanClone: (
    folder: string,
  ) => Effect.Effect<boolean, never, Platform>
}

export class CopySubstrate extends Context.Service<
  CopySubstrate,
  CopySubstrateApi
>()("@outermachines/holo/CopySubstrate") {}

export const accountDirectory = CopySubstrate.use((substrate) =>
  Effect.succeed(substrate.accountDirectory),
)

export const taskCopyEntry = (input: CopyPath) =>
  CopySubstrate.use((substrate) => substrate.entry(input))

export const readTaskCopyBytes = (input: CopyPath) =>
  CopySubstrate.use((substrate) => substrate.readBytes(input))

export const removeTaskCopyEntry = (input: CopyPath) =>
  CopySubstrate.use((substrate) => substrate.remove(input))

export const replaceTaskCopyFile = (
  input: CopyPath & {
    readonly bytes: Uint8Array
    readonly makeParents?: boolean
  },
) => CopySubstrate.use((substrate) => substrate.replaceFile(input))

export const cloneFiles = (entries: ReadonlyArray<ClonedEntry>) =>
  CopySubstrate.use((substrate) => substrate.cloneFiles(entries))

export const cloneTree = (
  source: string,
  target: string,
  uncloneable: UncloneableTreeCopy = "copy",
) =>
  CopySubstrate.use((substrate) =>
    substrate.cloneTree({ source, target, uncloneable }),
  )

export const volumeCanClone = (folder: string) =>
  CopySubstrate.use((substrate) => substrate.volumeCanClone(folder))
