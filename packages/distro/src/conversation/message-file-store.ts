import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  type Scope,
  Stream,
} from "effect"
import {
  ContentObjectError,
  ContentObjects,
} from "#outer/content-objects/content-objects"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const MAX_MESSAGE_FILE_BYTES = 256 * 1024 * 1024

export class MessageFileStoreError extends Data.TaggedError(
  "MessageFileStoreError",
)<{
  readonly code: "missing" | "storage_failure" | "digest_mismatch"
  readonly sha256?: string
  readonly message: string
  readonly cause?: unknown
}> {}

export type StagedMessageFile = {
  readonly sha256: string
  readonly sizeBytes: number
  readonly publish: Effect.Effect<void, MessageFileStoreError>
}

export type MessageFileStoreApi = {
  readonly put: (input: {
    readonly mediaType: string
    readonly bytes: Uint8Array
    readonly sha256?: string | undefined
  }) => Effect.Effect<
    { readonly sha256: string; readonly sizeBytes: number },
    MessageFileStoreError
  >
  readonly stageStream: <E, R>(input: {
    readonly mediaType: string
    readonly chunks: Stream.Stream<Uint8Array, E, R>
    readonly sizeBytes: number
  }) => Effect.Effect<
    StagedMessageFile,
    E | MessageFileStoreError,
    R | Scope.Scope
  >
  readonly read: (file: {
    readonly sha256: string
    readonly mediaType: string
  }) => Effect.Effect<Uint8Array, MessageFileStoreError>
  readonly held: (file: {
    readonly sha256: string
    readonly mediaType: string
  }) => Effect.Effect<Option.Option<Uint8Array>>
  readonly has: (file: {
    readonly sha256: string
    readonly sizeBytes: number
  }) => Effect.Effect<boolean>
  readonly sizeOf: (sha256: string) => Effect.Effect<Option.Option<number>>
  readonly file: (file: {
    readonly sha256: string
    readonly sizeBytes: number
  }) => Effect.Effect<Option.Option<string>>
  readonly stream: (file: {
    readonly sha256: string
    readonly sizeBytes: number
  }) => Stream.Stream<Uint8Array, MessageFileStoreError>
  readonly streamRange: (
    file: { readonly sha256: string; readonly sizeBytes: number },
    range: { readonly offset: number; readonly length: number },
  ) => Stream.Stream<Uint8Array, MessageFileStoreError>
}

export class MessageFileStore extends Context.Service<
  MessageFileStore,
  MessageFileStoreApi
>()("@outer/distro/MessageFileStore") {}

export const messageFileStoreLayer = Layer.effect(
  MessageFileStore,
  Effect.gen(function* () {
    const objects = yield* ContentObjects
    const crypto = yield* Crypto.Crypto

    const storageFailure = (cause: unknown) =>
      new MessageFileStoreError({
        code: "storage_failure",
        message: "A message's file could not be stored.",
        cause,
      })

    const put: MessageFileStoreApi["put"] = (input) =>
      Effect.gen(function* () {
        if (input.sha256 !== undefined) {
          const digest = yield* crypto
            .digest("SHA-256", new Uint8Array(input.bytes))
            .pipe(Effect.mapError(storageFailure))
          if (`sha256:${Hex.encode(digest)}` !== input.sha256)
            return yield* new MessageFileStoreError({
              code: "digest_mismatch",
              sha256: input.sha256,
              message:
                "The bytes do not match the file's digest, so they were not stored.",
            })
        }
        const stored = yield* objects
          .put({ mediaType: input.mediaType, bytes: input.bytes })
          .pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(storageFailure),
          )
        return { sha256: stored.contentAddress, sizeBytes: stored.byteLength }
      })

    const stageStream: MessageFileStoreApi["stageStream"] = (input) => {
      if (input.sizeBytes > MAX_MESSAGE_FILE_BYTES) {
        return Effect.fail(
          new MessageFileStoreError({
            code: "storage_failure",
            message: `Message file size (${input.sizeBytes} bytes) exceeds the ${MAX_MESSAGE_FILE_BYTES}-byte limit.`,
          }),
        )
      }
      let streamedBytes = 0
      const boundedChunks = input.chunks.pipe(
        Stream.mapEffect((chunk) => {
          streamedBytes += chunk.byteLength
          if (streamedBytes > MAX_MESSAGE_FILE_BYTES) {
            return Effect.fail(
              new MessageFileStoreError({
                code: "storage_failure",
                message: `Message file stream exceeds the ${MAX_MESSAGE_FILE_BYTES}-byte limit.`,
              }),
            )
          }
          return Effect.succeed(chunk)
        }),
      )
      return objects
        .stageStream({
          mediaType: input.mediaType,
          chunks: boundedChunks,
          byteLength: input.sizeBytes,
        })
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof ContentObjectError ? storageFailure(cause) : cause,
          ),
          Effect.map((staged) => ({
            sha256: staged.contentAddress,
            sizeBytes: staged.byteLength,
            publish: staged.publish.pipe(Effect.mapError(storageFailure)),
          })),
        )
    }

    const read: MessageFileStoreApi["read"] = (file) =>
      objects.read({ contentAddress: file.sha256 }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(
          (cause) =>
            new MessageFileStoreError({
              code: "missing",
              sha256: file.sha256,
              message:
                "The file's bytes are not held on this computer, or no longer match their digest.",
              cause,
            }),
        ),
      )

    const file: MessageFileStoreApi["file"] = (held) =>
      objects
        .file({ contentAddress: held.sha256, byteLength: held.sizeBytes })
        .pipe(Effect.option)

    const unreadable = (sha256: string) => (cause: ContentObjectError) =>
      new MessageFileStoreError({
        code: cause.code === "missing" ? "missing" : "digest_mismatch",
        sha256,
        message:
          "The file's bytes are not held on this computer, or no longer match their digest.",
        cause,
      })

    return MessageFileStore.of({
      put,
      stageStream,
      read,
      held: (held) => read(held).pipe(Effect.option),
      has: (held) => file(held).pipe(Effect.map(Option.isSome)),
      sizeOf: (sha256) =>
        objects.stat(sha256).pipe(
          Effect.map(Option.map((held) => held.byteLength)),
          Effect.orElseSucceed(() => Option.none<number>()),
        ),
      file,
      stream: (held) =>
        objects
          .stream({ contentAddress: held.sha256, byteLength: held.sizeBytes })
          .pipe(Stream.mapError(unreadable(held.sha256))),
      streamRange: (held, range) =>
        objects
          .streamRange({
            contentAddress: held.sha256,
            byteLength: held.sizeBytes,
            offset: range.offset,
            length: range.length,
          })
          .pipe(Stream.mapError(unreadable(held.sha256))),
    })
  }),
)
