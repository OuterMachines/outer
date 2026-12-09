import { tmpdir } from "node:os"
import { BunPath } from "@effect/platform-bun"
import { Context, Effect, FileSystem, Option, Path, Schema } from "effect"
import { removeSealedTree } from "#outer/folders/current-tree-files"

export const TestScratchRoot = Context.Reference<string>(
  "@outer/distro/testing/TestScratchRoot",
  {
    defaultValue: () => tmpdir(),
  },
)

export const testScratchParent = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.join(yield* TestScratchRoot, `outer-test-${process.pid}`)
})

export function makeTestScratchDirectory(options?: {
  readonly prefix?: string | undefined
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const parent = yield* testScratchParent
    yield* fs.makeDirectory(parent, { recursive: true })
    return yield* Effect.acquireRelease(
      fs.makeTempDirectory({
        directory: parent,
        prefix: options?.prefix ?? "scratch-",
      }),
      (directory) =>
        removeSealedTree(directory).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.orDie,
        ),
    )
  }).pipe(Effect.provide(BunPath.layer))
}

const errorCode = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.String }),
)

const processIsRunning = (pid: number) =>
  Effect.try({
    try: () => {
      process.kill(pid, 0)
      return true
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed(
        !Option.exists(errorCode(cause), (error) => error.code === "ESRCH"),
      ),
    ),
  )

export const removeDeadTestScratchParents = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* TestScratchRoot
  const entries = yield* fs.readDirectory(root)
  for (const entry of entries) {
    const match = /^outer-test-([1-9]\d*)$/u.exec(entry)
    if (match === null) continue
    const pid = Number(match[1])
    if (
      !Number.isSafeInteger(pid) ||
      pid > 2_147_483_647 ||
      (yield* processIsRunning(pid))
    )
      continue
    const target = path.join(root, entry)
    if (Option.isSome(yield* fs.readLink(target).pipe(Effect.option))) continue
    const info = yield* fs.stat(target).pipe(Effect.option)
    if (Option.isSome(info) && info.value.type === "Directory")
      yield* removeSealedTree(target)
  }
}).pipe(Effect.provide(BunPath.layer))
