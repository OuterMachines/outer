import { spaceFoldersRoot } from "#outer/folders/current-tree-files"
import { volumeOperation, validVolumePath } from "#outer/folders/volume"
import { asVolumeFailure } from "#outer/folders/volume-errors"
import {
  openExplorerVolume,
  volumeExplorerFailure,
  volumeReadOnly,
  type VolumeExplorerRequest,
} from "#outer/folders/volume-explorer"
import { submitOwnerWrite } from "#outer/folders/volume-owner"
import {
  invalid,
  mismatch,
  staleVolume,
  volumeDisk,
  volumeHash,
  waitForVolume,
} from "#outer/folders/volume-storage"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import type { VolumeOwnerRequest } from "@outer/gate/contracts/volume"
import { openChunkStore } from "@outermachines/volume"
import { Effect, FileSystem, Path, Schema, Stream } from "effect"
import * as Base64 from "effect/encoding/Base64"

const identifier = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
export const VolumeUploadQuery = Schema.Struct({
  path: Schema.NonEmptyString,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  expected: Schema.NullOr(identifier),
  commitId: Schema.optional(identifier),
})

export type VolumeUpload = {
  readonly path: string
  readonly expected?: string | null | undefined
  readonly commitId?: string | undefined
  readonly bytes: Stream.Stream<Uint8Array, SpaceResourceFailure>
  readonly verifySource?: Effect.Effect<void, SpaceResourceFailure>
}

type Write = VolumeOwnerRequest["mutation"]

export function changeExplorerVolume(
  input: VolumeExplorerRequest,
  generation: number | undefined,
  change:
    | { readonly kind: "publish"; readonly uploads: readonly VolumeUpload[] }
    | {
        readonly kind: "delete"
        readonly path: string
        readonly expected?: string | undefined
        readonly operationId?: string | undefined
      },
) {
  return Effect.gen(function* () {
    const { actor, folderId } = input
    const { catalog, files, here, writerAvailable, recheck } =
      yield* openExplorerVolume(input)
    if (generation === undefined) return yield* Effect.fail(invalid)
    if (generation !== catalog.generation)
      return yield* Effect.fail(staleVolume)
    if (!(yield* writerAvailable)) return yield* Effect.fail(volumeReadOnly)
    const newId = () =>
      volumeHash(crypto.randomUUID()).pipe(Effect.mapError(() => waitForVolume))
    const write = (
      mutation: Write,
      confirm: Effect.Effect<void, SpaceResourceFailure> = recheck,
    ) =>
      Effect.gen(function* () {
        yield* confirm
        const reply = yield* here === catalog.writer
          ? volumeOperation(actor, folderId, mutation, confirm)
          : submitOwnerWrite(actor, folderId, {
              protocol: 1,
              action: "writeAtHost",
              destination: catalog.writer,
              mutation,
            })
        if ("_tag" in reply) return yield* Effect.fail(reply)
        if (!("kind" in reply)) return yield* Effect.fail(mismatch)
        return reply
      })
    if (change.kind === "delete") {
      const { path, expected } = change
      if (!validVolumePath(path) || !expected)
        return yield* Effect.fail(invalid)
      const operationId = change.operationId ?? (yield* newId())
      const result = yield* write({
        protocol: 1,
        generation,
        action: "delete",
        path,
        expected,
        operationId,
      })
      if (result.kind !== "removed" || result.operationId !== operationId)
        return yield* Effect.fail(mismatch)
      return { folderId, paths: [path] }
    }
    const disk = yield* volumeDisk(actor, folderId)
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const database = yield* SqliteGatewayDatabase
    const directory = spaceFoldersRoot(paths, database.path)
    const targets = new Set<string>()
    const ids = new Set<string>()
    const uploads = yield* Effect.forEach(change.uploads, (upload) =>
      Effect.gen(function* () {
        const { path, expected = null } = upload
        const commitId = upload.commitId ?? (yield* newId())
        if (!validVolumePath(path) || targets.has(path) || ids.has(commitId))
          return yield* Effect.fail(invalid)
        targets.add(path)
        ids.add(commitId)
        if (
          !(yield* files.lookup(commitId)) &&
          ((yield* files.resolve(path))?.commitId ?? null) !== expected
        )
          return yield* Effect.fail(staleVolume)
        return { ...upload, path, expected, commitId }
      }),
    )
    for (const upload of uploads) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { path, expected, commitId } = upload
          const temp = yield* fs
            .makeTempDirectoryScoped({ directory, prefix: "explorer-" })
            .pipe(Effect.mapError(() => waitForVolume))
          const spool = yield* openChunkStore(temp).pipe(
            Effect.mapError(asVolumeFailure),
          )
          const captured = yield* spool
            .capture(
              commitId,
              upload.bytes.pipe(
                Stream.tap((bytes) => disk.capacity(bytes.byteLength)),
              ),
            )
            .pipe(
              Effect.mapError((error) =>
                error._tag === "VolumeError" ? asVolumeFailure(error) : error,
              ),
            )
          const manifest = yield* spool
            .manifest(captured)
            .pipe(Effect.mapError(asVolumeFailure))
          const confirm = upload.verifySource
            ? Effect.andThen(upload.verifySource, recheck)
            : recheck
          const command = { protocol: 1, generation, commitId } as const
          let reply = yield* write(
            { ...command, action: "begin", path, expected, manifest },
            confirm,
          )
          if (reply.kind === "published") return yield* Effect.void
          if (reply.kind !== "stage") return yield* Effect.fail(mismatch)
          if (reply.entry.status === "receiving") {
            let start = 0
            for (;;) {
              const page = yield* write({
                ...command,
                action: "progress",
                start,
              })
              if (page.kind !== "stage") return yield* Effect.fail(mismatch)
              for (const index of page.missing) {
                const { data, proof } = yield* spool
                  .verified(captured, manifest, index)
                  .pipe(Effect.mapError(asVolumeFailure))
                const result = yield* write({
                  ...command,
                  action: "put",
                  index,
                  dataBase64: Base64.encode(data),
                  ...(proof ? { proof } : {}),
                })
                if (result.kind !== "verified" || result.index !== index)
                  return yield* Effect.fail(mismatch)
              }
              if (page.nextIndex === undefined) break
              if (page.nextIndex <= start) return yield* Effect.fail(mismatch)
              start = page.nextIndex
            }
            let cursor = -1
            for (;;) {
              reply = yield* write({ ...command, action: "accept" }, confirm)
              if (reply.kind !== "stage" || reply.missing.length)
                return yield* Effect.fail(mismatch)
              if (reply.nextIndex === undefined) break
              if (reply.nextIndex <= cursor) return yield* Effect.fail(mismatch)
              cursor = reply.nextIndex
            }
          }
          const result = yield* write({ ...command, action: "commit" }, confirm)
          if (
            result.kind !== "published" ||
            result.file.path !== path ||
            result.file.revision.mode !== "volume" ||
            result.file.revision.revision !== commitId
          )
            return yield* Effect.fail(mismatch)
          return yield* Effect.void
        }),
      )
    }
    return { folderId, paths: [...targets] }
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(waitForVolume)),
    Effect.mapError(volumeExplorerFailure(input.folderId)),
  )
}
