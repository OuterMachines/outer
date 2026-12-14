import {
  byteCount,
  manifestDigest,
  verifyPiece,
  type ByteCount,
} from "@outermachines/volume"
import { reconnectFolderRead } from "#outer-product/folder-edit-data"
import {
  editMethods,
  makeVolumeEditor,
} from "#outer-product/folder-webdav-edit"
import {
  VolumeResultSchema,
  VolumeProofSchema,
  VolumeOwnerMutationSchema,
} from "@outer/gate/contracts/volume"
import { BunHttpServer, BunRuntime } from "@effect/platform-bun"
import { invokeApiOperation } from "@outer/api-client"
import {
  loadApiConnection,
  loadApiCredential,
} from "@outer/api-client/configuration"
import { clientConfigFile } from "@outer/api-client/profiles"
import {
  type CommittedFolderFilesInputSchema,
  CommittedFolderFilesResultSchema,
} from "@outer/gate/contracts/committed-folder-files"
import { FolderFileTargetSchema } from "@outer/gate/contracts/space-resources"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import * as BunServices from "@outer/utils/bun-services"
import { Crypto } from "@outer/utils/crypto"
import {
  Config,
  Equal,
  Console,
  Effect,
  Option,
  Path,
  Redacted,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import {
  FetchHttpClient,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http"
import * as NetAddress from "effect/net/NetAddress"
import { timingSafeEqual } from "node:crypto"

type ListRequest = Extract<
  Schema.Schema.Type<typeof CommittedFolderFilesInputSchema>,
  { action: "list" }
>
type PageRequest = { -readonly [K in keyof ListRequest]: ListRequest[K] }

const methods = "OPTIONS, PROPFIND, GET, HEAD"
const headers = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox",
  dav: "1",
  allow: methods,
}
const empty = (status: number, extra: Record<string, string> = {}) =>
  Response.empty({ status, headers: { ...headers, ...extra } })
const validPath = Schema.is(FolderFileTargetSchema.fields.path)
const property = (path: string, bytes?: ByteCount) => {
  const href =
    "/" +
    path
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/") +
    (bytes === undefined && path !== "" ? "/" : "")
  const properties =
    bytes === undefined
      ? "<D:resourcetype><D:collection/></D:resourcetype>"
      : "<D:resourcetype/><D:getcontentlength>" +
        bytes +
        "</D:getcontentlength>"
  return (
    "<D:response><D:href>" +
    href +
    "</D:href><D:propstat><D:prop>" +
    properties +
    "</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
  )
}
function interval(range: string | undefined, count: ByteCount) {
  const size = byteCount(count)
  if (range === undefined) return { start: 0n, end: size }
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
  if (!match || (!match[1] && !match[2])) return undefined
  const suffix = match[1] ? 0n : BigInt(match[2]!)
  const start = match[1] ? BigInt(match[1]) : suffix > size ? 0n : size - suffix
  const stop = match[1] && match[2] ? BigInt(match[2]) + 1n : size
  const end = stop < size ? stop : size
  return start < end ? { start, end } : undefined
}
const main = Effect.gen(function* () {
  const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
    process.argv[2],
  )
  const writable = process.argv[3] === "--writable-volume"
  if (process.argv.length > (writable ? 4 : 3))
    return yield* Effect.fail(
      new Error("Use a Folder ID and the optional --writable-volume flag."),
    )
  const mounts = yield* Config.Boolean("OUTER_FOLDER_MOUNTS").pipe(
    Config.withDefault(true),
    Effect.mapError(
      () => new Error("Set OUTER_FOLDER_MOUNTS to true or false."),
    ),
  )
  if (!mounts)
    return yield* Effect.fail(
      new Error("New Folder mounts are disabled on this computer."),
    )
  const password = yield* Config.Redacted("OUTER_WEBDAV_PASSWORD")
  if (Redacted.value(password).length < 24)
    return yield* Effect.fail(
      new Error(
        "Supply a separate random WebDAV password of at least 24 characters.",
      ),
    )
  const authorization = new TextEncoder().encode(
    "Basic " +
      Base64.encode(
        new TextEncoder().encode("outer:" + Redacted.value(password)),
      ),
  )
  const userId = process.getuid?.()
  const file = yield* clientConfigFile({
    explicit: undefined,
    environment: process.env,
  })
  const path = yield* Path.Path
  const staging = writable
    ? yield* Config.String("OUTER_VOLUME_STAGING_DIRECTORY").pipe(
        Config.withDefault(path.dirname(file)),
      )
    : path.dirname(file)
  if (writable && !path.isAbsolute(staging))
    return yield* Effect.fail(
      new Error(
        "Set OUTER_VOLUME_STAGING_DIRECTORY to an absolute directory on a disk with space for uploads.",
      ),
    )
  const initial = yield* loadApiConnection({ file, userId })
  const owner = yield* loadApiCredential(initial, userId)
  if (owner.kind !== "computer_local_owner_session")
    return yield* Effect.fail(403)
  const crypto = yield* Crypto
  const isVolume = folderId.startsWith("volume:")
  const request = (body: { readonly [key: string]: Schema.Json }) =>
    Effect.gen(function* () {
      const connection = yield* loadApiConnection({ file, userId })
      const credential = yield* loadApiCredential(connection, userId)
      if (
        credential.kind !== "computer_local_owner_session" ||
        credential.userId !== owner.userId ||
        !Equal.equals(credential.gatewayContext, owner.gatewayContext) ||
        !Equal.equals(credential.entryComputer, owner.entryComputer)
      )
        return yield* Effect.fail(403)
      const response = yield* invokeApiOperation({
        connection,
        credential,
        operationId: isVolume
          ? "spaceFolders.volumes"
          : "spaceFolders.files.committed",
        input: {
          path: { folderId },
          body: isVolume ? { protocol: 1, ...body } : body,
        },
      })
      return isVolume
        ? yield* Schema.decodeUnknownEffect(VolumeResultSchema, {
            onExcessProperty: "error",
          })(response.data)
        : yield* Schema.decodeUnknownEffect(CommittedFolderFilesResultSchema, {
            onExcessProperty: "error",
          })(response.data)
    })
  const call = (body: { readonly [key: string]: Schema.Json }) =>
    Effect.gen(function* () {
      const data = yield* reconnectFolderRead(body.action, request(body))
      if ("_tag" in data)
        return yield* Effect.fail(
          data.code === "not_found"
            ? 404
            : data.code === "unsupported"
              ? 501
              : data.code === "stale_revision" || data.code === "conflict"
                ? 409
                : data.code === "invalid_request"
                  ? 400
                  : 503,
        )
      return data
    })
  const description = yield* call({ action: "describe" })
  const volume = isVolume && "writer" in description ? description : null
  if (writable && !volume)
    return yield* Effect.fail(
      new Error("Only Volumes support a writable desktop view."),
    )
  const server = yield* BunHttpServer.make({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    maxRequestBodySize: writable ? 2 ** 63 : 65536,
    idleTimeout: writable ? 0 : 30,
    disablePreemptiveShutdown: true,
  })
  if (!NetAddress.isInetAddress(server.address))
    return yield* Effect.fail(new Error("No WebDAV address."))
  const host = "127.0.0.1:" + server.address.port
  const editor =
    writable && volume
      ? yield* makeVolumeEditor(
          host,
          (input) => {
            const routed =
              Schema.is(VolumeOwnerMutationSchema)(input) &&
              volume.writer !== volume.here
                ? ({
                    protocol: 1,
                    action: "writeAtHost",
                    mutation: input,
                    destination: volume.writer,
                  } as const)
                : input
            return call(routed).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(VolumeResultSchema, {
                  onExcessProperty: "error",
                }),
              ),
              Effect.mapError((error) =>
                typeof error === "number" ? error : 503,
              ),
            )
          },
          volume.generation,
          volume.writer,
          staging,
        )
      : undefined
  const limit = yield* Semaphore.make(4)
  const handle = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.headers.host !== host || request.headers.origin !== undefined)
      return empty(403)
    const supplied = new TextEncoder().encode(
      request.headers.authorization ?? "",
    )
    if (
      supplied.length !== authorization.length ||
      !timingSafeEqual(supplied, authorization)
    )
      return empty(401, { "www-authenticate": 'Basic realm="Outer Folder"' })
    const method: string = request.method
    if (method === "OPTIONS")
      return empty(
        200,
        editor
          ? { allow: methods + ", " + editMethods, ...editor.counts() }
          : {},
      )
    const edit = method !== "PROPFIND" && method !== "HEAD" && method !== "GET"
    if (edit && !editor) return empty(405)
    const raw = request.url.split("?")[0] ?? ""
    if (!raw.startsWith("/") || /%2f/iu.test(raw)) return empty(400)
    const path = yield* Effect.try({
      try: () => decodeURIComponent(raw.slice(1).replace(/\/$/u, "")),
      catch: () => 400,
    })
    if (raw !== "/" && !validPath(path)) return empty(400)
    if (edit) {
      if (!editor || !path || raw.endsWith("/") || raw !== request.url)
        return empty(400)
      return yield* editor.edit(request, path)
    }
    if (method === "PROPFIND") {
      const depth = request.headers.depth
      if (depth !== "0" && depth !== "1") return empty(403)
      const page = (cursor?: string) => {
        const requestPage: PageRequest = { action: "list", limit: 128 }
        if (path) requestPage.prefix = path
        if (cursor) requestPage.cursor = cursor
        return call(requestPage).pipe(
          Effect.flatMap((data) =>
            "entries" in data && !("kind" in data)
              ? Effect.succeed(data)
              : Effect.fail(503),
          ),
        )
      }
      const first = yield* page().pipe(
        Effect.catchIf(
          (error) => error === 404 && path !== "",
          () =>
            call({ action: "resolve", path }).pipe(
              Effect.flatMap((data) =>
                "integrity" in data ? Effect.succeed(data) : Effect.fail(503),
              ),
            ),
        ),
      )
      const row = (entry: {
        readonly path: string
        readonly kind: string
        readonly bytes?: ByteCount
      }) =>
        property(entry.path, entry.kind === "file" ? entry.bytes : undefined)
      const firstPage = "entries" in first && depth === "1" ? first : undefined
      const context =
        yield* Effect.context<Effect.Services<ReturnType<typeof call>>>()
      const more = firstPage?.nextCursor
        ? Stream.paginate(firstPage.nextCursor, (cursor) =>
            limit
              .withPermits(1)(
                Effect.gen(function* () {
                  const data = yield* page(cursor)
                  if (data.nextCursor === cursor) return yield* Effect.fail(503)
                  return [
                    data.entries.map(row),
                    Option.fromUndefinedOr(data.nextCursor),
                  ] as const
                }),
              )
              .pipe(Effect.provide(context)),
          )
        : Stream.empty
      const xml = Stream.make(
        '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">',
        property(path, "integrity" in first ? first.bytes : undefined),
        ...(firstPage?.entries.map(row) ?? []),
      ).pipe(
        Stream.concat(more),
        Stream.concat(Stream.make("</D:multistatus>")),
        Stream.encodeText,
      )
      return Response.stream(xml, {
        status: 207,
        headers,
        contentType: "application/xml",
      })
    }
    if (path === "" || raw.endsWith("/")) return empty(404)
    const pin = yield* call({ action: "resolve", path })
    if (!("integrity" in pin)) return empty(503)
    const etag =
      editor && pin.file.revision.mode === "volume"
        ? '"' + pin.file.revision.revision + '"'
        : '"' +
          (pin.integrity.kind === "file"
            ? pin.integrity.digest
            : pin.integrity.manifestDigest) +
          '"'
    if (
      request.headers["if-match"] &&
      request.headers["if-match"] !== etag &&
      request.headers["if-match"] !== "*"
    )
      return empty(412)
    if (
      request.headers["if-none-match"] === etag ||
      request.headers["if-none-match"] === "*"
    )
      return empty(304, { etag })
    const range =
      request.headers["if-range"] && request.headers["if-range"] !== etag
        ? undefined
        : request.headers.range
    const selected = interval(range, pin.bytes)
    if (!selected)
      return empty(416, { "content-range": "bytes */" + pin.bytes })
    const { start, end } = selected
    const status = range === undefined ? 200 : 206
    const meta = {
      ...headers,
      etag,
      "accept-ranges": "bytes",
      "content-length": String(end - start),
      ...(range === undefined
        ? {}
        : {
            "content-range":
              "bytes " + start + "-" + (end - 1n) + "/" + pin.bytes,
          }),
    }
    if (method === "HEAD") return Response.empty({ status, headers: meta })
    if (
      pin.integrity.kind === "verified_ranges" ||
      byteCount(pin.bytes) > 4194304n
    ) {
      const version = pin.file.revision
      const revision = version.mode === "volume" ? version.revision : undefined
      if (isVolume !== (revision !== undefined)) return empty(503)
      const reply = yield* call(
        revision === undefined
          ? { action: "manifest", resolved: pin }
          : { action: "manifest", revision },
      )
      if (!("manifest" in reply)) return empty(503)
      const { manifest } = reply
      if (manifest.bytes !== pin.bytes) return empty(502)
      if (
        pin.integrity.kind === "verified_ranges" &&
        (manifest.chunkBytes !== pin.integrity.chunkBytes ||
          manifestDigest(manifest) !== pin.integrity.manifestDigest)
      )
        return empty(502)
      if (!pin.bytes) return Response.empty({ status, headers: meta })
      const width = BigInt(manifest.chunkBytes)
      const first = Number(start / width)
      const last = Number((end - 1n) / width)
      const context =
        yield* Effect.context<Effect.Services<ReturnType<typeof call>>>()
      const stream = Stream.range(first, last, 1).pipe(
        Stream.mapEffect((index) =>
          limit
            .withPermits(1)(
              Effect.gen(function* () {
                const piece = yield* call(
                  revision === undefined
                    ? { action: "piece", resolved: pin, index }
                    : { action: "read", revision, index },
                )
                if (
                  !("index" in piece) ||
                  !("dataBase64" in piece) ||
                  typeof piece.dataBase64 !== "string" ||
                  piece.index !== index
                )
                  return yield* Effect.fail(502)
                const data = Base64.decode(piece.dataBase64)
                if (data._tag === "Failure") return yield* Effect.fail(502)
                yield* verifyPiece(
                  manifest,
                  index,
                  data.success,
                  "proof" in piece
                    ? yield* Schema.decodeUnknownEffect(VolumeProofSchema)(
                        piece.proof,
                      )
                    : undefined,
                )
                const offset = BigInt(index) * width
                return data.success.subarray(
                  start > offset ? Number(start - offset) : 0,
                  end < offset + width
                    ? Number(end - offset)
                    : data.success.length,
                )
              }),
            )
            .pipe(Effect.provide(context)),
        ),
      )
      return Response.stream(stream, { status, headers: meta })
    }
    const data = yield* call({
      action: "read",
      resolved: pin,
      range: { offset: 0, length: pin.bytes },
    })
    if (!("dataBase64" in data)) return empty(503)
    const decoded = Base64.decode(data.dataBase64)
    if (decoded._tag === "Failure") return empty(502)
    const bytes = decoded.success
    if (
      bytes.byteLength !== pin.bytes ||
      "sha256:" + Hex.encode(yield* crypto.digest("SHA-256", bytes)) !==
        pin.integrity.digest
    )
      return empty(502)
    return Response.uint8Array(bytes.subarray(Number(start), Number(end)), {
      status,
      headers: meta,
    })
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(empty(typeof error === "number" ? error : 503)),
    ),
  )
  yield* server.serve(limit.withPermits(1)(handle))
  yield* Console.log("http://" + host + "/")
  return yield* Effect.never
})
BunRuntime.runMain(
  main.pipe(
    Effect.scoped,
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(BunServices.layer),
  ),
)
