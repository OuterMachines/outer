import os from "node:os"
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from "node:crypto"
import { Config, Effect, FileSystem, Path, Schema } from "effect"
import {
  HOSTED_RELEASE_NOTE_FORMAT,
  HostedReleaseNoteSchema,
  hostedReleaseNoteName,
  hostedReleaseSignatureName,
  verifyHostedReleaseNote,
} from "#outer-hosted-release-note"
import {
  PEER_PROTOCOL_OLDEST,
  PEER_PROTOCOL_VERSION,
} from "#outer-peer-protocol"

export const LOCAL_HOSTED_UPDATE_CHANNEL = "local"
export const HOSTED_RELEASE_TARGETS = [
  "bun-linux-arm64",
  "bun-linux-x64",
] as const

const SIGNING_KEY_FOLDER = "outer-local-release-signing"
const SIGNING_KEY_FILE = "ed25519.pem"
const HOSTED_NOTE_PATTERN = /^hosted-[a-z][a-z0-9-]*\.json$/u

export const hostedArchiveFileName = (input: {
  readonly version: string
  readonly target: string
}) => `outer-hosted-gateway-${input.version}-${input.target}.tar.gz`

export const hostedReleaseNoteText = (input: {
  readonly channel: string
  readonly version: string
  readonly archiveDir: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const targets: Record<
      string,
      { archive: string; bytes: number; sha256: string }
    > = {}
    for (const target of HOSTED_RELEASE_TARGETS) {
      const archive = hostedArchiveFileName({ version: input.version, target })
      const file = path.join(input.archiveDir, archive)
      if (!(yield* fs.exists(file))) continue
      const bytes = yield* fs.readFile(file)
      targets[target] = {
        archive,
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }
    }
    if (Object.keys(targets).length === 0)
      return yield* Effect.fail(
        new Error(
          `${input.archiveDir} holds no hosted Gateway archive for ${input.version}.`,
        ),
      )
    const note = yield* Schema.decodeUnknownEffect(HostedReleaseNoteSchema)(
      {
        format: HOSTED_RELEASE_NOTE_FORMAT,
        channel: input.channel,
        version: input.version,
        peerProtocol: {
          oldest: PEER_PROTOCOL_OLDEST,
          newest: PEER_PROTOCOL_VERSION,
        },
        targets,
      },
      { onExcessProperty: "error" },
    )
    return `${JSON.stringify(note, null, 2)}\n`
  })

export const hostedReleaseNoteArchives = (releaseRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const named = new Set<string>()
    for (const name of yield* fs.readDirectory(releaseRoot)) {
      if (!HOSTED_NOTE_PATTERN.test(name)) continue
      const note = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(HostedReleaseNoteSchema),
      )(yield* fs.readFileString(path.join(releaseRoot, name)))
      for (const entry of Object.values(note.targets)) named.add(entry.archive)
    }
    return named
  })

const signingKeyFile = Effect.gen(function* () {
  const path = yield* Path.Path
  const configured = yield* Config.String(
    "OUTER_LOCAL_RELEASE_SIGNING_KEY",
  ).pipe(Config.option)
  if (configured._tag === "Some" && configured.value.trim())
    return path.resolve(configured.value.trim())
  const dataHome = yield* Config.String("XDG_DATA_HOME").pipe(Config.option)
  const dataBase =
    dataHome._tag === "Some" && path.isAbsolute(dataHome.value.trim())
      ? dataHome.value.trim()
      : path.join(os.homedir(), ".local", "share")
  return path.join(dataBase, SIGNING_KEY_FOLDER, SIGNING_KEY_FILE)
})

const publicKeySpkiBase64 = (privateKey: KeyObject) =>
  createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64")

export type LocalReleaseSigningKey = {
  readonly file: string
  readonly privateKey: KeyObject
  readonly publicKey: string
}

export const localReleaseSigningKey = (releaseRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = yield* signingKeyFile
    const canonicalOrNearest = (target: string) =>
      Effect.gen(function* () {
        let existing = path.resolve(target)
        const trailing: Array<string> = []
        while (!(yield* fs.exists(existing))) {
          const parent = path.dirname(existing)
          if (parent === existing) break
          trailing.unshift(path.basename(existing))
          existing = parent
        }
        const realExisting = yield* fs
          .realPath(existing)
          .pipe(Effect.orElseSucceed(() => existing))
        return path.join(realExisting, ...trailing)
      })
    const servedRoot = yield* canonicalOrNearest(releaseRoot)
    const canonicalFile = yield* canonicalOrNearest(file)
    const relative = path.relative(servedRoot, canonicalFile)
    const outside =
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    if (!outside)
      return yield* Effect.fail(
        new Error(
          `The release-signing key ${file} is inside the release root ${servedRoot}, which the release server serves; keep it elsewhere.`,
        ),
      )
    const folder = path.dirname(file)
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
    yield* fs.chmod(folder, 0o700)
    if (!(yield* fs.exists(file))) {
      const { privateKey } = generateKeyPairSync("ed25519")
      const created = yield* fs
        .writeFileString(
          file,
          privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
          { flag: "wx", mode: 0o600 },
        )
        .pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) =>
              error._tag === "PlatformError" &&
              error.reason._tag === "AlreadyExists",
            () => Effect.succeed(false),
          ),
        )
      if (created) {
        yield* Effect.log(`Created the local release-signing key at ${file}.`)
      }
    }
    yield* fs.chmod(file, 0o600)
    const pem = yield* fs.readFileString(file)
    const privateKey = yield* Effect.try({
      try: () => createPrivateKey(pem),
      catch: (cause) =>
        new Error(`The release-signing key ${file} could not be read.`, {
          cause,
        }),
    })
    if (privateKey.asymmetricKeyType !== "ed25519")
      return yield* Effect.fail(
        new Error(`The release-signing key ${file} is not an Ed25519 key.`),
      )
    return {
      file,
      privateKey,
      publicKey: publicKeySpkiBase64(privateKey),
    } satisfies LocalReleaseSigningKey
  })

const replaceFile = (input: {
  readonly folder: string
  readonly name: string
  readonly bytes: Uint8Array
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const staged = path.join(input.folder, `.${input.name}.partial`)
    yield* fs.writeFile(staged, input.bytes, { mode: 0o644 })
    yield* fs.rename(staged, path.join(input.folder, input.name))
  })

export const publishHostedReleaseNote = (input: {
  readonly releaseRoot: string
  readonly channel: string
  readonly noteText: string
  readonly signingKey: LocalReleaseSigningKey
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const note = new TextEncoder().encode(input.noteText)
    const signature = new TextEncoder().encode(
      `${sign(null, note, input.signingKey.privateKey).toString("base64")}\n`,
    )
    const verified = yield* verifyHostedReleaseNote({
      note,
      signature,
      settings: {
        channel: input.channel,
        releaseServer: null,
        signingKeys: [input.signingKey.publicKey],
      },
    })
    for (const entry of Object.values(verified.targets)) {
      const archive = path.join(input.releaseRoot, entry.archive)
      if (
        !(yield* fs.exists(archive)) ||
        (yield* fs.stat(archive)).size !== BigInt(entry.bytes)
      )
        return yield* Effect.fail(
          new Error(
            `${archive} is not the archive the hosted release note names.`,
          ),
        )
    }
    yield* replaceFile({
      folder: input.releaseRoot,
      name: hostedReleaseSignatureName(input.channel),
      bytes: signature,
    })
    yield* replaceFile({
      folder: input.releaseRoot,
      name: hostedReleaseNoteName(input.channel),
      bytes: note,
    })
    return verified
  })
