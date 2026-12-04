import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
  type Scope,
  Stream,
} from "effect"
import {
  StreamingHash,
  nodeStreamingHashLayer,
} from "@outer/services/streaming-hash"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

const ContentObjectRefSchema = Schema.Struct({
  contentAddress: ContentAddressSchema,
  mediaType: Schema.String.check(Schema.isMinLength(1)),
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
type ContentObjectRef = Schema.Schema.Type<typeof ContentObjectRefSchema>

export class ContentObjectError extends Data.TaggedError("ContentObjectError")<{
  readonly code: "invalid_address" | "missing" | "changed" | "storage_failure"
  readonly contentAddress?: string
  readonly message: string
  readonly cause?: unknown
}> {}

type StagedContentObject = ContentObjectRef & {
  readonly publish: Effect.Effect<void, ContentObjectError>
}

type ContentObjectsApi = {
  readonly putStream: <E, R>(input: {
    readonly mediaType: string
    readonly chunks: Stream.Stream<Uint8Array, E, R>
    readonly byteLength?: number
    readonly contentAddress?: string
  }) => Effect.Effect<ContentObjectRef, E | ContentObjectError, R>
  readonly stageStream: <E, R>(input: {
    readonly mediaType: string
    readonly chunks: Stream.Stream<Uint8Array, E, R>
    readonly byteLength?: number
  }) => Effect.Effect<
    StagedContentObject,
    E | ContentObjectError,
    R | Scope.Scope
  >
  readonly put: (input: {
    readonly mediaType: string
    readonly bytes: Uint8Array
  }) => Effect.Effect<ContentObjectRef, ContentObjectError, Crypto.Crypto>
  readonly read: (ref: {
    readonly contentAddress: string
    readonly byteLength?: number | undefined
    readonly maxByteLength?: number | undefined
  }) => Effect.Effect<Uint8Array, ContentObjectError, Crypto.Crypto>
  readonly stat: (
    contentAddress: string,
  ) => Effect.Effect<
    Option.Option<{ readonly byteLength: number }>,
    ContentObjectError
  >
  readonly file: (ref: {
    readonly contentAddress: string
    readonly byteLength?: number | undefined
  }) => Effect.Effect<string, ContentObjectError>
  readonly stream: (ref: {
    readonly contentAddress: string
    readonly byteLength?: number | undefined
  }) => Stream.Stream<Uint8Array, ContentObjectError>
  readonly streamRange: (ref: {
    readonly contentAddress: string
    readonly byteLength: number
    readonly offset: number
    readonly length: number
  }) => Stream.Stream<Uint8Array, ContentObjectError>
  readonly readRange: (ref: {
    readonly contentAddress: string
    readonly offset: number
    readonly maxBytes: number
  }) => Effect.Effect<
    { readonly bytes: Uint8Array; readonly totalBytes: number },
    ContentObjectError
  >
  readonly receiving: (
    contentAddress: string,
  ) => Effect.Effect<string, ContentObjectError>
  readonly adoptVerified: (input: {
    readonly path: string
    readonly mediaType: string
    readonly contentAddress: string
    readonly byteLength: number
  }) => Effect.Effect<ContentObjectRef, ContentObjectError>
  readonly has: (
    contentAddress: string,
  ) => Effect.Effect<boolean, ContentObjectError>
  readonly remove: (
    contentAddress: string,
  ) => Effect.Effect<void, ContentObjectError>
}

export class ContentObjects extends EffectContext.Service<
  ContentObjects,
  ContentObjectsApi
>()("@outer/distro/ContentObjects") {}

export function contentObjectKey(contentAddress: string) {
  const digest = contentAddress.slice("sha256:".length)
  return `${digest.slice(0, 2)}/${digest}`
}

function storageFailure(message: string, contentAddress?: string) {
  return (cause: unknown) =>
    new ContentObjectError({
      code: "storage_failure",
      message,
      cause,
      ...(contentAddress === undefined ? {} : { contentAddress }),
    })
}

function addressOf(bytes: Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest("SHA-256", new Uint8Array(bytes))
    return `sha256:${Hex.encode(digest)}`
  }).pipe(
    Effect.mapError(
      storageFailure("The content object's digest could not be computed."),
    ),
  )
}

const decodeAddress = Schema.decodeUnknownEffect(ContentAddressSchema)

const STREAM_CHUNK_BYTES = 1_048_576
const RECEIVING_KEPT_MILLIS = 24 * 60 * 60 * 1000

export const contentObjectsLayer = Layer.effect(
  ContentObjects,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const { dataRoot } = yield* resolveOuterRuntimeRoots
    const streamingHash = yield* StreamingHash
    const root = path.join(dataRoot, "content-objects")

    const objectPath = (contentAddress: string) =>
      decodeAddress(contentAddress).pipe(
        Effect.mapError(
          () =>
            new ContentObjectError({
              code: "invalid_address",
              contentAddress,
              message: "A content object is addressed by its SHA-256 digest.",
            }),
        ),
        Effect.map((address) => path.join(root, contentObjectKey(address))),
      )

    const staged = <E, R>(input: {
      readonly mediaType: string
      readonly chunks: Stream.Stream<Uint8Array, E, R>
      readonly byteLength?: number | undefined
      readonly contentAddress?: string | undefined
    }) =>
      Effect.gen(function* () {
        const storeFailure = storageFailure(
          "The content object could not be stored.",
        )
        yield* fileSystem
          .makeDirectory(root, { recursive: true })
          .pipe(Effect.mapError(storeFailure))
        const staging = yield* fileSystem
          .makeTempFileScoped({ directory: root, prefix: ".stage-" })
          .pipe(Effect.mapError(storeFailure))
        const written = yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fileSystem
              .open(staging, { flag: "w" })
              .pipe(Effect.mapError(storeFailure))
            const hash = yield* streamingHash.makeSha256.pipe(
              Effect.mapError(storeFailure),
            )
            let byteLength = 0
            yield* Stream.runForEach(input.chunks, (bytes) =>
              Effect.gen(function* () {
                byteLength += bytes.byteLength
                if (
                  input.byteLength !== undefined &&
                  byteLength > input.byteLength
                )
                  return yield* new ContentObjectError({
                    code: "changed",
                    message:
                      "The content stream exceeds its declared byte length.",
                  })
                yield* hash.update(bytes).pipe(Effect.mapError(storeFailure))
                yield* file.writeAll(bytes).pipe(Effect.mapError(storeFailure))
                return yield* Effect.void
              }),
            )
            const digest = yield* hash.finalize.pipe(
              Effect.mapError(storeFailure),
            )
            return {
              contentAddress: `sha256:${Hex.encode(digest)}`,
              byteLength,
            }
          }),
        )
        if (
          (input.byteLength !== undefined &&
            written.byteLength !== input.byteLength) ||
          (input.contentAddress !== undefined &&
            written.contentAddress !== input.contentAddress)
        )
          return yield* new ContentObjectError({
            code: "changed",
            contentAddress: written.contentAddress,
            message:
              "The content stream does not match its declared digest or byte length.",
          })
        const ref: ContentObjectRef = {
          contentAddress: written.contentAddress,
          mediaType: input.mediaType,
          byteLength: written.byteLength,
        }
        let published = false
        const publish = Effect.suspend(() =>
          published
            ? Effect.void
            : Effect.gen(function* () {
                const target = yield* objectPath(ref.contentAddress)
                yield* fileSystem
                  .makeDirectory(path.dirname(target), { recursive: true })
                  .pipe(Effect.mapError(storeFailure))
                yield* fileSystem
                  .rename(staging, target)
                  .pipe(Effect.mapError(storeFailure))
                published = true
              }),
        )
        return { ...ref, publish }
      })

    const putStream: ContentObjectsApi["putStream"] = (input) =>
      Effect.scoped(
        staged(input).pipe(
          Effect.tap((object) => object.publish),
          Effect.map(
            (object): ContentObjectRef => ({
              contentAddress: object.contentAddress,
              mediaType: object.mediaType,
              byteLength: object.byteLength,
            }),
          ),
        ),
      )

    const put: ContentObjectsApi["put"] = (input) =>
      putStream({
        mediaType: input.mediaType,
        chunks: Stream.succeed(input.bytes),
        byteLength: input.bytes.byteLength,
      })

    const heldFile = (ref: {
      readonly contentAddress: string
      readonly byteLength?: number | undefined
    }) =>
      Effect.gen(function* () {
        const target = yield* objectPath(ref.contentAddress)
        const info = yield* fileSystem.stat(target).pipe(Effect.option)
        if (Option.isNone(info) || info.value.type !== "File")
          return yield* new ContentObjectError({
            code: "missing",
            contentAddress: ref.contentAddress,
            message: "The content object is not held on this computer.",
          })
        const byteLength = Number(info.value.size)
        if (ref.byteLength !== undefined && byteLength !== ref.byteLength)
          return yield* new ContentObjectError({
            code: "changed",
            contentAddress: ref.contentAddress,
            message:
              "The stored content object does not have the byte length its reference names.",
          })
        return { path: target, byteLength }
      })

    const read: ContentObjectsApi["read"] = (ref) =>
      Effect.gen(function* () {
        const held = yield* heldFile(ref)
        if (
          ref.maxByteLength !== undefined &&
          held.byteLength > ref.maxByteLength
        )
          return yield* new ContentObjectError({
            code: "changed",
            contentAddress: ref.contentAddress,
            message:
              "The stored content object does not have the byte length its reference names.",
          })
        const bytes = yield* fileSystem
          .readFile(held.path)
          .pipe(
            Effect.mapError(
              storageFailure(
                "The content object could not be read.",
                ref.contentAddress,
              ),
            ),
          )
        if ((yield* addressOf(bytes)) !== ref.contentAddress)
          return yield* new ContentObjectError({
            code: "changed",
            contentAddress: ref.contentAddress,
            message: "The stored content object no longer matches its digest.",
          })
        return bytes
      })

    const stat: ContentObjectsApi["stat"] = (contentAddress) =>
      heldFile({ contentAddress }).pipe(
        Effect.map((held) => Option.some({ byteLength: held.byteLength })),
        Effect.catch((cause) =>
          cause.code === "missing"
            ? Effect.succeed(Option.none())
            : Effect.fail(cause),
        ),
      )

    const stream: ContentObjectsApi["stream"] = (ref) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const held = yield* heldFile(ref)
          const readFailure = storageFailure(
            "The content object could not be read.",
            ref.contentAddress,
          )
          const hash = yield* streamingHash.makeSha256.pipe(
            Effect.mapError(readFailure),
          )
          let byteLength = 0
          return fileSystem
            .stream(held.path, { chunkSize: STREAM_CHUNK_BYTES })
            .pipe(
              Stream.mapError(readFailure),
              Stream.tap((bytes) => {
                byteLength += bytes.byteLength
                return hash.update(bytes).pipe(Effect.mapError(readFailure))
              }),
              Stream.concat(
                Stream.fromEffectDrain(
                  Effect.gen(function* () {
                    const digest = yield* hash.finalize.pipe(
                      Effect.mapError(readFailure),
                    )
                    if (
                      byteLength !== held.byteLength ||
                      `sha256:${Hex.encode(digest)}` !== ref.contentAddress
                    )
                      return yield* new ContentObjectError({
                        code: "changed",
                        contentAddress: ref.contentAddress,
                        message:
                          "The stored content object no longer matches its digest.",
                      })
                    return yield* Effect.void
                  }),
                ),
              ),
            )
        }),
      )

    const streamRange: ContentObjectsApi["streamRange"] = (ref) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const held = yield* heldFile(ref)
          if (
            ref.offset < 0 ||
            ref.length < 0 ||
            ref.offset + ref.length > held.byteLength
          )
            return yield* new ContentObjectError({
              code: "changed",
              contentAddress: ref.contentAddress,
              message:
                "The requested range does not lie within the content object.",
            })
          return fileSystem
            .stream(held.path, {
              chunkSize: STREAM_CHUNK_BYTES,
              offset: ref.offset,
              bytesToRead: ref.length,
            })
            .pipe(
              Stream.mapError(
                storageFailure(
                  "The content object could not be read.",
                  ref.contentAddress,
                ),
              ),
            )
        }),
      )

    const readRange: ContentObjectsApi["readRange"] = (ref) =>
      Effect.scoped(
        Effect.gen(function* () {
          const held = yield* heldFile(ref)
          if (ref.offset > held.byteLength)
            return yield* new ContentObjectError({
              code: "changed",
              contentAddress: ref.contentAddress,
              message:
                "The requested range starts past the content object's end.",
            })
          const length = Math.min(
            Math.max(ref.maxBytes, 0),
            held.byteLength - ref.offset,
          )
          if (length === 0)
            return { bytes: new Uint8Array(0), totalBytes: held.byteLength }
          const readFailure = storageFailure(
            "The content object could not be read.",
            ref.contentAddress,
          )
          const file = yield* fileSystem
            .open(held.path, { flag: "r" })
            .pipe(Effect.mapError(readFailure))
          yield* file
            .seek(BigInt(ref.offset), "start")
            .pipe(Effect.mapError(readFailure))
          const bytes = new Uint8Array(length)
          let filled = 0
          while (filled < length) {
            const read = yield* file
              .readAlloc(length - filled)
              .pipe(Effect.mapError(readFailure))
            if (Option.isNone(read) || read.value.byteLength === 0)
              return yield* new ContentObjectError({
                code: "changed",
                contentAddress: ref.contentAddress,
                message:
                  "The stored content object ended before its byte length.",
              })
            bytes.set(read.value, filled)
            filled += read.value.byteLength
          }
          return { bytes, totalBytes: held.byteLength }
        }),
      )

    const receivingRoot = path.join(root, ".receiving")

    const receiving: ContentObjectsApi["receiving"] = (contentAddress) =>
      Effect.gen(function* () {
        const address = yield* decodeAddress(contentAddress).pipe(
          Effect.mapError(
            () =>
              new ContentObjectError({
                code: "invalid_address",
                contentAddress,
                message: "A content object is addressed by its SHA-256 digest.",
              }),
          ),
        )
        const failure = storageFailure(
          "The content object's arriving bytes could not be kept.",
          contentAddress,
        )
        yield* fileSystem
          .makeDirectory(receivingRoot, { recursive: true })
          .pipe(Effect.mapError(failure))
        const name = address.slice("sha256:".length)
        const now = yield* Clock.currentTimeMillis
        for (const other of yield* fileSystem
          .readDirectory(receivingRoot)
          .pipe(Effect.mapError(failure))) {
          if (other === name) continue
          const otherPath = path.join(receivingRoot, other)
          const info = yield* fileSystem.stat(otherPath).pipe(Effect.option)
          const changedAt = Option.flatMap(info, (held) => held.mtime)
          if (
            Option.isSome(changedAt) &&
            now - changedAt.value.getTime() > RECEIVING_KEPT_MILLIS
          )
            yield* fileSystem
              .remove(otherPath, { force: true })
              .pipe(Effect.ignore)
        }
        return path.join(receivingRoot, name)
      })

    const adoptVerified: ContentObjectsApi["adoptVerified"] = (input) =>
      Effect.gen(function* () {
        const failure = storageFailure(
          "The content object could not be stored.",
          input.contentAddress,
        )
        const target = yield* objectPath(input.contentAddress)
        const existing = yield* stat(input.contentAddress)
        if (
          Option.isSome(existing) &&
          existing.value.byteLength === input.byteLength
        ) {
          yield* fileSystem
            .remove(input.path, { force: true })
            .pipe(Effect.mapError(failure))
          return {
            contentAddress: input.contentAddress,
            mediaType: input.mediaType,
            byteLength: input.byteLength,
          }
        }
        yield* fileSystem
          .makeDirectory(path.dirname(target), { recursive: true })
          .pipe(Effect.mapError(failure))
        yield* fileSystem
          .rename(input.path, target)
          .pipe(Effect.mapError(failure))
        return {
          contentAddress: input.contentAddress,
          mediaType: input.mediaType,
          byteLength: input.byteLength,
        }
      })

    return ContentObjects.of({
      put,
      putStream,
      stageStream: staged,
      read,
      stat,
      file: (ref) => heldFile(ref).pipe(Effect.map((held) => held.path)),
      stream,
      streamRange,
      readRange,
      receiving,
      adoptVerified,
      has: (contentAddress) =>
        objectPath(contentAddress).pipe(
          Effect.flatMap((target) =>
            fileSystem
              .exists(target)
              .pipe(
                Effect.mapError(
                  storageFailure(
                    "The content object could not be inspected.",
                    contentAddress,
                  ),
                ),
              ),
          ),
        ),
      remove: (contentAddress) =>
        objectPath(contentAddress).pipe(
          Effect.flatMap((target) =>
            fileSystem
              .remove(target, { force: true })
              .pipe(
                Effect.mapError(
                  storageFailure(
                    "The content object could not be removed.",
                    contentAddress,
                  ),
                ),
              ),
          ),
        ),
    })
  }),
).pipe(
  Layer.provide(BunFileSystem.layer),
  Layer.provide(BunPath.layer),
  Layer.provide(nodeStreamingHashLayer),
)
