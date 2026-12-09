import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"

const SESSIONS_FOLDER = "harness-sessions"

export const carryFoldersRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  const roots = yield* resolveOuterRuntimeRoots
  return path.join(roots.dataRoot, SESSIONS_FOLDER)
})

export const carryFolderOf = (taskId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const roots = yield* resolveOuterRuntimeRoots
    return path.join(
      roots.dataRoot,
      SESSIONS_FOLDER,
      yield* sha256Hex([taskId]),
    )
  })

export const carryFileOf = (taskId: string, name: string) =>
  Effect.gen(function* () {
    return (yield* Path.Path).join(yield* carryFolderOf(taskId), name)
  })

export const readJson = <A>(file: string, schema: Schema.Codec<A, string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    if (!(yield* fileSystem.exists(file))) return Option.none<A>()
    return Schema.decodeUnknownOption(schema)(
      yield* fileSystem.readFileString(file),
    )
  })

export const writeAtomically = (file: string, text: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
    const staged = `${file}.${yield* (yield* Crypto.Crypto).randomUUIDv4}`
    yield* fileSystem.writeFileString(staged, text)
    yield* fileSystem.rename(staged, file)
  })
