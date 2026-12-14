import {
  type VolumeInput,
  type VolumeManifest,
  type VolumeResult,
} from "@outer/gate/contracts/volume"
import { SpaceResourceFailureSchema } from "@outer/gate/contracts/space-resources"
import type { ResolvedFolderFile } from "@outer/gate/contracts/space-resources"
import {
  byteCount,
  chunkCount,
  manifestDigest,
  openChunkStore,
  verifyPiece,
  wireByteCount,
  VolumeError,
  type VerifiedPiece,
} from "@outermachines/volume"
import { Crypto } from "@outer/utils/crypto"
import { Clock, Effect, FileSystem, Schema, Stream } from "effect"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import type { HttpServerRequest } from "effect/http"

const isFolderFailure = Schema.is(SpaceResourceFailureSchema)
const reads = new Set([
  "describe",
  "list",
  "resolve",
  "manifest",
  "piece",
  "read",
])

export function reconnectFolderRead<A, E, R>(
  action: Schema.Json | undefined,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  if (typeof action !== "string" || !reads.has(action)) return request
  return Effect.gen(function* () {
    let deadline: number | undefined
    let result = yield* request
    for (const pause of [125, 250, 500, 1000, 1500, 1500]) {
      if (
        !isFolderFailure(result) ||
        result.code !== "unavailable" ||
        result.next !== "wait" ||
        result.missingRequirement !== undefined
      )
        break
      const now = yield* Clock.currentTimeMillis
      deadline ??= now + 5000
      const delay = Math.max(pause, result.retryAfterMs ?? 0)
      if (now + delay > deadline) break
      yield* Effect.sleep(delay)
      result = yield* request
    }
    return result
  })
}

export type EditVolume<R> = (
  body: VolumeInput,
) => Effect.Effect<VolumeResult, number, R>
export const editIdentity = Crypto.pipe(
  Effect.flatMap((crypto) => crypto.randomBytes(32)),
  Effect.map((bytes) => "sha256:" + Hex.encode(bytes)),
)
export function receiveUpload(
  request: HttpServerRequest.HttpServerRequest,
  commitId: string,
  directory: string,
) {
  return Effect.gen(function* () {
    const expected = request.headers["content-length"]
    if (!expected || !/^\d+$/u.test(expected)) return yield* Effect.fail(411)
    if (request.headers["content-range"] || request.headers["content-encoding"])
      return yield* Effect.fail(400)
    const length = BigInt(expected)
    const fs = yield* FileSystem.FileSystem
    const work = yield* fs
      .makeTempDirectoryScoped({ directory, prefix: "volume-upload-" })
      .pipe(Effect.mapError(() => 507))
    const objects = yield* openChunkStore(yield* fs.realPath(work))
    const stream = request.stream.pipe(
      Stream.timeoutOrElse({
        duration: "120 seconds",
        orElse: () => Stream.fail(408),
      }),
    )
    const entry = yield* objects
      .capture(commitId, stream, wireByteCount(length))
      .pipe(
        Effect.mapError((error) =>
          error instanceof VolumeError
            ? error.code === "quota"
              ? 400
              : 507
            : error,
        ),
      )
    if (byteCount(entry.bytes) !== length) return yield* Effect.fail(400)
    const manifest = yield* objects.manifest(entry)
    return {
      manifest,
      piece: (index: number) =>
        objects
          .verified(entry, manifest, index)
          .pipe(Effect.mapError(() => 507)),
    }
  })
}

export function moveUpload<R>(call: EditVolume<R>, pin: ResolvedFolderFile) {
  return Effect.gen(function* () {
    if (
      pin.integrity.kind !== "verified_ranges" ||
      pin.file.revision.mode !== "volume"
    )
      return yield* Effect.fail(409)
    const { revision } = pin.file.revision
    const response = yield* call({ action: "manifest", protocol: 1, revision })
    if (
      !("manifest" in response) ||
      response.manifest.bytes !== pin.bytes ||
      manifestDigest(response.manifest) !== pin.integrity.manifestDigest
    )
      return yield* Effect.fail(502)
    const piece = (index: number) =>
      Effect.gen(function* () {
        const part = yield* call({
          action: "read",
          protocol: 1,
          revision,
          index,
        })
        if (!("kind" in part) || part.kind !== "piece" || part.index !== index)
          return yield* Effect.fail(502)
        const bytes = Base64.decode(part.dataBase64)
        if (bytes._tag === "Failure") return yield* Effect.fail(502)
        return {
          data: bytes.success,
          ...(part.proof ? { proof: part.proof } : {}),
        }
      })
    return { manifest: response.manifest, piece }
  })
}

type Publication<R, E> = {
  readonly generation: number
  readonly path: string
  readonly commitId: string
  readonly expected: string | null
  readonly source?: { readonly path: string; readonly revision: string }
  readonly manifest: VolumeManifest
  readonly piece: (index: number) => Effect.Effect<VerifiedPiece, E, R>
}
export function acceptedUpload<E, R>(
  check: Effect.Effect<VolumeResult, E, R>,
  input: {
    readonly generation: number
    readonly commitId: string
    readonly manifest: VolumeManifest
  },
) {
  return Effect.gen(function* () {
    const digest = manifestDigest(input.manifest)
    const count = chunkCount(input.manifest)
    let previous = 0
    for (;;) {
      const state = yield* check
      if (
        !("kind" in state) ||
        state.kind !== "stage" ||
        state.entry.generation !== input.generation ||
        state.entry.commitId !== input.commitId ||
        state.entry.manifestDigest !== digest ||
        state.entry.bytes !== input.manifest.bytes ||
        state.missing.length !== 0
      )
        return false
      if (state.entry.status === "accepted")
        return state.nextIndex === undefined
      if (
        state.entry.status !== "receiving" ||
        state.nextIndex === undefined ||
        state.nextIndex <= previous ||
        state.nextIndex > count
      )
        return false
      previous = state.nextIndex
    }
  })
}

export function publishUpload<R, S, E>(
  call: EditVolume<R>,
  input: Publication<S, E>,
) {
  const { generation, commitId, path, manifest, expected, source, piece } =
    input
  const operation = { generation, commitId, protocol: 1 } as const
  const published = (response: VolumeResult) =>
    "kind" in response &&
    response.kind === "published" &&
    response.file.path === path &&
    response.file.revision.mode === "volume" &&
    response.file.revision.revision === commitId
  return Effect.gen(function* () {
    const start = yield* call({
      ...operation,
      action: "begin",
      path,
      manifest,
      expected,
      ...(source ? { source } : {}),
    })
    if (
      !("kind" in start) ||
      start.kind !== "stage" ||
      start.entry.status !== "receiving"
    )
      return yield* Effect.fail(503)
    const count = chunkCount(manifest)
    for (let index = 0; index < count; index++) {
      const { data, proof } = yield* piece(index)
      const hash = yield* verifyPiece(manifest, index, data, proof).pipe(
        Effect.mapError(() => 502),
      )
      const reply = yield* call({
        ...operation,
        action: "put",
        index,
        dataBase64: Base64.encode(data),
        ...(proof ? { proof } : {}),
      })
      if (
        !("kind" in reply) ||
        reply.kind !== "verified" ||
        reply.index !== index ||
        reply.digest !== hash
      )
        return yield* Effect.fail(502)
    }
    if (
      !(yield* acceptedUpload(call({ ...operation, action: "accept" }), input))
    )
      return yield* Effect.fail(503)
    const result = yield* call({ ...operation, action: "commit" }).pipe(
      Effect.catch((error) =>
        call({ protocol: 1, action: "getCommit", commitId }).pipe(
          Effect.flatMap((state) =>
            published(state) ? Effect.succeed(state) : Effect.fail(error),
          ),
        ),
      ),
    )
    if (!published(result)) return yield* Effect.fail(503)
    return yield* Effect.void
  }).pipe(
    Effect.onError(() =>
      Effect.gen(function* () {
        const state = yield* call({
          protocol: 1,
          action: "getCommit",
          commitId,
        })
        if (
          "kind" in state &&
          state.kind === "stage" &&
          (state.entry.status === "receiving" ||
            state.entry.status === "accepted")
        )
          yield* call({ ...operation, action: "cancel" })
      }).pipe(Effect.ignore),
    ),
  )
}
