import {
  type FolderCustodyFetchSpool,
  SpaceFolderError,
} from "@outer/gate/contracts/space-folders"
import {
  FETCH_EXCHANGE_CHUNK_BYTES,
  type FetchExchangeError,
  openFetchExchangeWriter,
} from "@outer/services/folder-kind"
import { Effect, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import type { Scope } from "effect/Scope"

function refusedSpool(cause: FetchExchangeError) {
  return new SpaceFolderError({
    code:
      cause.code === "storage_insufficient"
        ? "storage_insufficient"
        : "provider_unavailable",
    message: cause.message,
    cause,
  })
}

function unreadableResponse(cause: PlatformError) {
  return new SpaceFolderError({
    code: "provider_unavailable",
    message: "The Folder fetch exchange's response could not be read.",
    cause,
  })
}

export function openFetchExchangeSpool(
  root: string,
): Effect.Effect<
  FolderCustodyFetchSpool,
  SpaceFolderError,
  FileSystem | Path | Scope
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directory = yield* fileSystem
      .makeDirectory(root, { recursive: true })
      .pipe(
        Effect.andThen(
          fileSystem.makeTempDirectoryScoped({
            directory: root,
            prefix: "exchange-",
          }),
        ),
        Effect.mapError(
          (cause) =>
            new SpaceFolderError({
              code: "provider_unavailable",
              message: "The Folder fetch exchange's spool could not be made.",
              cause,
            }),
        ),
      )
    const requestPath = path.join(directory, "request")
    const responsePath = path.join(directory, "response")
    const request = yield* openFetchExchangeWriter(requestPath).pipe(
      Effect.mapError(refusedSpool),
    )
    return {
      requestPath,
      responsePath,
      append: (bytes) =>
        request.write(bytes).pipe(Effect.mapError(refusedSpool)),
      requestBytes: request.written,
      read: (offset) =>
        fileSystem
          .stream(responsePath, {
            offset,
            bytesToRead: FETCH_EXCHANGE_CHUNK_BYTES,
            chunkSize: FETCH_EXCHANGE_CHUNK_BYTES,
          })
          .pipe(
            Stream.runFold(
              () => new Uint8Array(0),
              (held: Uint8Array, chunk) => {
                const joined = new Uint8Array(
                  held.byteLength + chunk.byteLength,
                )
                joined.set(held)
                joined.set(chunk, held.byteLength)
                return joined
              },
            ),
            Effect.mapError(unreadableResponse),
          ),
      response: fileSystem
        .stream(responsePath, { chunkSize: FETCH_EXCHANGE_CHUNK_BYTES })
        .pipe(Stream.mapError(unreadableResponse)),
    }
  })
}
