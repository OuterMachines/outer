import { homedir } from "node:os"
import { NetworkOptionError } from "@outer/services/network-option"
import { Config, Data, Effect, FileSystem, Option, Path } from "effect"
import {
  DEVICE_IDENTITIES_FOLDER,
  deviceIdentityFolder,
  deviceStateHome,
} from "#outer/network-options/device-identity-folder"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const RUNTIME_ROOT_NOTE = "runtime-root"
const PRIVATE_FILE = 0o600
const PRIVATE_FOLDER = 0o700

class FolderRefused extends Data.TaggedError("DeviceIdentityFolderRefused")<{
  readonly message: string
}> {}

class WriteFailed extends Data.TaggedError("DeviceIdentityWriteFailed")<{
  readonly message: string
}> {}

const identityError = (file: string, cause: unknown) =>
  new NetworkOptionError({
    code: "secret",
    message: `This computer's kept device identity at ${file} could not be used: ${messageFromUnknown(cause)}`,
  })

const configured = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) => value.trim()),
  )

const identityFolders = Effect.gen(function* () {
  const path = yield* Path.Path
  const roots = yield* resolveOuterRuntimeRoots
  const home = yield* configured("HOME")
  const stateHome = deviceStateHome({
    path,
    platform: process.platform,
    home: home === "" ? homedir() : home,
    xdgStateHome: yield* configured("XDG_STATE_HOME"),
  })
  const identitiesRoot = path.join(stateHome, DEVICE_IDENTITIES_FOLDER)
  return {
    runtimeRoot: roots.root,
    stateHome,
    identitiesRoot,
    folder: deviceIdentityFolder({
      path,
      identitiesRoot,
      runtimeRoot: roots.root,
    }),
  }
})

export const optionDeviceIdentity = (pluginId: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { runtimeRoot, stateHome, identitiesRoot, folder } =
      yield* identityFolders
    const file = path.join(folder, `network-option.${pluginId}`)
    const present = (target: string) =>
      fs.lstat(target).pipe(
        Effect.map(Option.some),
        Effect.catch((failure) =>
          failure.reason._tag === "NotFound"
            ? Effect.succeed(Option.none())
            : Effect.fail(failure),
        ),
      )
    const refused = (target: string, why: string) =>
      Effect.fail(
        new FolderRefused({
          message: `${target} ${why}, so Outer does not use it`,
        }),
      )
    const kindOf = (type: string) =>
      type === "SymbolicLink" ? "is a symbolic link" : "is not a folder"
    const checkedStateHome = present(stateHome).pipe(
      Effect.flatMap((info) =>
        Option.isSome(info) && info.value.type !== "Directory"
          ? refused(stateHome, kindOf(info.value.type))
          : Effect.succeed(Option.isSome(info)),
      ),
    )
    const checkedOwnFolder = (target: string) =>
      Effect.gen(function* () {
        const info = yield* present(target)
        if (Option.isNone(info)) return false
        if (info.value.type !== "Directory")
          return yield* refused(target, kindOf(info.value.type))
        const owner = Option.getOrUndefined(info.value.uid)
        if (owner !== undefined && owner !== process.getuid?.())
          return yield* refused(target, "belongs to another user")
        yield* fs.chmod(target, PRIVATE_FOLDER)
        return true
      })
    const foldersHeld = Effect.gen(function* () {
      if (!(yield* checkedStateHome)) return false
      if (!(yield* checkedOwnFolder(identitiesRoot))) return false
      return yield* checkedOwnFolder(folder)
    })
    const ownFolder = (target: string) =>
      Effect.gen(function* () {
        if (yield* checkedOwnFolder(target)) return
        yield* fs.makeDirectory(target, { mode: PRIVATE_FOLDER })
        yield* fs.chmod(target, PRIVATE_FOLDER)
      })
    const ownFolders = Effect.gen(function* () {
      if (!(yield* checkedStateHome))
        yield* fs.makeDirectory(stateHome, {
          recursive: true,
          mode: PRIVATE_FOLDER,
        })
      yield* ownFolder(identitiesRoot)
      yield* ownFolder(folder)
    })
    const replace = (target: string, value: string) =>
      Effect.gen(function* () {
        const partial = `${target}.partial`
        yield* fs.remove(partial, { force: true })
        yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* fs.open(partial, {
              flag: "wx",
              mode: PRIVATE_FILE,
            })
            yield* handle.writeAll(new TextEncoder().encode(value))
            yield* handle.sync
          }),
        ).pipe(
          Effect.catchDefect((defect) =>
            Effect.fail(
              new WriteFailed({
                message: `closing ${partial} failed: ${messageFromUnknown(defect)}`,
              }),
            ),
          ),
        )
        yield* fs.rename(partial, target)
      })
    return {
      location: file,
      read: Effect.gen(function* () {
        if (!(yield* foldersHeld)) return null
        const value = yield* fs.readFileString(file).pipe(
          Effect.map(Option.some),
          Effect.catch((failure) =>
            failure.reason._tag === "NotFound"
              ? Effect.succeed(Option.none<string>())
              : Effect.fail(failure),
          ),
        )
        const held = Option.getOrElse(value, () => "").trim()
        return held === "" ? null : held
      }).pipe(Effect.mapError((cause) => identityError(file, cause))),
      write: (value: string) =>
        Effect.gen(function* () {
          if (value.trim() === "") {
            if (yield* foldersHeld) yield* fs.remove(file, { force: true })
            return
          }
          yield* ownFolders
          yield* replace(
            path.join(folder, RUNTIME_ROOT_NOTE),
            `${runtimeRoot}\n`,
          )
          yield* replace(file, `${value.trim()}\n`)
        }).pipe(Effect.mapError((cause) => identityError(file, cause))),
    }
  })
