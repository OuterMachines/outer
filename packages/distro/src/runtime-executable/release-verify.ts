import { compareReleaseVersions } from "@outer/gate/contracts/computer-pairing"
import { Data, Effect, FileSystem, Path } from "effect"
import { embeddedHostedUpdateSettings } from "#outer/distribution/product-distribution"
import {
  decodeHostedGatewayTargetManifest,
  HOST_TARGET_MANIFEST,
  hostedGatewayTargetRosterHolds,
} from "#outer/fleet/hosted-gateway-target"
import {
  checkHostedArchiveFile,
  hostedArchiveFor,
  hostedTargetOfThisComputer,
  verifyHostedReleaseNote,
} from "#outer/fleet/hosted-release-note"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const REFUSED_EXIT_STATUS = 65
const USAGE_EXIT_STATUS = 64
const RELEASE_VERSION = /^[A-Za-z0-9.+-]+$/u
const TARGET_FILE_PATH = /^[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/u
const USAGE =
  "Use release-verify note --note <file> --signature <file> --archive <file>, or release-verify roster --unpacked <folder> --version <version>."

class ReleaseVerifyRefused extends Data.TaggedError("ReleaseVerifyRefused")<{
  readonly message: string
  readonly exitStatus: number
}> {}

const refused = (message: string) =>
  new ReleaseVerifyRefused({ message, exitStatus: REFUSED_EXIT_STATUS })

const usage = (message: string) =>
  new ReleaseVerifyRefused({
    message: `${message} ${USAGE}`,
    exitStatus: USAGE_EXIT_STATUS,
  })

const flagValues = (
  args: ReadonlyArray<string>,
  names: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const values = new Map<string, string>()
    for (let index = 0; index < args.length; index += 2) {
      const flag = args[index] ?? ""
      const value = args[index + 1]
      if (!names.includes(flag))
        return yield* usage(`release-verify does not take ${flag}.`)
      if (value === undefined || value === "")
        return yield* usage(`${flag} needs a value.`)
      if (values.has(flag)) return yield* usage(`${flag} is given twice.`)
      values.set(flag, value)
    }
    for (const name of names)
      if (!values.has(name)) return yield* usage(`${name} is required.`)
    return (name: string) => values.get(name) ?? ""
  })

const readBytes = (filePath: string, what: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs
      .readFile(filePath)
      .pipe(
        Effect.mapError(() =>
          refused(`The update's ${what} could not be read.`),
        ),
      )
  })

const verifiedNote = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const option = yield* flagValues(args, [
      "--note",
      "--signature",
      "--archive",
    ])
    const settings = embeddedHostedUpdateSettings()
    if (settings === null)
      return yield* refused(
        "This Gateway was built with no hosted update settings, so it cannot check a release by itself.",
      )
    const note = yield* verifyHostedReleaseNote({
      note: yield* readBytes(option("--note"), "release note"),
      signature: yield* readBytes(option("--signature"), "release signature"),
      settings,
    })
    if (!RELEASE_VERSION.test(note.version))
      return yield* refused(
        `The release version ${note.version} is not one this computer can install.`,
      )
    const running = currentRuntimeExecutableIdentity().releaseVersion
    if (compareReleaseVersions(note.version, running) <= 0)
      return yield* refused(
        `Outer ${note.version} is not newer than the ${running} this computer runs; nothing was changed.`,
      )
    const target = hostedTargetOfThisComputer()
    const entry = yield* hostedArchiveFor({ note, target })
    yield* checkHostedArchiveFile({ path: option("--archive"), entry })
    const name = `${target}-${note.version}`.replace(/[^A-Za-z0-9._-]/gu, "-")
    return `name=${name}\nversion=${note.version}\n`
  })

const sha256Hex = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const crypto = yield* Crypto.Crypto
  return Hex.encode(yield* crypto.digest("SHA-256", bytes))
})

const rosterLine = (input: {
  readonly sha256: string
  readonly mode: number
  readonly path: string
}) =>
  `${input.sha256} ${input.mode.toString(8).padStart(3, "0")} ${input.path}\n`

const verifiedRoster = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const option = yield* flagValues(args, ["--unpacked", "--version"])
    const version = option("--version")
    const path = yield* Path.Path
    const manifestBytes = yield* readBytes(
      path.join(option("--unpacked"), HOST_TARGET_MANIFEST),
      "host target manifest",
    )
    const manifest = yield* decodeHostedGatewayTargetManifest(
      new TextDecoder().decode(manifestBytes),
    ).pipe(
      Effect.mapError(() =>
        refused("The update's host target manifest could not be read."),
      ),
    )
    if (!(yield* hostedGatewayTargetRosterHolds(manifest)))
      return yield* refused(
        "The update's Gateway files do not match the roster of its host target manifest.",
      )
    if (manifest.releaseVersion !== version)
      return yield* refused(
        `The update's Gateway is ${manifest.releaseVersion}, and its signed release names ${version}.`,
      )
    const target = hostedTargetOfThisComputer()
    if (manifest.target !== target)
      return yield* refused(
        `The update's Gateway is for ${manifest.target}, and this computer runs ${target}.`,
      )
    const lines: Array<string> = []
    for (const file of manifest.files) {
      if (
        file.path === HOST_TARGET_MANIFEST ||
        !TARGET_FILE_PATH.test(file.path) ||
        file.path.split("/").some((part) => part === "." || part === "..")
      )
        return yield* refused(
          `The update's host target manifest names a file this computer will not install: ${file.path}.`,
        )
      if (file.mode > 0o777)
        return yield* refused(
          `The update's host target manifest names a mode this computer will not install for ${file.path}.`,
        )
      lines.push(
        rosterLine({
          sha256: file.sha256.slice("sha256:".length),
          mode: file.mode,
          path: file.path,
        }),
      )
    }
    lines.push(
      rosterLine({
        sha256: yield* sha256Hex(manifestBytes),
        mode: 0o644,
        path: HOST_TARGET_MANIFEST,
      }),
    )
    return lines.join("")
  })

export const runReleaseVerify = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [step, ...rest] = args
    const output =
      step === "note"
        ? yield* verifiedNote(rest)
        : step === "roster"
          ? yield* verifiedRoster(rest)
          : yield* usage(`release-verify has no step ${step ?? ""}.`)
    yield* Effect.sync(() => {
      process.stdout.write(output)
    })
  }).pipe(
    Effect.catch((failure) =>
      Effect.sync(() => {
        process.stderr.write(`${failure.message}\n`)
        process.exitCode =
          failure instanceof ReleaseVerifyRefused
            ? failure.exitStatus
            : REFUSED_EXIT_STATUS
      }),
    ),
  )
