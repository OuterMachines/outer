import { Context, Effect, Predicate, Schema, type Scope } from "effect"
import { makeFileObjectStore } from "#services/object-store/layers"
import type { ObjectStoreServiceApi } from "#services/object-store/service"
import type { ObjectStoreError } from "#services/object-store/types"
import { StreamingHash } from "#services/streaming-hash/index"

export const FOLDER_CONTENT_NAMESPACE = "space_folder_files"
export const FOLDER_BUNDLE_NAMESPACE = "space_folder_bundles"

export const FolderContentDigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export class FolderContentError extends Schema.TaggedError<FolderContentError>()(
  "FolderContentError",
  {
    code: Schema.Literals([
      "content_missing",
      "content_invalid",
      "storage_insufficient",
      "content_unavailable",
    ]),
    message: Schema.String,
    contentDigest: Schema.optional(Schema.String),
  },
) {}

export type FolderContentRef = {
  readonly contentDigest: string
  readonly byteLength: number
}

export type FolderContentReceiver = {
  readonly append: (
    bytes: Uint8Array,
  ) => Effect.Effect<void, FolderContentError>
  readonly commit: Effect.Effect<void, FolderContentError>
}

export type FolderContentStore = {
  readonly has: (
    contentDigest: string,
  ) => Effect.Effect<boolean, FolderContentError>
  readonly hold: (
    contentDigest: string,
  ) => Effect.Effect<boolean, FolderContentError>
  readonly importFile: (
    sourcePath: string,
  ) => Effect.Effect<FolderContentRef, FolderContentError>
  readonly importBytes: (
    bytes: Uint8Array,
  ) => Effect.Effect<FolderContentRef, FolderContentError>
  readonly exportFile: (input: {
    readonly contentDigest: string
    readonly byteLength: number
    readonly targetPath: string
  }) => Effect.Effect<void, FolderContentError>
  readonly readChunk: (input: {
    readonly contentDigest: string
    readonly offset: number
    readonly maxBytes: number
  }) => Effect.Effect<Uint8Array, FolderContentError>
  readonly receive: (
    expected: FolderContentRef,
  ) => Effect.Effect<FolderContentReceiver, FolderContentError, Scope.Scope>
  readonly receiveWhole: (
    objects: ReadonlyArray<FolderContentWhole>,
  ) => Effect.Effect<void, FolderContentError>
}

export type FolderContentWhole = {
  readonly contentDigest: string
  readonly bytes: Uint8Array<ArrayBuffer>
}

const decodeDigest = Schema.decodeUnknownEffect(FolderContentDigestSchema)

function contentFailure(message: string, contentDigest?: string) {
  return (error: ObjectStoreError) =>
    new FolderContentError({
      code:
        error.code === "object_store_object_missing"
          ? "content_missing"
          : error.code === "object_store_storage_insufficient"
            ? "storage_insufficient"
            : "content_unavailable",
      message: `${message} ${error.message}`,
      ...(contentDigest === undefined ? {} : { contentDigest }),
    })
}

export function objectStoreFolderContent(
  objects: ObjectStoreServiceApi,
  namespace: string = FOLDER_CONTENT_NAMESPACE,
) {
  return Effect.gen(function* () {
    const streamingHash = yield* StreamingHash
    const address = (contentDigest: string) =>
      decodeDigest(contentDigest).pipe(
        Effect.mapError(
          () =>
            new FolderContentError({
              code: "content_invalid",
              message: "Folder content is not addressed by a SHA-256 digest.",
              contentDigest,
            }),
        ),
      )
    const requireSpace = (bytes: number) =>
      objects.availableBytes.pipe(
        Effect.mapError(
          contentFailure("The Folder content store volume is unavailable."),
        ),
        Effect.flatMap((available) =>
          available >= bytes
            ? Effect.void
            : Effect.fail(
                new FolderContentError({
                  code: "storage_insufficient",
                  message: `The Folder content store needs ${bytes} free bytes, and its volume has ${available}.`,
                }),
              ),
        ),
      )
    const store: FolderContentStore = {
      has: (contentDigest) =>
        address(contentDigest).pipe(
          Effect.flatMap((contentAddress) =>
            objects
              .has({ namespace, contentAddress })
              .pipe(
                Effect.mapError(
                  contentFailure(
                    "Folder content could not be inspected.",
                    contentDigest,
                  ),
                ),
              ),
          ),
        ),
      hold: (contentDigest) =>
        address(contentDigest).pipe(
          Effect.flatMap((contentAddress) =>
            objects
              .hold({ namespace, contentAddress })
              .pipe(
                Effect.mapError(
                  contentFailure(
                    "Folder content could not be held.",
                    contentDigest,
                  ),
                ),
              ),
          ),
        ),
      importFile: (sourcePath) =>
        objects.putFile({ namespace, sourcePath }).pipe(
          Effect.provideService(StreamingHash, streamingHash),
          Effect.map((ref) => ({
            contentDigest: ref.contentAddress,
            byteLength: ref.bytes,
          })),
          Effect.mapError(
            contentFailure(`Folder file ${sourcePath} could not be stored.`),
          ),
        ),
      importBytes: (content) =>
        objects.putBytes({ namespace, content: Uint8Array.from(content) }).pipe(
          Effect.map((ref) => ({
            contentDigest: ref.contentAddress,
            byteLength: ref.bytes,
          })),
          Effect.mapError(
            contentFailure("Folder content could not be stored."),
          ),
        ),
      exportFile: (input) =>
        Effect.gen(function* () {
          const contentAddress = yield* address(input.contentDigest)
          const stat = yield* objects
            .stat({ namespace, contentAddress })
            .pipe(
              Effect.mapError(
                contentFailure(
                  "Folder content could not be inspected.",
                  input.contentDigest,
                ),
              ),
            )
          if (stat === undefined || stat.bytes !== input.byteLength)
            return yield* Effect.fail(
              new FolderContentError({
                code:
                  stat === undefined ? "content_missing" : "content_invalid",
                message:
                  stat === undefined
                    ? "Folder content is absent from the content store."
                    : "Stored Folder content has the wrong byte length.",
                contentDigest: input.contentDigest,
              }),
            )
          yield* objects
            .copyTo({ namespace, contentAddress, targetPath: input.targetPath })
            .pipe(
              Effect.mapError(
                contentFailure(
                  `Folder content could not be written to ${input.targetPath}.`,
                  input.contentDigest,
                ),
              ),
            )
          return yield* Effect.void
        }),
      readChunk: (input) =>
        address(input.contentDigest).pipe(
          Effect.flatMap((contentAddress) =>
            objects
              .readRange({
                namespace,
                contentAddress,
                offset: input.offset,
                maxBytes: input.maxBytes,
              })
              .pipe(
                Effect.mapError(
                  contentFailure(
                    "Folder content could not be read.",
                    input.contentDigest,
                  ),
                ),
              ),
          ),
        ),
      receive: (expected) =>
        Effect.gen(function* () {
          yield* address(expected.contentDigest)
          yield* requireSpace(expected.byteLength)
          const writer = yield* objects
            .openWriter({ namespace })
            .pipe(
              Effect.provideService(StreamingHash, streamingHash),
              Effect.mapError(
                contentFailure(
                  "Folder content could not be received.",
                  expected.contentDigest,
                ),
              ),
            )
          return {
            append: (bytes: Uint8Array) =>
              writer
                .append(bytes)
                .pipe(
                  Effect.mapError(
                    contentFailure(
                      "Folder content could not be received.",
                      expected.contentDigest,
                    ),
                  ),
                ),
            commit: writer.commit.pipe(
              Effect.mapError(
                contentFailure(
                  "Folder content could not be published.",
                  expected.contentDigest,
                ),
              ),
              Effect.flatMap((ref) =>
                ref.contentAddress === expected.contentDigest &&
                ref.bytes === expected.byteLength
                  ? Effect.void
                  : Effect.fail(
                      new FolderContentError({
                        code: "content_invalid",
                        message:
                          "Received Folder content does not match its declared digest and length.",
                        contentDigest: expected.contentDigest,
                      }),
                    ),
              ),
            ),
          } satisfies FolderContentReceiver
        }),
      receiveWhole: (whole) =>
        Effect.gen(function* () {
          if (whole.length === 0) return yield* Effect.void
          yield* requireSpace(
            whole.reduce((total, object) => total + object.bytes.byteLength, 0),
          )
          return yield* objects
            .putAll({
              namespace,
              objects: whole.map((object) => ({
                contentAddress: object.contentDigest,
                content: object.bytes,
              })),
            })
            .pipe(
              Effect.provideService(StreamingHash, streamingHash),
              Effect.mapError((error) => {
                const refused = error.details?.["contentAddress"]
                return error.code === "object_store_content_mismatch"
                  ? new FolderContentError({
                      code: "content_invalid",
                      message:
                        "Received Folder content does not match its declared digest and length.",
                      ...(Predicate.isString(refused)
                        ? { contentDigest: refused }
                        : {}),
                    })
                  : error.code === "object_store_request_invalid"
                    ? new FolderContentError({
                        code: "content_invalid",
                        message:
                          "Folder content is not addressed by a SHA-256 digest.",
                      })
                    : contentFailure("Folder content could not be received.")(
                        error,
                      )
              }),
            )
        }),
    }
    return store
  })
}

export class FolderContentService extends Context.Service<
  FolderContentService,
  FolderContentStore
>()("@outer/services/FolderContentService") {}

export function folderContentDigests(
  materializations: ReadonlyArray<
    ReadonlyArray<{
      readonly entries: ReadonlyArray<
        | { readonly kind: "directory" | "symlink" }
        | {
            readonly kind: "file"
            readonly contentDigest: string
            readonly byteLength: number
          }
      >
    }>
  >,
) {
  const files = new Map<string, number>()
  for (const pages of materializations)
    for (const page of pages)
      for (const entry of page.entries)
        if (entry.kind === "file")
          files.set(entry.contentDigest, entry.byteLength)
  return [...files].map(([contentDigest, byteLength]) => ({
    contentDigest,
    byteLength,
  }))
}

export function fileFolderContent(root: string) {
  return makeFileObjectStore({ root }).pipe(
    Effect.flatMap((objects) => objectStoreFolderContent(objects)),
    Effect.mapError(
      contentFailure(`The Folder content store at ${root} is unavailable.`),
    ),
  )
}

const FOLDER_CONTENT_TRANSFER_BYTES = 1024 * 1024

export function receiveFolderContent<E>(input: {
  readonly ref: FolderContentRef
  readonly to: Pick<FolderContentStore, "has" | "receive">
  readonly read: (
    offset: number,
    maxBytes: number,
  ) => Effect.Effect<Uint8Array, E>
}) {
  return Effect.gen(function* () {
    if (yield* input.to.has(input.ref.contentDigest)) return
    yield* Effect.scoped(
      Effect.gen(function* () {
        const receiver = yield* input.to.receive(input.ref)
        let offset = 0
        while (offset < input.ref.byteLength) {
          const bytes = yield* input.read(
            offset,
            Math.min(
              FOLDER_CONTENT_TRANSFER_BYTES,
              input.ref.byteLength - offset,
            ),
          )
          if (
            bytes.byteLength === 0 ||
            offset + bytes.byteLength > input.ref.byteLength
          )
            return yield* Effect.fail(
              new FolderContentError({
                code: "content_invalid",
                message:
                  "Folder content did not supply its exact declared bytes.",
                contentDigest: input.ref.contentDigest,
              }),
            )
          yield* receiver.append(bytes)
          offset += bytes.byteLength
        }
        yield* receiver.commit
        return yield* Effect.void
      }),
    )
  })
}

export function copyFolderContent(input: {
  readonly from: Pick<FolderContentStore, "readChunk">
  readonly to: Pick<FolderContentStore, "has" | "receive">
  readonly refs: ReadonlyArray<FolderContentRef>
}) {
  return Effect.forEach(
    input.refs,
    (ref) =>
      receiveFolderContent({
        ref,
        to: input.to,
        read: (offset, maxBytes) =>
          input.from.readChunk({
            contentDigest: ref.contentDigest,
            offset,
            maxBytes,
          }),
      }),
    { discard: true },
  )
}

const isStorageInsufficient = Schema.is(
  Schema.Struct({ code: Schema.Literal("storage_insufficient") }),
)

export function folderStorageInsufficient(cause: unknown): boolean {
  const visited = new Set<unknown>()
  for (
    let candidate = cause;
    !visited.has(candidate);
    candidate = Predicate.hasProperty(candidate, "cause")
      ? candidate.cause
      : undefined
  ) {
    if (isStorageInsufficient(candidate)) return true
    visited.add(candidate)
  }
  return false
}
