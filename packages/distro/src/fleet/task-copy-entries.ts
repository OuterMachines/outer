import type { TaskCopyCarriedEntry } from "@outer/gate/contracts/harness-session-peer"
import { Effect, FileSystem, Option, Path } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { platform } from "#outer/fleet/harness-carry-platform"

export type TaskCopyEntryOnDisk = TaskCopyCarriedEntry & {
  readonly full: string
}

const TASK_COPY_ENTRY_CONCURRENCY = 16

export function taskCopyEntriesAt(root: string, paths: ReadonlyArray<string>) {
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const found = yield* Effect.forEach(
        [...new Set(paths)],
        (inside) =>
          Effect.gen(function* () {
            const full = path.join(root, inside)
            const target = yield* fileSystem.readLink(full).pipe(Effect.option)
            if (Option.isSome(target))
              return Option.some<TaskCopyEntryOnDisk>({
                kind: "symlink",
                path: inside,
                target: target.value,
                full,
              })
            const info = yield* fileSystem.stat(full).pipe(Effect.option)
            if (Option.isNone(info)) return Option.none<TaskCopyEntryOnDisk>()
            if (info.value.type === "Directory")
              return Option.some<TaskCopyEntryOnDisk>({
                kind: "directory",
                path: inside,
                full,
              })
            if (info.value.type !== "File")
              return Option.none<TaskCopyEntryOnDisk>()
            return Option.some<TaskCopyEntryOnDisk>({
              kind: "file",
              path: inside,
              mode: info.value.mode & 0o7777,
              byteLength: Number(info.value.size),
              contentDigest: yield* sha256Hex([
                yield* fileSystem.readFile(full),
              ]),
              full,
            })
          }),
        { concurrency: TASK_COPY_ENTRY_CONCURRENCY },
      )
      return found.flatMap(Option.toArray)
    }),
  )
}
