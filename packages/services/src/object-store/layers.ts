import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Clock, Effect, Layer, Option, Ref, Schema, type Scope } from "effect"
import {
  type File,
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import { assertRuntimeStatePathOutsideWorkspace } from "#services/workspace/boundary"
import {
  ObjectStoreService,
  type ObjectStoreServiceApi,
  type ObjectStoreWriter,
} from "#services/object-store/service"
import {
  availableVolumeBytes,
  isNoSpacePlatformError,
} from "#services/object-store/volume"
import { StreamingHash } from "#services/streaming-hash/index"
import {
  type ObjectStoreContentAddress,
  type ObjectStoreError,
  ObjectStoreError as ObjectStoreErrorSchema,
  ObjectStoreGcReport,
  ObjectStoreGcRequest,
  ObjectStoreListRequest,
  ObjectStoreObjectRef,
  ObjectStoreCopyToRequest,
  ObjectStoreObjectStat,
  ObjectStoreOpenWriterRequest,
  ObjectStorePutAllRequest,
  ObjectStorePutBytesRequest,
  ObjectStorePutFileRequest,
  ObjectStorePutRequest,
  ObjectStoreReadRangeRequest,
  ObjectStoreReadRequest,
} from "#services/object-store/types"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export interface ObjectStoreFileOptions {
  readonly root: string
  /**
   * Workspace roots the store root must live outside of (the §12 workspace
   * boundary: object-store state is runtime/system state, never workspace
   * content). When provided, construction asserts the boundary.
   */
  readonly workspaceRoots?: readonly string[]
}

const textEncoder = new TextEncoder()
const decodeError = Schema.decodeUnknownSync(ObjectStoreErrorSchema)
const decodeObjectRef = Schema.decodeUnknownEffect(ObjectStoreObjectRef)
const decodePutRequest = Schema.decodeUnknownEffect(ObjectStorePutRequest)
const decodePutBytesRequest = Schema.decodeUnknownEffect(
  ObjectStorePutBytesRequest,
)
const decodeReadRequest = Schema.decodeUnknownEffect(ObjectStoreReadRequest)
const decodePutFileRequest = Schema.decodeUnknownEffect(
  ObjectStorePutFileRequest,
)
const decodeCopyToRequest = Schema.decodeUnknownEffect(ObjectStoreCopyToRequest)
const decodeReadRangeRequest = Schema.decodeUnknownEffect(
  ObjectStoreReadRangeRequest,
)
const decodeOpenWriterRequest = Schema.decodeUnknownEffect(
  ObjectStoreOpenWriterRequest,
)
const decodePutAllRequest = Schema.decodeUnknownEffect(ObjectStorePutAllRequest)
const OBJECT_STORE_STREAM_BUFFER_BYTES = 1024 * 1024
const PUT_ALL_CONCURRENCY = 8
const WHOLE_FILE_IMPORT_BYTES = 262_144
const LIST_STAT_CONCURRENCY = 32
const decodeListRequest = Schema.decodeUnknownEffect(ObjectStoreListRequest)
const decodeGcRequest = Schema.decodeUnknownEffect(ObjectStoreGcRequest)
const decodeGcReport = Schema.decodeUnknownEffect(ObjectStoreGcReport)
const decodeObjectStat = Schema.decodeUnknownEffect(ObjectStoreObjectStat)
const decodeContentAddress = Schema.decodeUnknownEffect(
  Schema.Trim.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
)
type ObjectStoreErrorDetails = NonNullable<ObjectStoreError["details"]>

const writeStaged = (file: File, bytes: Uint8Array) =>
  bytes.byteLength === 0 ? Effect.void : file.writeAll(bytes)

export function objectStoreError(
  code: string,
  message: string,
  details?: ObjectStoreErrorDetails,
): ObjectStoreError {
  return decodeError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

function mapObjectStoreError(code: string, message: string) {
  return (error: Schema.SchemaError | PlatformError): ObjectStoreError =>
    error._tag === "PlatformError" && isNoSpacePlatformError(error)
      ? objectStoreError(
          "object_store_storage_insufficient",
          `${message} The object store volume has no free space.`,
          { error: String(error) },
        )
      : objectStoreError(code, message, { error: String(error) })
}

export function objectStoreTextByteLength(content: string): number {
  return textEncoder.encode(content).byteLength
}

/** The single integrity scheme: SHA-256 over the UTF-8 content bytes. */
export function objectStoreSha256Address(
  content: string,
): Effect.Effect<ObjectStoreContentAddress, ObjectStoreError, Crypto.Crypto> {
  return objectStoreSha256BytesAddress(textEncoder.encode(content))
}

/** The single integrity scheme applied directly to unmodified binary bytes. */
export function objectStoreSha256BytesAddress(
  content: Uint8Array,
): Effect.Effect<ObjectStoreContentAddress, ObjectStoreError, Crypto.Crypto> {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    return yield* crypto.digest("SHA-256", new Uint8Array(content))
  }).pipe(
    Effect.map(Hex.encode),
    Effect.flatMap((hex) => decodeContentAddress(`sha256:${hex}`)),
    Effect.mapError(
      mapObjectStoreError(
        "object_store_hash_failed",
        "Unable to hash object store content.",
      ),
    ),
  )
}

export function objectStoreDigestFromAddress(
  address: ObjectStoreContentAddress,
): string {
  return address.slice("sha256:".length)
}

function objectRef(input: {
  readonly namespace: string
  readonly contentAddress: ObjectStoreContentAddress
  readonly bytes: number
  readonly mediaType?: string
}) {
  return decodeObjectRef({
    namespace: input.namespace,
    contentAddress: input.contentAddress,
    bytes: input.bytes,
    ...(input.mediaType ? { mediaType: input.mediaType } : {}),
  }).pipe(
    Effect.mapError(
      mapObjectStoreError(
        "object_store_ref_invalid",
        "Invalid object store object reference.",
      ),
    ),
  )
}

function gcReport(input: {
  readonly namespace: string
  readonly scanned: number
  readonly reclaimed: readonly ObjectStoreContentAddress[]
}) {
  return decodeGcReport({
    namespace: input.namespace,
    scanned: input.scanned,
    retained: input.scanned - input.reclaimed.length,
    reclaimed: [...input.reclaimed].sort((left, right) =>
      left.localeCompare(right),
    ),
  }).pipe(
    Effect.mapError(
      mapObjectStoreError(
        "object_store_gc_report_invalid",
        "Invalid object store GC report.",
      ),
    ),
  )
}

function objectStat(input: {
  readonly namespace: string
  readonly contentAddress: ObjectStoreContentAddress
  readonly bytes: number
  readonly storedAtMs: number
}) {
  return decodeObjectStat(input).pipe(
    Effect.mapError(
      mapObjectStoreError(
        "object_store_stat_invalid",
        "Invalid object store object stat.",
      ),
    ),
  )
}

function decodeRequest<A, Input>(
  decode: (input: Input) => Effect.Effect<A, Schema.SchemaError>,
  message: string,
) {
  return (input: Input) =>
    decode(input).pipe(
      Effect.mapError(
        mapObjectStoreError("object_store_request_invalid", message),
      ),
    )
}

const decodePut = decodeRequest(
  decodePutRequest,
  "Invalid object store put request.",
)
const decodePutBytes = decodeRequest(
  decodePutBytesRequest,
  "Invalid object store binary put request.",
)
const decodeRead = decodeRequest(
  decodeReadRequest,
  "Invalid object store read request.",
)
const decodeList = decodeRequest(
  decodeListRequest,
  "Invalid object store list request.",
)
const decodeGc = decodeRequest(
  decodeGcRequest,
  "Invalid object store GC request.",
)
const decodePutFile = decodeRequest(
  decodePutFileRequest,
  "Invalid object store file put request.",
)
const decodeCopyTo = decodeRequest(
  decodeCopyToRequest,
  "Invalid object store copy request.",
)
const decodeReadRange = decodeRequest(
  decodeReadRangeRequest,
  "Invalid object store range read request.",
)
const decodeOpenWriter = decodeRequest(
  decodeOpenWriterRequest,
  "Invalid object store writer request.",
)
const decodePutAll = decodeRequest(
  decodePutAllRequest,
  "Invalid object store whole-objects request.",
)

function contentMismatch(contentAddress: ObjectStoreContentAddress) {
  return objectStoreError(
    "object_store_content_mismatch",
    "Object content does not match its content address.",
    { contentAddress },
  )
}

interface FileObjectStoreState {
  readonly root: string
  readonly fileSystem: EffectFileSystem
  readonly path: EffectPath
}

function namespaceDirectory(state: FileObjectStoreState, namespace: string) {
  return state.path.join(state.root, namespace, "sha256")
}

function objectFilePath(
  state: FileObjectStoreState,
  namespace: string,
  contentAddress: ObjectStoreContentAddress,
) {
  const digest = objectStoreDigestFromAddress(contentAddress)
  return state.path.join(
    namespaceDirectory(state, namespace),
    digest.slice(0, 2),
    digest.slice(2),
  )
}

function listNamespaceAddresses(
  state: FileObjectStoreState,
  namespace: string,
): Effect.Effect<readonly ObjectStoreContentAddress[], ObjectStoreError> {
  return Effect.gen(function* () {
    const directory = namespaceDirectory(state, namespace)
    const exists = yield* state.fileSystem
      .exists(directory)
      .pipe(
        Effect.mapError(
          mapObjectStoreError(
            "object_store_io_failed",
            "Unable to inspect object store namespace.",
          ),
        ),
      )
    if (!exists) return []
    const prefixes = yield* state.fileSystem
      .readDirectory(directory)
      .pipe(
        Effect.mapError(
          mapObjectStoreError(
            "object_store_io_failed",
            "Unable to list object store namespace.",
          ),
        ),
      )
    const addresses: ObjectStoreContentAddress[] = []
    for (const prefix of [...prefixes].sort((left, right) =>
      left.localeCompare(right),
    )) {
      const prefixDirectory = state.path.join(directory, prefix)
      const stat = yield* state.fileSystem
        .stat(prefixDirectory)
        .pipe(
          Effect.mapError(
            mapObjectStoreError(
              "object_store_io_failed",
              "Unable to stat object store entry.",
            ),
          ),
        )
      if (stat.type !== "Directory") continue
      const entries = yield* state.fileSystem
        .readDirectory(prefixDirectory)
        .pipe(
          Effect.mapError(
            mapObjectStoreError(
              "object_store_io_failed",
              "Unable to list object store prefix.",
            ),
          ),
        )
      for (const entry of [...entries].sort((left, right) =>
        left.localeCompare(right),
      )) {
        const address = yield* decodeContentAddress(
          `sha256:${prefix}${entry}`,
        ).pipe(
          Effect.mapError(
            mapObjectStoreError(
              "object_store_layout_invalid",
              "Object store namespace contains a non-addressed entry.",
            ),
          ),
        )
        addresses.push(address)
      }
    }
    return addresses
  })
}

const STALE_STAGING_AGE_MILLIS = 6 * 60 * 60 * 1_000
const STAGED_AT = /^at-(\d+)-/

export function makeFileObjectStore(
  options: ObjectStoreFileOptions,
): Effect.Effect<
  ObjectStoreServiceApi,
  ObjectStoreError,
  EffectFileSystem | EffectPath | Crypto.Crypto
> {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (options.workspaceRoots && options.workspaceRoots.length > 0) {
      yield* assertRuntimeStatePathOutsideWorkspace({
        subsystem: "object_store",
        statePath: options.root,
        workspaceRoots: options.workspaceRoots,
      }).pipe(
        Effect.mapError((error) =>
          objectStoreError(
            "object_store_root_inside_workspace",
            "Object store root violates the workspace boundary.",
            { ...error.details, boundaryCode: error.code },
          ),
        ),
      )
    }
    const state: FileObjectStoreState = {
      root: path.resolve(options.root),
      fileSystem,
      path,
    }
    yield* fileSystem
      .makeDirectory(state.root, { recursive: true })
      .pipe(
        Effect.mapError(
          mapObjectStoreError(
            "object_store_io_failed",
            "Unable to create object store root.",
          ),
        ),
      )

    const readBytes = (input: {
      readonly namespace: string
      readonly contentAddress: ObjectStoreContentAddress
    }) =>
      Effect.gen(function* () {
        const filePath = objectFilePath(
          state,
          input.namespace,
          input.contentAddress,
        )
        const exists = yield* fileSystem
          .exists(filePath)
          .pipe(
            Effect.mapError(
              mapObjectStoreError(
                "object_store_io_failed",
                "Unable to inspect object store object.",
              ),
            ),
          )
        if (!exists) return undefined
        return yield* fileSystem
          .readFile(filePath)
          .pipe(
            Effect.mapError(
              mapObjectStoreError(
                "object_store_io_failed",
                "Unable to read object store object.",
              ),
            ),
          )
      })

    const io = (message: string) =>
      mapObjectStoreError("object_store_io_failed", message)
    const stagingRoot = path.join(state.root, ".staging")
    yield* fileSystem
      .makeDirectory(stagingRoot, { recursive: true })
      .pipe(Effect.mapError(io("Unable to create object store staging.")))
    const openedAt = yield* Clock.currentTimeMillis
    yield* fileSystem.readDirectory(stagingRoot).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(
          names.filter((name) => name.endsWith(".partial")),
          (name) =>
            Effect.gen(function* () {
              const stagedPath = path.join(stagingRoot, name)
              const stamped = STAGED_AT.exec(name)?.[1]
              const stagedAt =
                stamped === undefined
                  ? Option.match((yield* fileSystem.stat(stagedPath)).mtime, {
                      onNone: () => 0,
                      onSome: (mtime) => mtime.getTime(),
                    })
                  : Number(stamped)
              if (openedAt - stagedAt >= STALE_STAGING_AGE_MILLIS)
                yield* fileSystem.remove(stagedPath, { force: true })
            }).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
      Effect.ignore,
    )
    const refreshed = (filePath: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          fileSystem.utimes(filePath, now / 1000, now / 1000),
        ),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    const collectingRoot = path.join(state.root, ".collecting")
    const writtenAtMs = (filePath: string) =>
      fileSystem.stat(filePath).pipe(
        Effect.map((info) =>
          Option.match(info.mtime, {
            onNone: () => Number.POSITIVE_INFINITY,
            onSome: (mtime) => mtime.getTime(),
          }),
        ),
        Effect.orElseSucceed(() => Number.POSITIVE_INFINITY),
      )
    const stagingPathOf = (name: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) =>
          path.join(stagingRoot, `at-${now}-${name}.partial`),
        ),
      )
    const stagingFile = Effect.gen(function* () {
      const name = yield* crypto.randomUUIDv4.pipe(
        Effect.mapError(io("Unable to name object store staging.")),
      )
      return yield* stagingPathOf(name)
    })
    const discardStaged = (stagingPath: string) =>
      fileSystem.remove(stagingPath, { force: true }).pipe(Effect.ignore)
    const published = (stagingPath: string, filePath: string) =>
      refreshed(stagingPath).pipe(
        Effect.andThen(fileSystem.link(stagingPath, filePath)),
        Effect.andThen(discardStaged(stagingPath)),
        Effect.catch(() => fileSystem.rename(stagingPath, filePath)),
        Effect.mapError(io("Unable to publish object store object.")),
      )
    const hashStagedFile = (stagingPath: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const hasher = yield* (yield* StreamingHash).makeSha256
          const file = yield* fileSystem.open(stagingPath, { flag: "r" })
          const size = Number((yield* file.stat).size)
          const buffer = new Uint8Array(
            Math.max(1, Math.min(size, OBJECT_STORE_STREAM_BUFFER_BYTES)),
          )
          let bytes = 0
          for (;;) {
            const count = yield* file.read(buffer)
            if (count === 0) break
            bytes += count
            yield* hasher.update(buffer.subarray(0, count))
          }
          const contentAddress = yield* decodeContentAddress(
            `sha256:${Hex.encode(yield* hasher.finalize)}`,
          )
          return { contentAddress, bytes }
        }),
      ).pipe(Effect.mapError(io("Unable to hash staged object store content.")))
    const publishStaged = (input: {
      readonly stagingPath: string
      readonly namespace: string
      readonly contentAddress: ObjectStoreContentAddress
      readonly bytes: number
      readonly mediaType?: string
    }) =>
      Effect.gen(function* () {
        const filePath = objectFilePath(
          state,
          input.namespace,
          input.contentAddress,
        )
        const exists = yield* fileSystem
          .exists(filePath)
          .pipe(Effect.mapError(io("Unable to inspect object store object.")))
        if (exists && (yield* refreshed(filePath))) {
          yield* discardStaged(input.stagingPath)
        } else {
          yield* fileSystem
            .makeDirectory(path.dirname(filePath), { recursive: true })
            .pipe(
              Effect.mapError(io("Unable to create object store directory.")),
            )
          yield* published(input.stagingPath, filePath)
        }
        return yield* objectRef(input)
      })
    const openObject = (request: {
      readonly namespace: string
      readonly contentAddress: ObjectStoreContentAddress
    }) =>
      fileSystem
        .open(
          objectFilePath(state, request.namespace, request.contentAddress),
          {
            flag: "r",
          },
        )
        .pipe(
          Effect.mapError((error) =>
            error.reason._tag === "NotFound"
              ? objectStoreError(
                  "object_store_object_missing",
                  "Object store object not found.",
                  {
                    namespace: request.namespace,
                    contentAddress: request.contentAddress,
                  },
                )
              : io("Unable to open object store object.")(error),
          ),
        )
    const writer = (request: {
      readonly namespace: string
      readonly mediaType?: string
    }): Effect.Effect<
      ObjectStoreWriter,
      ObjectStoreError,
      StreamingHash | Scope.Scope
    > =>
      Effect.gen(function* () {
        const stagingPath = yield* stagingFile
        const committed = yield* Ref.make(false)
        yield* Effect.addFinalizer(() =>
          Ref.get(committed).pipe(
            Effect.flatMap((done) =>
              done ? Effect.void : discardStaged(stagingPath),
            ),
          ),
        )
        const file = yield* fileSystem
          .open(stagingPath, { flag: "wx", mode: 0o600 })
          .pipe(Effect.mapError(io("Unable to open object store staging.")))
        const hasher = yield* (yield* StreamingHash).makeSha256.pipe(
          Effect.mapError(io("Unable to start object store hashing.")),
        )
        const written = yield* Ref.make(0)
        return {
          append: (bytes: Uint8Array) =>
            Effect.gen(function* () {
              if (yield* Ref.get(committed))
                return yield* Effect.fail(
                  objectStoreError(
                    "object_store_writer_closed",
                    "Object store writer already committed.",
                  ),
                )
              yield* writeStaged(file, bytes).pipe(
                Effect.mapError(io("Unable to stage object content.")),
              )
              yield* hasher
                .update(bytes)
                .pipe(Effect.mapError(io("Unable to hash object content.")))
              yield* Ref.update(written, (total) => total + bytes.byteLength)
              return yield* Effect.void
            }),
          commit: Effect.gen(function* () {
            yield* file.sync.pipe(
              Effect.mapError(io("Unable to sync staged object content.")),
            )
            const contentAddress = yield* decodeContentAddress(
              `sha256:${Hex.encode(
                yield* hasher.finalize.pipe(
                  Effect.mapError(io("Unable to finish object content hash.")),
                ),
              )}`,
            ).pipe(Effect.mapError(io("Object content hash is malformed.")))
            const ref = yield* publishStaged({
              stagingPath,
              namespace: request.namespace,
              contentAddress,
              bytes: yield* Ref.get(written),
              ...(request.mediaType ? { mediaType: request.mediaType } : {}),
            })
            yield* Ref.set(committed, true)
            return ref
          }),
        }
      })
    const madeDirectories = new Set<string>()
    const directoryMade = (directory: string) =>
      madeDirectories.has(directory)
        ? Effect.void
        : fileSystem.makeDirectory(directory, { recursive: true }).pipe(
            Effect.tap(() => Effect.sync(() => madeDirectories.add(directory))),
            Effect.mapError(io("Unable to create object store directory.")),
          )
    const publishWhole = (stagingPath: string, filePath: string) => {
      const directory = path.dirname(filePath)
      const publish = published(stagingPath, filePath)
      return directoryMade(directory).pipe(
        Effect.andThen(publish),
        Effect.catch(() =>
          Effect.sync(() => madeDirectories.delete(directory)).pipe(
            Effect.andThen(directoryMade(directory)),
            Effect.andThen(publish),
          ),
        ),
      )
    }
    const stageWhole = (stagingPath: string, content: Uint8Array) =>
      Effect.scoped(
        fileSystem
          .open(stagingPath, { flag: "wx", mode: 0o600 })
          .pipe(
            Effect.flatMap((file) =>
              writeStaged(file, content).pipe(Effect.andThen(file.sync)),
            ),
          ),
      ).pipe(Effect.mapError(io("Unable to stage object content.")))
    const smallFileBytes = (sourcePath: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fileSystem.open(sourcePath, { flag: "r" })
          const size = Number((yield* file.stat).size)
          if (size > WHOLE_FILE_IMPORT_BYTES) return Option.none<Uint8Array>()
          const bytes = new Uint8Array(size + 1)
          let filled = 0
          for (;;) {
            const count = yield* file.read(bytes.subarray(filled))
            if (count === 0) break
            filled += count
            if (filled > size) return Option.none<Uint8Array>()
          }
          return Option.some(bytes.subarray(0, filled))
        }),
      ).pipe(Effect.mapError(io("Unable to read the file to store.")))
    const putSmallFile = (request: {
      readonly namespace: string
      readonly content: Uint8Array
      readonly mediaType?: string
    }) =>
      Effect.gen(function* () {
        const hashing = yield* StreamingHash
        const digest = yield* hashing
          .sha256(request.content)
          .pipe(Effect.mapError(io("Unable to hash object content.")))
        const contentAddress = yield* decodeContentAddress(
          `sha256:${Hex.encode(digest)}`,
        ).pipe(Effect.mapError(io("Object content hash is malformed.")))
        const filePath = objectFilePath(
          state,
          request.namespace,
          contentAddress,
        )
        const exists = yield* fileSystem
          .exists(filePath)
          .pipe(Effect.mapError(io("Unable to inspect object store object.")))
        if (!exists || !(yield* refreshed(filePath))) {
          const stagingPath = yield* stagingFile
          yield* fileSystem
            .writeFile(stagingPath, request.content, {
              flag: "wx",
              mode: 0o600,
            })
            .pipe(
              Effect.mapError(io("Unable to stage object store file.")),
              Effect.andThen(publishWhole(stagingPath, filePath)),
              Effect.onError(() => discardStaged(stagingPath)),
            )
        }
        return yield* objectRef({
          namespace: request.namespace,
          contentAddress,
          bytes: request.content.byteLength,
          ...(request.mediaType ? { mediaType: request.mediaType } : {}),
        })
      })
    const putAll = (input: ObjectStorePutAllRequest) =>
      Effect.gen(function* () {
        const request = yield* decodePutAll(input)
        const hashing = yield* StreamingHash
        const unique = new Map<ObjectStoreContentAddress, Uint8Array>()
        for (const object of request.objects) {
          const digest = yield* hashing
            .sha256(object.content)
            .pipe(Effect.mapError(io("Unable to hash object content.")))
          if (`sha256:${Hex.encode(digest)}` !== object.contentAddress)
            return yield* Effect.fail(contentMismatch(object.contentAddress))
          unique.set(object.contentAddress, object.content)
        }
        if (unique.size === 0) return yield* Effect.void
        const batch = yield* crypto.randomUUIDv4.pipe(
          Effect.mapError(io("Unable to name object store staging.")),
        )
        return yield* Effect.forEach(
          [...unique],
          ([contentAddress, content], index) =>
            stagingPathOf(`${batch}-${index}`).pipe(
              Effect.flatMap((stagingPath) =>
                stageWhole(stagingPath, content).pipe(
                  Effect.andThen(
                    publishWhole(
                      stagingPath,
                      objectFilePath(state, request.namespace, contentAddress),
                    ),
                  ),
                  Effect.onError(() => discardStaged(stagingPath)),
                ),
              ),
            ),
          { concurrency: PUT_ALL_CONCURRENCY, discard: true },
        )
      })

    return ObjectStoreService.of({
      put: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePut(input)
          const contentAddress = yield* objectStoreSha256Address(
            request.content,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const filePath = objectFilePath(
            state,
            request.namespace,
            contentAddress,
          )
          const exists = yield* fileSystem
            .exists(filePath)
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to inspect object store object.",
                ),
              ),
            )
          if (!exists || !(yield* refreshed(filePath))) {
            const stagingPath = yield* stagingFile
            yield* fileSystem
              .writeFileString(stagingPath, request.content, { flag: "wx" })
              .pipe(
                Effect.mapError(io("Unable to write object store object.")),
                Effect.andThen(publishWhole(stagingPath, filePath)),
                Effect.onError(() => discardStaged(stagingPath)),
              )
          }
          return yield* objectRef({
            namespace: request.namespace,
            contentAddress,
            bytes: objectStoreTextByteLength(request.content),
            ...(request.mediaType ? { mediaType: request.mediaType } : {}),
          })
        }),
      putBytes: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePutBytes(input)
          const contentAddress = yield* objectStoreSha256BytesAddress(
            request.content,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const filePath = objectFilePath(
            state,
            request.namespace,
            contentAddress,
          )
          const exists = yield* fileSystem
            .exists(filePath)
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to inspect object store object.",
                ),
              ),
            )
          if (!exists || !(yield* refreshed(filePath))) {
            const stagingPath = yield* stagingFile
            yield* fileSystem
              .writeFile(stagingPath, request.content, { flag: "wx" })
              .pipe(
                Effect.mapError(
                  io("Unable to write binary object store object."),
                ),
                Effect.andThen(publishWhole(stagingPath, filePath)),
                Effect.onError(() => discardStaged(stagingPath)),
              )
          }
          return yield* objectRef({
            namespace: request.namespace,
            contentAddress,
            bytes: request.content.byteLength,
            ...(request.mediaType ? { mediaType: request.mediaType } : {}),
          })
        }),
      putFile: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePutFile(input)
          const small = yield* smallFileBytes(request.sourcePath)
          if (Option.isSome(small))
            return yield* putSmallFile({
              namespace: request.namespace,
              content: small.value,
              ...(request.mediaType ? { mediaType: request.mediaType } : {}),
            })
          const stagingPath = yield* stagingFile
          return yield* Effect.gen(function* () {
            yield* fileSystem
              .copyFile(request.sourcePath, stagingPath)
              .pipe(Effect.mapError(io("Unable to stage object store file.")))
            yield* Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) =>
                fileSystem.utimes(stagingPath, now / 1000, now / 1000),
              ),
              Effect.mapError(
                io("Unable to date the staged object store file."),
              ),
            )
            const staged = yield* hashStagedFile(stagingPath)
            return yield* publishStaged({
              stagingPath,
              namespace: request.namespace,
              contentAddress: staged.contentAddress,
              bytes: staged.bytes,
              ...(request.mediaType ? { mediaType: request.mediaType } : {}),
            })
          }).pipe(Effect.onError(() => discardStaged(stagingPath)))
        }),
      openWriter: (input) =>
        decodeOpenWriter(input).pipe(Effect.flatMap(writer)),
      putAll,
      copyTo: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeCopyTo(input)
          yield* fileSystem
            .copyFile(
              objectFilePath(state, request.namespace, request.contentAddress),
              request.targetPath,
            )
            .pipe(
              Effect.mapError((error) =>
                error.reason._tag === "NotFound"
                  ? objectStoreError(
                      "object_store_object_missing",
                      "Object store object not found.",
                      {
                        namespace: request.namespace,
                        contentAddress: request.contentAddress,
                      },
                    )
                  : io("Unable to copy object store object.")(error),
              ),
            )
        }),
      readRange: (input) =>
        Effect.scoped(
          Effect.gen(function* () {
            const request = yield* decodeReadRange(input)
            const file = yield* openObject(request)
            yield* file
              .seek(BigInt(request.offset), "start")
              .pipe(Effect.mapError(io("Unable to read object range.")))
            const buffer = new Uint8Array(request.maxBytes)
            let filled = 0
            while (filled < buffer.byteLength) {
              const count = yield* file
                .read(buffer.subarray(filled))
                .pipe(Effect.mapError(io("Unable to read object range.")))
              if (count === 0) break
              filled += count
            }
            return buffer.subarray(0, filled)
          }),
        ),
      availableBytes: availableVolumeBytes(state.root).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.mapError((error) =>
          objectStoreError("object_store_io_failed", error.message),
        ),
      ),
      get: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const bytes = yield* readBytes(request)
          const content =
            bytes === undefined
              ? undefined
              : yield* Effect.try({
                  try: () =>
                    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
                  catch: (error) =>
                    objectStoreError(
                      "object_store_io_failed",
                      "Object store object is not valid UTF-8.",
                      {
                        namespace: request.namespace,
                        contentAddress: request.contentAddress,
                        cause: error,
                      },
                    ),
                })
          if (content === undefined) {
            return yield* Effect.fail(
              objectStoreError(
                "object_store_object_missing",
                "Object store object not found.",
                {
                  namespace: request.namespace,
                  contentAddress: request.contentAddress,
                },
              ),
            )
          }
          return content
        }),
      read: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const bytes = yield* readBytes(request)
          return bytes === undefined
            ? undefined
            : yield* Effect.try({
                try: () =>
                  new TextDecoder("utf-8", { fatal: true }).decode(bytes),
                catch: (error) =>
                  objectStoreError(
                    "object_store_io_failed",
                    "Object store object is not valid UTF-8.",
                    {
                      namespace: request.namespace,
                      contentAddress: request.contentAddress,
                      cause: error,
                    },
                  ),
              })
        }),
      getBytes: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const bytes = yield* readBytes(request)
          if (bytes === undefined) {
            return yield* Effect.fail(
              objectStoreError(
                "object_store_object_missing",
                "Object store object not found.",
                {
                  namespace: request.namespace,
                  contentAddress: request.contentAddress,
                },
              ),
            )
          }
          return bytes
        }),
      readBytes: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          return yield* readBytes(request)
        }),
      has: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          return yield* fileSystem
            .exists(
              objectFilePath(state, request.namespace, request.contentAddress),
            )
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to inspect object store object.",
                ),
              ),
            )
        }),
      hold: (input) =>
        decodeRead(input).pipe(
          Effect.flatMap((request) =>
            refreshed(
              objectFilePath(state, request.namespace, request.contentAddress),
            ),
          ),
        ),
      list: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeList(input)
          if (
            request.among === undefined &&
            request.writtenBeforeMs === undefined
          )
            return yield* listNamespaceAddresses(state, request.namespace)
          const writtenBeforeMs =
            request.writtenBeforeMs ?? Number.POSITIVE_INFINITY
          const written = yield* Effect.forEach(
            request.among ??
              (yield* listNamespaceAddresses(state, request.namespace)),
            (address) =>
              writtenAtMs(
                objectFilePath(state, request.namespace, address),
              ).pipe(
                Effect.map((at) =>
                  at < writtenBeforeMs && at !== Number.POSITIVE_INFINITY
                    ? [address]
                    : [],
                ),
              ),
            { concurrency: LIST_STAT_CONCURRENCY },
          )
          return written.flat()
        }),
      stat: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const filePath = objectFilePath(
            state,
            request.namespace,
            request.contentAddress,
          )
          const exists = yield* fileSystem
            .exists(filePath)
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to inspect object store object.",
                ),
              ),
            )
          if (!exists) return undefined
          const info = yield* fileSystem
            .stat(filePath)
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to stat object store object.",
                ),
              ),
            )
          const storedAt = Option.getOrUndefined(info.mtime)
          if (storedAt === undefined) {
            return yield* Effect.fail(
              objectStoreError(
                "object_store_stat_unavailable",
                "Object store object has no stored-at timestamp.",
                {
                  namespace: request.namespace,
                  contentAddress: request.contentAddress,
                },
              ),
            )
          }
          return yield* objectStat({
            namespace: request.namespace,
            contentAddress: request.contentAddress,
            bytes: Number(info.size),
            storedAtMs: storedAt.getTime(),
          })
        }),
      collectGarbage: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeGc(input)
          const live = new Set(request.live)
          const addresses =
            request.onlyContentAddresses ??
            (yield* listNamespaceAddresses(state, request.namespace))
          const reclaimed: ObjectStoreContentAddress[] = []
          const keepWrittenSinceMs = request.keepWrittenSinceMs
          if (keepWrittenSinceMs !== undefined)
            yield* fileSystem
              .makeDirectory(collectingRoot, { recursive: true })
              .pipe(Effect.mapError(io("Unable to prepare object collection.")))
          for (const address of addresses) {
            if (live.has(address)) continue
            const filePath = objectFilePath(state, request.namespace, address)
            if (keepWrittenSinceMs === undefined) {
              yield* fileSystem
                .remove(filePath, { force: true })
                .pipe(
                  Effect.mapError(io("Unable to reclaim object store object.")),
                )
              reclaimed.push(address)
              continue
            }
            if ((yield* writtenAtMs(filePath)) >= keepWrittenSinceMs) continue
            const collecting = yield* stagingFile.pipe(
              Effect.map((staged) =>
                path.join(collectingRoot, path.basename(staged)),
              ),
            )
            const moved = yield* fileSystem.rename(filePath, collecting).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
            if (!moved) continue
            if ((yield* writtenAtMs(collecting)) >= keepWrittenSinceMs) {
              const restored = yield* fileSystem
                .exists(filePath)
                .pipe(Effect.orElseSucceed(() => true))
              yield* restored
                ? fileSystem
                    .remove(collecting, { force: true })
                    .pipe(Effect.ignore)
                : fileSystem
                    .rename(collecting, filePath)
                    .pipe(
                      Effect.mapError(
                        io(
                          "Unable to keep an object written while it was collected.",
                        ),
                      ),
                    )
              continue
            }
            yield* fileSystem
              .remove(collecting, { force: true })
              .pipe(
                Effect.mapError(io("Unable to reclaim object store object.")),
              )
            reclaimed.push(address)
          }
          return yield* gcReport({
            namespace: request.namespace,
            scanned: addresses.length,
            reclaimed,
          })
        }),
    })
  })
}

export function objectStoreFileLayer(options: ObjectStoreFileOptions) {
  return Layer.effect(ObjectStoreService, makeFileObjectStore(options)).pipe(
    Layer.provide(BunFileSystem.layer),
    Layer.provide(BunPath.layer),
  )
}

interface MemoryObject {
  readonly content: Uint8Array
  readonly storedAtMs: number
  readonly mediaType?: string
}

export function makeMemoryObjectStore(): Effect.Effect<
  ObjectStoreServiceApi,
  never,
  Crypto.Crypto | EffectFileSystem
> {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const objects = yield* Ref.make(
      new Map<string, Map<ObjectStoreContentAddress, MemoryObject>>(),
    )

    const namespaceObjects = (namespace: string) =>
      Ref.get(objects).pipe(
        Effect.map(
          (current) =>
            current.get(namespace) ??
            new Map<ObjectStoreContentAddress, MemoryObject>(),
        ),
      )

    const fileSystem = yield* FileSystem
    const storeBytes = (input: {
      readonly namespace: string
      readonly content: Uint8Array
      readonly mediaType?: string
    }) =>
      Effect.gen(function* () {
        const contentAddress = yield* objectStoreSha256BytesAddress(
          input.content,
        ).pipe(Effect.provideService(Crypto.Crypto, crypto))
        const storedAtMs = yield* Clock.currentTimeMillis
        yield* Ref.update(objects, (current) => {
          const next = new Map(current)
          const namespaceMap = new Map(next.get(input.namespace) ?? [])
          const held = namespaceMap.get(contentAddress)
          if (held !== undefined)
            namespaceMap.set(contentAddress, { ...held, storedAtMs })
          if (!namespaceMap.has(contentAddress)) {
            namespaceMap.set(contentAddress, {
              content: new Uint8Array(input.content),
              storedAtMs,
              ...(input.mediaType ? { mediaType: input.mediaType } : {}),
            })
          }
          next.set(input.namespace, namespaceMap)
          return next
        })
        return yield* objectRef({
          namespace: input.namespace,
          contentAddress,
          bytes: input.content.byteLength,
          ...(input.mediaType ? { mediaType: input.mediaType } : {}),
        })
      })
    const storedObject = (request: {
      readonly namespace: string
      readonly contentAddress: ObjectStoreContentAddress
    }) =>
      namespaceObjects(request.namespace).pipe(
        Effect.flatMap((namespaceMap) => {
          const stored = namespaceMap.get(request.contentAddress)
          return stored
            ? Effect.succeed(stored)
            : Effect.fail(
                objectStoreError(
                  "object_store_object_missing",
                  "Object store object not found.",
                  {
                    namespace: request.namespace,
                    contentAddress: request.contentAddress,
                  },
                ),
              )
        }),
      )

    return ObjectStoreService.of({
      put: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePut(input)
          const contentAddress = yield* objectStoreSha256Address(
            request.content,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const storedAtMs = yield* Clock.currentTimeMillis
          yield* Ref.update(objects, (current) => {
            const next = new Map(current)
            const namespaceMap = new Map(next.get(request.namespace) ?? [])
            const held = namespaceMap.get(contentAddress)
            if (held !== undefined)
              namespaceMap.set(contentAddress, { ...held, storedAtMs })
            if (!namespaceMap.has(contentAddress)) {
              namespaceMap.set(contentAddress, {
                content: textEncoder.encode(request.content),
                storedAtMs,
                ...(request.mediaType ? { mediaType: request.mediaType } : {}),
              })
            }
            next.set(request.namespace, namespaceMap)
            return next
          })
          return yield* objectRef({
            namespace: request.namespace,
            contentAddress,
            bytes: objectStoreTextByteLength(request.content),
            ...(request.mediaType ? { mediaType: request.mediaType } : {}),
          })
        }),
      putBytes: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePutBytes(input)
          const contentAddress = yield* objectStoreSha256BytesAddress(
            request.content,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto))
          const storedAtMs = yield* Clock.currentTimeMillis
          yield* Ref.update(objects, (current) => {
            const next = new Map(current)
            const namespaceMap = new Map(next.get(request.namespace) ?? [])
            const held = namespaceMap.get(contentAddress)
            if (held !== undefined)
              namespaceMap.set(contentAddress, { ...held, storedAtMs })
            if (!namespaceMap.has(contentAddress)) {
              namespaceMap.set(contentAddress, {
                content: new Uint8Array(request.content),
                storedAtMs,
                ...(request.mediaType ? { mediaType: request.mediaType } : {}),
              })
            }
            next.set(request.namespace, namespaceMap)
            return next
          })
          return yield* objectRef({
            namespace: request.namespace,
            contentAddress,
            bytes: request.content.byteLength,
            ...(request.mediaType ? { mediaType: request.mediaType } : {}),
          })
        }),
      putFile: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePutFile(input)
          const content = yield* fileSystem
            .readFile(request.sourcePath)
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to read object store source file.",
                ),
              ),
            )
          return yield* storeBytes({
            namespace: request.namespace,
            content,
            ...(request.mediaType ? { mediaType: request.mediaType } : {}),
          })
        }),
      putAll: (input) =>
        Effect.gen(function* () {
          const request = yield* decodePutAll(input)
          yield* Effect.forEach(
            request.objects,
            (object) =>
              storeBytes({
                namespace: request.namespace,
                content: object.content,
              }).pipe(
                Effect.flatMap((ref) =>
                  ref.contentAddress === object.contentAddress
                    ? Effect.void
                    : Effect.fail(contentMismatch(object.contentAddress)),
                ),
              ),
            { discard: true },
          )
        }),
      openWriter: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeOpenWriter(input)
          const chunks = yield* Ref.make<ReadonlyArray<Uint8Array>>([])
          return {
            append: (bytes: Uint8Array) =>
              Ref.update(chunks, (current) => [
                ...current,
                new Uint8Array(bytes),
              ]),
            commit: Effect.gen(function* () {
              const parts = yield* Ref.get(chunks)
              const content = new Uint8Array(
                parts.reduce((total, part) => total + part.byteLength, 0),
              )
              let offset = 0
              for (const part of parts) {
                content.set(part, offset)
                offset += part.byteLength
              }
              return yield* storeBytes({
                namespace: request.namespace,
                content,
                ...(request.mediaType ? { mediaType: request.mediaType } : {}),
              })
            }),
          }
        }),
      copyTo: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeCopyTo(input)
          const stored = yield* storedObject(request)
          yield* fileSystem
            .writeFile(request.targetPath, stored.content)
            .pipe(
              Effect.mapError(
                mapObjectStoreError(
                  "object_store_io_failed",
                  "Unable to copy object store object.",
                ),
              ),
            )
        }),
      readRange: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeReadRange(input)
          const stored = yield* storedObject(request)
          return stored.content.slice(
            request.offset,
            request.offset + request.maxBytes,
          )
        }),
      availableBytes: Effect.succeed(Number.MAX_SAFE_INTEGER),
      get: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const stored = (yield* namespaceObjects(request.namespace)).get(
            request.contentAddress,
          )
          if (!stored) {
            return yield* Effect.fail(
              objectStoreError(
                "object_store_object_missing",
                "Object store object not found.",
                {
                  namespace: request.namespace,
                  contentAddress: request.contentAddress,
                },
              ),
            )
          }
          return new TextDecoder("utf-8", { fatal: true }).decode(
            stored.content,
          )
        }),
      read: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const stored = (yield* namespaceObjects(request.namespace)).get(
            request.contentAddress,
          )
          if (!stored) return undefined
          return new TextDecoder("utf-8", { fatal: true }).decode(
            stored.content,
          )
        }),
      getBytes: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const stored = (yield* namespaceObjects(request.namespace)).get(
            request.contentAddress,
          )
          if (!stored) {
            return yield* Effect.fail(
              objectStoreError(
                "object_store_object_missing",
                "Object store object not found.",
              ),
            )
          }
          return new Uint8Array(stored.content)
        }),
      readBytes: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const stored = (yield* namespaceObjects(request.namespace)).get(
            request.contentAddress,
          )
          return stored ? new Uint8Array(stored.content) : undefined
        }),
      has: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          return (yield* namespaceObjects(request.namespace)).has(
            request.contentAddress,
          )
        }),
      hold: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const namespaceMap = yield* namespaceObjects(request.namespace)
          const stored = namespaceMap.get(request.contentAddress)
          if (stored === undefined) return false
          const now = yield* Clock.currentTimeMillis
          yield* Ref.update(objects, (current) => {
            const next = new Map(current)
            next.set(
              request.namespace,
              new Map(namespaceMap).set(request.contentAddress, {
                ...stored,
                storedAtMs: now,
              }),
            )
            return next
          })
          return true
        }),
      list: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeList(input)
          const writtenBeforeMs =
            request.writtenBeforeMs ?? Number.POSITIVE_INFINITY
          const among =
            request.among === undefined ? undefined : new Set(request.among)
          return [...(yield* namespaceObjects(request.namespace))]
            .flatMap(([address, stored]) =>
              stored.storedAtMs < writtenBeforeMs &&
              (among === undefined || among.has(address))
                ? [address]
                : [],
            )
            .sort((left, right) => left.localeCompare(right))
        }),
      stat: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeRead(input)
          const stored = (yield* namespaceObjects(request.namespace)).get(
            request.contentAddress,
          )
          if (!stored) return undefined
          return yield* objectStat({
            namespace: request.namespace,
            contentAddress: request.contentAddress,
            bytes: stored.content.byteLength,
            storedAtMs: stored.storedAtMs,
          })
        }),
      collectGarbage: (input) =>
        Effect.gen(function* () {
          const request = yield* decodeGc(input)
          const keepWrittenSinceMs =
            request.keepWrittenSinceMs ?? Number.POSITIVE_INFINITY
          const namespaceMap = yield* namespaceObjects(request.namespace)
          const considered =
            request.onlyContentAddresses === undefined
              ? undefined
              : new Set(request.onlyContentAddresses)
          const live = new Set(
            [...namespaceMap].flatMap(([address, stored]) =>
              (considered !== undefined && !considered.has(address)) ||
              request.live.includes(address) ||
              stored.storedAtMs >= keepWrittenSinceMs
                ? [address]
                : [],
            ),
          )
          const reclaimed = [...namespaceMap.keys()].filter(
            (address) => !live.has(address),
          )
          yield* Ref.update(objects, (current) => {
            const next = new Map(current)
            const retainedMap = new Map(
              [...namespaceMap.entries()].filter(([address]) =>
                live.has(address),
              ),
            )
            next.set(request.namespace, retainedMap)
            return next
          })
          return yield* gcReport({
            namespace: request.namespace,
            scanned: namespaceMap.size,
            reclaimed,
          })
        }),
    })
  })
}

export const objectStoreMemoryLayer = Layer.effect(
  ObjectStoreService,
  makeMemoryObjectStore(),
).pipe(Layer.provide(BunFileSystem.layer))
