import {
  APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH,
  APP_UPLOAD_SCHEMA_VERSION,
  type AppUploadChunkInput,
  type AppUploadCompleteInput,
  type AppUploadReference,
  type AppUploadStatus,
} from "@outer/gate/contracts/apps"
import { Data, Duration, Effect, Result } from "effect"
import * as Base64 from "effect/encoding/Base64"

export const OUTER_UPLOAD_SENT_WHOLE_MAX_BYTES =
  APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH

const RETRIES_IN_A_ROW = 6
const FIRST_RETRY_MILLIS = 250
const LONGEST_RETRY_MILLIS = 8_000

export class OuterUploadIncomplete extends Data.TaggedError(
  "OuterUploadIncomplete",
)<{
  readonly message: string
}> {}

export type OuterChunkedUploadSource<E, R = never> = {
  readonly sizeBytes: number
  readonly read: (
    offset: number,
    length: number,
  ) => Effect.Effect<Uint8Array, E, R>
}

export type OuterChunkedUploadTransport<E, R = never> = {
  readonly start: Effect.Effect<AppUploadStatus, E, R>
  readonly status: Effect.Effect<AppUploadStatus, E, R>
  readonly append: (
    chunk: AppUploadChunkInput,
  ) => Effect.Effect<AppUploadStatus, E, R>
  readonly complete: (
    input: AppUploadCompleteInput,
  ) => Effect.Effect<AppUploadStatus, E, R>
  readonly retryable: (failure: E) => boolean
}

export type OuterUploadWholeDigest = {
  readonly update: (bytes: Uint8Array) => Effect.Effect<void>
  readonly finalize: Effect.Effect<string>
}

const retryDelay = (failures: number) =>
  Duration.millis(
    Math.min(FIRST_RETRY_MILLIS * 2 ** (failures - 1), LONGEST_RETRY_MILLIS),
  )

const retrying = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  retryable: (failure: E) => boolean,
) =>
  Effect.gen(function* () {
    let failures = 0
    for (;;) {
      const attempt = yield* Effect.result(effect)
      if (Result.isSuccess(attempt)) return attempt.success
      failures += 1
      if (!retryable(attempt.failure) || failures > RETRIES_IN_A_ROW)
        return yield* Effect.fail(attempt.failure)
      yield* Effect.sleep(retryDelay(failures))
    }
  })

export const sendUploadInChunks = <E, ES, R>(input: {
  readonly transport: OuterChunkedUploadTransport<E, R>
  readonly source: OuterChunkedUploadSource<ES, R>
  readonly chunkDigest?:
    | ((bytes: Uint8Array) => Effect.Effect<string | null>)
    | undefined
  readonly wholeDigest?: OuterUploadWholeDigest | undefined
  readonly encodeChunk?:
    | ((bytes: Uint8Array) => Effect.Effect<string>)
    | undefined
  readonly onProgress?:
    | ((receivedBytes: number, sizeBytes: number) => void)
    | undefined
}): Effect.Effect<AppUploadReference, E | ES | OuterUploadIncomplete, R> =>
  Effect.gen(function* () {
    const { transport, source } = input
    const retryable = transport.retryable
    let status = yield* retrying(transport.start, retryable)
    let hashedBytes = 0
    const hashTo = (offset: number) =>
      Effect.gen(function* () {
        const digest = input.wholeDigest
        if (digest === undefined) return
        while (hashedBytes < offset) {
          const length = Math.min(
            APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH,
            offset - hashedBytes,
          )
          yield* digest.update(yield* source.read(hashedBytes, length))
          hashedBytes += length
        }
      })
    let failures = 0
    while (
      status.state !== "completed" &&
      status.receivedBytes < source.sizeBytes
    ) {
      yield* hashTo(status.receivedBytes)
      const offset = status.receivedBytes
      const length = Math.min(
        APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH,
        source.sizeBytes - offset,
      )
      const bytes = yield* source.read(offset, length)
      if (bytes.byteLength !== length)
        return yield* new OuterUploadIncomplete({
          message: "The file changed while it was being sent.",
        })
      const chunkSha256 =
        input.chunkDigest === undefined ? null : yield* input.chunkDigest(bytes)
      const sent = yield* Effect.result(
        transport.append({
          schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
          chunkIndex: status.nextChunkIndex,
          offset,
          dataBase64:
            input.encodeChunk === undefined
              ? Base64.encode(bytes)
              : yield* input.encodeChunk(bytes),
          ...(chunkSha256 === null ? {} : { chunkSha256 }),
        }),
      )
      if (Result.isSuccess(sent)) {
        const nextStatus = sent.success
        if (
          nextStatus.state !== "completed" &&
          nextStatus.receivedBytes <= offset
        ) {
          return yield* new OuterUploadIncomplete({
            message: "The upload did not advance after sending a chunk.",
          })
        }
        if (input.wholeDigest !== undefined && hashedBytes === offset) {
          yield* input.wholeDigest.update(bytes)
          hashedBytes += bytes.byteLength
        }
        status = nextStatus
        failures = 0
        input.onProgress?.(status.receivedBytes, source.sizeBytes)
        continue
      }
      failures += 1
      if (!retryable(sent.failure) || failures > RETRIES_IN_A_ROW)
        return yield* Effect.fail(sent.failure)
      yield* Effect.sleep(retryDelay(failures))
      status = yield* retrying(transport.status, retryable)
    }
    if (status.state !== "completed") yield* hashTo(source.sizeBytes)
    const expected =
      input.wholeDigest !== undefined && hashedBytes === source.sizeBytes
        ? yield* input.wholeDigest.finalize
        : null
    const completed =
      status.state === "completed"
        ? status
        : yield* retrying(
            transport.complete({
              schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
              ...(expected === null ? {} : { expectedContentSha256: expected }),
            }),
            retryable,
          )
    if (completed.reference === undefined)
      return yield* new OuterUploadIncomplete({
        message: "The computer did not finish taking the file.",
      })
    return completed.reference
  })
