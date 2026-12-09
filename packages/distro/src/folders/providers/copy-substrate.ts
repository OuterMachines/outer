import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import {
  cloneFiles,
  cloneTree,
  volumeCanClone,
} from "@outer/services/clone-tree"
import {
  readTaskCopyBytes,
  removeTaskCopyEntry,
  replaceTaskCopyFile,
  taskCopyEntry,
} from "@outer/services/sandbox/task-copy-entry"
import {
  type CopySubstrateApi,
  TaskCopyEntryError,
} from "@outermachines/holo/copy/substrate"
import { Effect } from "effect"

const entryFailed = (cause: { readonly message: string }) =>
  new TaskCopyEntryError({ message: cause.message, cause })

const asError = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause))

export const outerCopySubstrate: CopySubstrateApi = {
  accountDirectory: ACCOUNT_COPY_DIRECTORY,
  entry: (input) => taskCopyEntry(input).pipe(Effect.mapError(entryFailed)),
  readBytes: (input) =>
    readTaskCopyBytes(input).pipe(Effect.mapError(entryFailed)),
  remove: (input) =>
    removeTaskCopyEntry(input).pipe(Effect.mapError(entryFailed)),
  replaceFile: (input) =>
    replaceTaskCopyFile(input).pipe(
      Effect.asVoid,
      Effect.mapError(entryFailed),
    ),
  cloneFiles: (entries) =>
    cloneFiles(entries).pipe(Effect.asVoid, Effect.mapError(asError)),
  cloneTree: (input) =>
    cloneTree(input.source, input.target, [], [], input.uncloneable).pipe(
      Effect.asVoid,
      Effect.mapError(asError),
    ),
  volumeCanClone: (folder) => volumeCanClone(folder),
}
