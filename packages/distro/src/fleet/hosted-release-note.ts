import { createHash, createPublicKey, verify } from "node:crypto"
import { Data, Effect, FileSystem, Schema, Stream } from "effect"

export const HOSTED_RELEASE_NOTE_FORMAT = "outer-hosted-release.v1"

export const hostedReleaseNoteName = (channel: string) =>
  `hosted-${channel}.json`

export const hostedReleaseSignatureName = (channel: string) =>
  `${hostedReleaseNoteName(channel)}.sig`

const Sha256HexSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const ArchivePathSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u),
)
const CountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const HostedReleaseNoteSchema = Schema.Struct({
  format: Schema.Literal(HOSTED_RELEASE_NOTE_FORMAT),
  channel: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/u)),
  version: Schema.String.check(Schema.isMinLength(1)),
  peerProtocol: Schema.Struct({ oldest: CountSchema, newest: CountSchema }),
  targets: Schema.Record(
    Schema.String.check(Schema.isPattern(/^bun-linux-(?:arm64|x64)$/u)),
    Schema.Struct({
      archive: ArchivePathSchema,
      bytes: CountSchema,
      sha256: Sha256HexSchema,
    }),
  ),
})
export type HostedReleaseNote = Schema.Schema.Type<
  typeof HostedReleaseNoteSchema
>

export type HostedUpdateSettings = {
  readonly channel: string
  readonly releaseServer: string | null
  readonly signingKeys: ReadonlyArray<string>
}

export const HostedUpdateSettingsSchema = Schema.Struct({
  channel: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/u)),
  releaseServer: Schema.NullOr(Schema.String),
  signingKeys: Schema.Array(Schema.String.check(Schema.isMinLength(1))),
})

export class HostedReleaseRefused extends Data.TaggedError(
  "HostedReleaseRefused",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const refused = (message: string, cause?: unknown) =>
  new HostedReleaseRefused({
    message,
    ...(cause === undefined ? {} : { cause }),
  })

const decodeNote = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HostedReleaseNoteSchema),
  { onExcessProperty: "error" },
)

export const hostedSigningKeyId = (publicKeySpkiBase64: string) =>
  createHash("sha256")
    .update(Buffer.from(publicKeySpkiBase64, "base64"))
    .digest("hex")

const signedBy = (input: {
  readonly note: Uint8Array
  readonly signature: Uint8Array
  readonly key: string
}) =>
  Effect.try(() => {
    const publicKey = createPublicKey({
      key: Buffer.from(input.key, "base64"),
      format: "der",
      type: "spki",
    })
    return (
      publicKey.asymmetricKeyType === "ed25519" &&
      verify(null, input.note, publicKey, input.signature)
    )
  }).pipe(Effect.orElseSucceed(() => false))

export const verifyHostedReleaseNote = (input: {
  readonly note: Uint8Array
  readonly signature: Uint8Array
  readonly settings: HostedUpdateSettings
}) =>
  Effect.gen(function* () {
    if (input.settings.signingKeys.length === 0)
      return yield* refused(
        "This Gateway was built with no release-signing key, so it cannot check a release by itself.",
      )
    const signature = Buffer.from(
      new TextDecoder().decode(input.signature).trim(),
      "base64",
    )
    if (signature.byteLength !== 64)
      return yield* refused(
        "The release's signature is not an Ed25519 signature.",
      )
    let trusted = false
    for (const key of input.settings.signingKeys)
      if (yield* signedBy({ note: input.note, signature, key })) trusted = true
    if (!trusted)
      return yield* refused(
        "The release is not signed by the key this Gateway trusts; nothing was changed.",
      )
    const note = yield* decodeNote(new TextDecoder().decode(input.note)).pipe(
      Effect.mapError((cause) =>
        refused("The signed release note could not be read.", cause),
      ),
    )
    if (note.channel !== input.settings.channel)
      return yield* refused(
        `The release is for the ${note.channel} channel, and this Gateway follows ${input.settings.channel}.`,
      )
    return note
  })

export const hostedTargetOfThisComputer = () =>
  `bun-linux-${process.arch === "arm64" ? "arm64" : "x64"}`

export const hostedArchiveFor = (input: {
  readonly note: HostedReleaseNote
  readonly target: string
}) =>
  Effect.gen(function* () {
    const entry = input.note.targets[input.target]
    if (entry === undefined)
      return yield* refused(
        `Outer ${input.note.version} has no Gateway for ${input.target}.`,
      )
    return entry
  })

type HostedArchiveEntry = { readonly bytes: number; readonly sha256: string }

const archiveMatches = (input: {
  readonly bytes: number
  readonly digest: string
  readonly entry: HostedArchiveEntry
}) =>
  input.bytes !== input.entry.bytes
    ? Effect.fail(
        refused(
          "The downloaded Gateway is not the size its signed release names; nothing was changed.",
        ),
      )
    : input.digest !== input.entry.sha256
      ? Effect.fail(
          refused(
            "The downloaded Gateway does not match the digest its signed release names; nothing was changed.",
          ),
        )
      : Effect.void

export const checkHostedArchive = (input: {
  readonly archive: Uint8Array
  readonly entry: HostedArchiveEntry
}) =>
  archiveMatches({
    bytes: input.archive.byteLength,
    digest: createHash("sha256").update(input.archive).digest("hex"),
    entry: input.entry,
  })

export const checkHostedArchiveFile = (input: {
  readonly path: string
  readonly entry: HostedArchiveEntry
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const hash = createHash("sha256")
    let bytes = 0
    yield* fs.stream(input.path).pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          bytes += chunk.byteLength
          hash.update(chunk)
        }),
      ),
      Effect.mapError((cause) =>
        refused("The downloaded Gateway could not be read.", cause),
      ),
    )
    return yield* archiveMatches({
      bytes,
      digest: hash.digest("hex"),
      entry: input.entry,
    })
  })
