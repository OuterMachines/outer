import {
  FolderFileTargetSchema,
  type ResolvedFolderFile,
} from "@outer/gate/contracts/space-resources"
import { Crypto } from "@outer/utils/crypto"
import { Clock, Console, Effect, Option, Schema, Semaphore } from "effect"
import {
  HttpServerResponse as Response,
  type HttpServerRequest,
} from "effect/http"
import {
  type EditVolume,
  editIdentity,
  receiveUpload,
  moveUpload,
  publishUpload,
} from "#outer-product/folder-edit-data"

type Request = HttpServerRequest.HttpServerRequest
type Lease = {
  readonly token: string
  readonly until: number
  readonly revision: string
}
type Condition = { readonly token?: string; readonly etag?: string }
export const editMethods = "PUT, MOVE, DELETE, LOCK, UNLOCK"
const privateHeaders = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
}
const answer = (status: number, headers: Record<string, string> = {}) =>
  Response.empty({ status, headers: { ...privateHeaders, ...headers } })
const validPath = Schema.is(FolderFileTargetSchema.fields.path)
const quoted = (revision: string) => '"' + revision + '"'
const revisionOf = (pin: ResolvedFolderFile | null) =>
  pin?.file.revision.mode === "volume" ? pin.file.revision.revision : null
const localPath = (host: string, value: string) =>
  Effect.try({
    try: () => {
      const prefix = "http://" + host + "/"
      if (!value.startsWith(prefix) || /[%]2f|[%]5c|[?#]/iu.test(value))
        return ""
      const decoded = decodeURIComponent(value.slice(prefix.length))
      return validPath(decoded) ? decoded : ""
    },
    catch: () => 400,
  })
function conditions(
  request: Request,
  host: string,
  path: string,
  target: string,
) {
  return Effect.gen(function* () {
    const result = new Map<string, Condition>()
    const input = request.headers.if
    if (!input) return result
    const expression =
      /(?:<([^<>\s]+)>\s*)?\(\s*(?:<(opaquelocktoken:[a-f0-9-]{36})>|\[("sha256:[a-f0-9]{64}")\])\s*\)\s*/uy
    let offset = 0
    while (offset < input.length) {
      const part = expression.exec(input)
      if (!part) return yield* Effect.fail(412)
      const resource = part[1] ? yield* localPath(host, part[1]) : path
      if (
        !resource ||
        (resource !== path && resource !== target) ||
        result.has(resource)
      )
        return yield* Effect.fail(412)
      if (part[2]) result.set(resource, { token: part[2] })
      else if (part[3]) result.set(resource, { etag: part[3] })
      else return yield* Effect.fail(412)
      offset = expression.lastIndex
    }
    return result
  })
}
function requireVersion(
  request: Request,
  current: string | null,
  lease: Lease | undefined,
  condition: Condition | undefined,
  isDestination: boolean,
) {
  return Effect.gen(function* () {
    if (lease && lease.token !== condition?.token)
      return yield* Effect.fail(423)
    if ((condition?.token && !lease) || (lease && lease.revision !== current))
      return yield* Effect.fail(412)
    const match = isDestination ? undefined : request.headers["if-match"]
    const absent = isDestination ? undefined : request.headers["if-none-match"]
    if (absent && (absent !== "*" || current !== null))
      return yield* Effect.fail(412)
    const expected = current === null ? undefined : quoted(current)
    if (match && (!current || (match !== "*" && match !== expected)))
      return yield* Effect.fail(412)
    if (condition?.etag && condition.etag !== expected)
      return yield* Effect.fail(412)
    if (
      current !== null &&
      !lease &&
      match !== expected &&
      condition?.etag !== expected
    )
      return yield* Effect.fail(428)
    return yield* Effect.void
  })
}
function lockReply(lease: Lease, seconds: number) {
  return Response.text(
    '<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock>' +
      "<D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth>" +
      "<D:timeout>Second-" +
      String(seconds) +
      "</D:timeout><D:locktoken><D:href>" +
      lease.token +
      "</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>",
    {
      status: 200,
      headers: {
        ...privateHeaders,
        "lock-token": "<" + lease.token + ">",
        timeout: "Second-" + String(seconds),
      },
      contentType: "application/xml",
    },
  )
}
export function makeVolumeEditor<R>(
  host: string,
  call: EditVolume<R>,
  generation: number,
  writer: string,
  uploadDirectory: string,
) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto
    const serial = yield* Semaphore.make(1)
    const leases = new Map<string, Lease>()
    const pending = new Set<string>()
    const counts = () => ({
      "x-outer-active-writers": String(pending.size),
      "x-outer-locks": String(leases.size),
    })
    yield* Effect.addFinalizer(() =>
      pending.size
        ? Console.warn(
            "Volume writes that require a status check",
            Array.from(pending),
          )
        : Effect.void,
    )
    const resolve = (path: string) =>
      call({ protocol: 1, action: "resolve", path }).pipe(
        Effect.flatMap((result) =>
          "integrity" in result && result.file.revision.mode === "volume"
            ? Effect.succeed(result)
            : Effect.fail(409),
        ),
        Effect.catchIf(
          (error) => error === 404,
          () => Effect.succeed(null),
        ),
      )
    const apply = (request: Request, path: string) =>
      Effect.gen(function* () {
        const method: string = request.method
        if (!["PUT", "MOVE", "DELETE", "LOCK", "UNLOCK"].includes(method))
          return answer(405)
        if (request.headers["content-range"] !== undefined) return answer(400)
        const info = yield* call({ protocol: 1, action: "describe" })
        if (
          !("writer" in info) ||
          info.writer !== writer ||
          info.generation !== generation ||
          info.moves.some((m) => m.state === "switching")
        )
          return answer(409)
        const now = yield* Clock.currentTimeMillis
        for (const [name, current] of leases)
          if (current.until <= now) leases.delete(name)
        const target =
          method === "MOVE"
            ? yield* localPath(host, request.headers.destination ?? "")
            : path
        if (!target || (method === "MOVE" && target === path))
          return answer(400)
        const checked = yield* conditions(request, host, path, target)
        const lease = leases.get(path)
        if (method === "UNLOCK") {
          if (
            !lease ||
            request.headers["lock-token"] !== "<" + lease.token + ">"
          )
            return answer(409)
          leases.delete(path)
          return answer(204)
        }
        const pin = yield* resolve(path)
        const current = revisionOf(pin)
        if (!current && method !== "PUT") return answer(404)
        if (method === "LOCK") {
          if (!current) return answer(404)
          if (request.headers.depth && request.headers.depth !== "0")
            return answer(400)
          if (
            request.headers["if-match"] &&
            request.headers["if-match"] !== quoted(current)
          )
            return answer(412)
          const condition = checked.get(path)
          if (lease && lease.token !== condition?.token) return answer(423)
          if (
            (lease && lease.revision !== current) ||
            (!lease && condition?.token) ||
            (condition?.etag && condition.etag !== quoted(current))
          )
            return answer(412)
          if (!lease) {
            if (leases.size >= 128) return answer(507)
            const length = Number(request.headers["content-length"])
            if (!Number.isSafeInteger(length) || length <= 0 || length > 8192)
              return answer(400)
            const xml = yield* request.text
            if (
              xml.includes("<!") ||
              !/<(?:[\w-]+:)?exclusive\b/u.test(xml) ||
              !/<(?:[\w-]+:)?write\b/u.test(xml) ||
              /<(?:[\w-]+:)?shared\b/u.test(xml)
            )
              return answer(400)
          }
          const seconds = Math.min(
            300,
            Math.max(
              1,
              Number(
                /^Second-(\d+)$/iu.exec(request.headers.timeout ?? "")?.[1] ??
                  300,
              ),
            ),
          )
          const next = {
            token:
              lease?.token ?? "opaquelocktoken:" + (yield* crypto.randomUUIDv4),
            until: now + 1000 * seconds,
            revision: current,
          }
          leases.set(path, next)
          return lockReply(next, seconds)
        }
        yield* requireVersion(request, current, lease, checked.get(path), false)
        const commitId = yield* editIdentity
        if (method === "DELETE") {
          if (!current) return answer(404)
          const result = yield* call({
            protocol: 1,
            action: "delete",
            path,
            expected: current,
            operationId: commitId,
            generation,
          })
          if (
            !("kind" in result) ||
            result.kind !== "removed" ||
            result.operationId !== commitId
          )
            return answer(503)
          leases.delete(path)
          return answer(204)
        }
        const expected =
          method === "MOVE" ? revisionOf(yield* resolve(target)) : current
        if (method === "MOVE") {
          const overwrite = request.headers.overwrite ?? "T"
          if (overwrite !== "T" && overwrite !== "F") return answer(400)
          if (expected && overwrite === "F") return answer(412)
          yield* requireVersion(
            request,
            expected,
            leases.get(target),
            checked.get(target),
            true,
          )
        }
        pending.add(commitId)
        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            const upload =
              method === "MOVE" && pin
                ? yield* moveUpload(call, pin)
                : yield* receiveUpload(request, commitId, uploadDirectory)
            if (method === "MOVE" && (!pin || !current))
              return yield* Effect.fail(404)
            yield* publishUpload(call, {
              ...upload,
              path: target,
              expected,
              generation,
              commitId,
              ...(method === "MOVE" && current
                ? { source: { path, revision: current } }
                : {}),
            })
            if (path !== target) leases.delete(path)
            const held = leases.get(target)
            if (held) leases.set(target, { ...held, revision: commitId })
            return answer(expected ? 204 : 201, { etag: quoted(commitId) })
          }),
        ).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              answer(typeof error === "number" ? error : 503, {
                "x-outer-commit-id": commitId,
              }),
            ),
          ),
        )
        pending.delete(commitId)
        return result
      })
    const edit = (request: Request, path: string) =>
      serial
        .withPermitsIfAvailable(1)(apply(request, path))
        .pipe(Effect.map((reply) => Option.getOrElse(reply, () => answer(423))))
    return { edit, counts }
  })
}
