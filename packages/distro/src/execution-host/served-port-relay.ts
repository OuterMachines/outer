import type {
  PlacePortConnection,
  PlacePortDial,
  PlacePortRefusal,
} from "@outer/services/place"
import { WEB_GATEWAY_PHYSICAL_SESSION_REMEMBER_COOKIE } from "#outer/gateway/http/routes/web-gateway-physical-session"
import { Cause, Data, Deferred, Effect, Exit, Queue, Scope } from "effect"
import { Buffer } from "node:buffer"
import * as Net from "node:net"

export class ServedPortListenFailed extends Data.TaggedError(
  "ServedPortListenFailed",
)<{ readonly message: string; readonly cause?: unknown }> {}

class ServedPortUnframed extends Data.TaggedError("ServedPortUnframed")<{
  readonly message: string
}> {}

class ServedPortPersonLeft extends Data.TaggedError("ServedPortPersonLeft")<{
  readonly message: string
}> {}

const personLeft = new ServedPortPersonLeft({
  message:
    "The person's connection to the port closed before the port finished.",
})

const personReset = new ServedPortPersonLeft({
  message: "The person's connection to the port was reset.",
})

const RESET = "reset"

const CLIENT_HIGH_WATER_BYTES = 1_048_576
const CLIENT_LOW_WATER_BYTES = 262_144
const CLIENT_WRITE_BYTES = 524_288
const REQUEST_HEAD_MAX_BYTES = 65_536
const RESPONSE_HEAD_MAX_BYTES = 65_536
const CHUNK_LINE_MAX_BYTES = 1_024
const REQUEST_HEAD_WAIT = "30 seconds"
const HEAD_END = new Uint8Array([13, 10, 13, 10])
const CR = 13
const LF = 10
const EMPTY = new Uint8Array(0)
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u
const CONTENT_LENGTH = /^\d{1,15}$/u
const CHUNK_SIZE = /^([0-9A-Fa-f]{1,13})(?:[ \t]*;.*)?$/u
const RESPONSE_STATUS = /^HTTP\/1\.[01] ([1-5]\d\d)(?: .*)?$/u

export const SERVED_PORT_COOKIE_PREFIX = "outer_port_"

export type ServedPortRequestHead = {
  readonly method: string
  readonly target: string
  readonly version: string
  readonly headers: ReadonlyArray<readonly [string, string]>
}

export type ServedPortAdmission =
  | { readonly kind: "pass"; readonly head: ServedPortRequestHead }
  | {
      readonly kind: "answer"
      readonly status: number
      readonly headers: ReadonlyArray<readonly [string, string]>
      readonly body: string
    }

export type ServedPortEntrance = {
  readonly admit: (
    head: ServedPortRequestHead,
    caller: { readonly address: string },
  ) => Effect.Effect<ServedPortAdmission>
}

const indexOfHeadEnd = (bytes: Uint8Array) => {
  for (let index = 0; index + 3 < bytes.byteLength; index += 1)
    if (
      bytes[index] === HEAD_END[0] &&
      bytes[index + 1] === HEAD_END[1] &&
      bytes[index + 2] === HEAD_END[2] &&
      bytes[index + 3] === HEAD_END[3]
    )
      return index
  return -1
}

const concatenate = (left: Uint8Array, right: Uint8Array) => {
  const joined = new Uint8Array(left.byteLength + right.byteLength)
  joined.set(left, 0)
  joined.set(right, left.byteLength)
  return joined
}

const latin1Text = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "latin1",
  )

const latin1Bytes = (text: string) =>
  new Uint8Array(Buffer.from(text, "latin1"))

const printable = (text: string) => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if ((code < 32 && code !== 9) || code === 127) return false
  }
  return true
}

const parseRequestHead = (text: string): ServedPortRequestHead | undefined => {
  if (!printable(text.replaceAll("\r\n", ""))) return undefined
  const lines = text.split("\r\n")
  const [method, target, version, extra] = (lines[0] ?? "").split(" ")
  if (
    method === undefined ||
    target === undefined ||
    version === undefined ||
    extra !== undefined ||
    target.length === 0 ||
    !/^[A-Z]{3,10}$/u.test(method) ||
    !/^HTTP\/1\.[01]$/u.test(version)
  )
    return undefined
  const headers: Array<readonly [string, string]> = []
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":")
    const name = line.slice(0, Math.max(colon, 0))
    if (!TOKEN.test(name)) return undefined
    headers.push([name, line.slice(colon + 1).trim()])
  }
  return { method, target, version, headers }
}

const headerValues = (head: ServedPortRequestHead, name: string) =>
  head.headers.flatMap(([key, value]) =>
    key.toLowerCase() === name ? [value] : [],
  )

const headerValue = (head: ServedPortRequestHead, name: string) =>
  headerValues(head, name)[0]

const isOuterCookie = (name: string) => {
  const lower = name.toLowerCase()
  return (
    lower === WEB_GATEWAY_PHYSICAL_SESSION_REMEMBER_COOKIE ||
    lower.startsWith(SERVED_PORT_COOKIE_PREFIX)
  )
}

const withoutOuterCookies = (
  head: ServedPortRequestHead,
): ServedPortRequestHead => ({
  ...head,
  headers: head.headers.flatMap(
    ([key, value]): Array<readonly [string, string]> => {
      if (key.toLowerCase() !== "cookie") return [[key, value]]
      const kept = value
        .split(";")
        .map((part) => part.trim())
        .filter(
          (part) =>
            part.length > 0 && !isOuterCookie(part.split("=")[0]?.trim() ?? ""),
        )
      return kept.length === 0 ? [] : [[key, kept.join("; ")]]
    },
  ),
})

const asksUpgrade = (head: ServedPortRequestHead) =>
  headerValue(head, "upgrade") !== undefined

const presentedAsLocalhost = (
  head: ServedPortRequestHead,
  port: number,
): ServedPortRequestHead => {
  const host = `localhost:${String(port)}`
  const asked = headerValue(head, "host")
  const upgrade = asksUpgrade(head)
  const sameOrigin = (value: string) => {
    if (!URL.canParse(value) || asked === undefined) return undefined
    const url = new URL(value)
    if (url.host !== asked) return undefined
    url.protocol = "http:"
    url.host = host
    return value.endsWith("/") || url.pathname !== "/"
      ? url.toString()
      : url.toString().replace(/\/$/u, "")
  }
  const headers = head.headers.flatMap(
    ([key, value]): Array<readonly [string, string]> => {
      const lower = key.toLowerCase()
      if (lower === "host") return [[key, host]]
      if (lower === "origin" || lower === "referer")
        return [[key, sameOrigin(value) ?? value]]
      if (
        lower === "keep-alive" ||
        lower === "proxy-connection" ||
        lower === "forwarded" ||
        lower.startsWith("x-forwarded-")
      )
        return []
      if (lower === "connection") return upgrade ? [[key, value]] : []
      return [[key, value]]
    },
  )
  return {
    ...head,
    headers: upgrade ? headers : [...headers, ["Connection", "close"]],
  }
}

const encodeHead = (head: ServedPortRequestHead) =>
  latin1Bytes(
    `${head.method} ${head.target} ${head.version}\r\n${head.headers
      .map(([key, value]) => `${key}: ${value}`)
      .join("\r\n")}\r\n\r\n`,
  )

type BodyCut = {
  readonly body: Uint8Array
  readonly done: boolean
  readonly after: Uint8Array
}

type BodyReader = (bytes: Uint8Array) => BodyCut | undefined

const lengthReader = (length: number): BodyReader => {
  let remaining = length
  return (bytes) => {
    const taken = Math.min(remaining, bytes.byteLength)
    remaining -= taken
    return {
      body: bytes.subarray(0, taken),
      done: remaining === 0,
      after: bytes.subarray(taken),
    }
  }
}

const chunkedReader = (): BodyReader => {
  let state:
    | "size"
    | "sizeLf"
    | "data"
    | "dataCr"
    | "dataLf"
    | "lastCr"
    | "lastLf" = "size"
  let line = ""
  let remaining = 0
  return (bytes) => {
    let index = 0
    while (index < bytes.byteLength) {
      if (state === "data") {
        const taken = Math.min(remaining, bytes.byteLength - index)
        index += taken
        remaining -= taken
        if (remaining === 0) state = "dataCr"
        continue
      }
      const byte = bytes[index] ?? 0
      index += 1
      if (state === "size") {
        if (byte === CR) state = "sizeLf"
        else if (line.length >= CHUNK_LINE_MAX_BYTES) return undefined
        else line += String.fromCharCode(byte)
        continue
      }
      if (state === "sizeLf") {
        const size = CHUNK_SIZE.exec(line)?.[1]
        if (byte !== LF || size === undefined || !printable(line))
          return undefined
        remaining = Number.parseInt(size, 16)
        line = ""
        state = remaining === 0 ? "lastCr" : "data"
        continue
      }
      if (byte !== (state === "dataCr" || state === "lastCr" ? CR : LF))
        return undefined
      if (state === "lastLf")
        return {
          body: bytes.subarray(0, index),
          done: true,
          after: bytes.subarray(index),
        }
      state =
        state === "dataCr" ? "dataLf" : state === "lastCr" ? "lastLf" : "size"
    }
    return { body: bytes, done: false, after: EMPTY }
  }
}

const requestBody = (head: ServedPortRequestHead): BodyReader | undefined => {
  const encodings = headerValues(head, "transfer-encoding")
  const lengths = headerValues(head, "content-length")
  if (encodings.length > 0)
    return lengths.length === 0 &&
      head.version === "HTTP/1.1" &&
      encodings.join(",").trim().toLowerCase() === "chunked"
      ? chunkedReader()
      : undefined
  const [length, ...more] = lengths
  if (length === undefined) return lengthReader(0)
  return more.length === 0 && CONTENT_LENGTH.test(length)
    ? lengthReader(Number(length))
    : undefined
}

const responseStatus = (text: string) => {
  const status = RESPONSE_STATUS.exec(text.split("\r\n")[0] ?? "")?.[1]
  return status === undefined ? undefined : Number(status)
}

const closingResponseHead = (text: string) => {
  const [status = "", ...fields] = text.split("\r\n")
  const kept = fields.filter((field) => {
    const name = field.split(":")[0]?.trim().toLowerCase() ?? ""
    return name !== "connection" && name !== "keep-alive"
  })
  return latin1Bytes(
    `${[status, ...kept, "Connection: close"].join("\r\n")}\r\n\r\n`,
  )
}

const encodeAnswer = (
  answer: Extract<ServedPortAdmission, { readonly kind: "answer" }>,
) => {
  const body = new TextEncoder().encode(answer.body)
  const reason =
    answer.status === 302
      ? "Found"
      : answer.status === 400
        ? "Bad Request"
        : answer.status === 403
          ? "Forbidden"
          : answer.status === 401
            ? "Unauthorized"
            : answer.status === 421
              ? "Misdirected Request"
              : answer.status === 502
                ? "Bad Gateway"
                : "Error"
  return concatenate(
    new TextEncoder().encode(
      `HTTP/1.1 ${String(answer.status)} ${reason}\r\n${[
        ...answer.headers,
        ["Content-Length", String(body.byteLength)],
        ["Connection", "close"],
        ["Cache-Control", "no-store"],
      ]
        .map(([key, value]) => `${key}: ${value}`)
        .join("\r\n")}\r\n\r\n`,
    ),
    body,
  )
}

const refusalPage = (refusal: PlacePortRefusal, port: number) =>
  refusal === "nothing_listens"
    ? `Nothing listens on port ${String(port)} in the Task's place yet.`
    : refusal === "timed_out"
      ? `Port ${String(port)} in the Task's place did not answer in time.`
      : `Port ${String(port)} in the Task's place has too many connections open.`

type ClientSide = {
  readonly socket: Net.Socket
  readonly incoming: Queue.Queue<Uint8Array | null | typeof RESET>
  queued: number
}

const clientSide = (socket: Net.Socket) =>
  Effect.gen(function* () {
    const incoming = yield* Queue.unbounded<Uint8Array | null | typeof RESET>()
    const side: ClientSide = { socket, incoming, queued: 0 }
    socket.on("data", (chunk: Buffer) => {
      side.queued += chunk.byteLength
      if (side.queued >= CLIENT_HIGH_WATER_BYTES) socket.pause()
      Queue.offerUnsafe(incoming, new Uint8Array(chunk))
    })
    socket.once("end", () => Queue.offerUnsafe(incoming, null))
    socket.once("close", (hadError: boolean) =>
      Queue.offerUnsafe(incoming, hadError ? RESET : null),
    )
    socket.on("error", () => Queue.offerUnsafe(incoming, RESET))
    if (socket.destroyed || socket.readableEnded)
      Queue.offerUnsafe(incoming, null)
    return side
  })

const takeFromClient = (side: ClientSide) =>
  Effect.gen(function* () {
    const first = yield* Queue.take(side.incoming)
    if (first === RESET) return yield* personReset
    if (first === null) return null
    let chunk = first
    while (chunk.byteLength < CLIENT_WRITE_BYTES) {
      const next = yield* Queue.poll(side.incoming)
      if (next._tag === "None") break
      if (next.value === null || next.value === RESET) {
        Queue.offerUnsafe(side.incoming, next.value)
        break
      }
      chunk = concatenate(chunk, next.value)
    }
    side.queued -= chunk.byteLength
    if (side.queued < CLIENT_LOW_WATER_BYTES && side.socket.isPaused())
      side.socket.resume()
    return chunk
  })

const writeToClient = (socket: Net.Socket, bytes: Uint8Array) =>
  Effect.callback<void, ServedPortPersonLeft>((resume) => {
    if (socket.destroyed) {
      resume(Effect.fail(personLeft))
      return Effect.void
    }
    if (socket.write(bytes)) {
      resume(Effect.void)
      return Effect.void
    }
    const cleanup = () => {
      socket.off("drain", drained)
      socket.off("close", closed)
      socket.off("error", closed)
    }
    const drained = () => {
      cleanup()
      resume(Effect.void)
    }
    const closed = () => {
      cleanup()
      resume(Effect.fail(personLeft))
    }
    socket.once("drain", drained)
    socket.once("close", closed)
    socket.once("error", closed)
    return Effect.sync(cleanup)
  })

const closedByPerson = (side: ClientSide) =>
  Effect.callback<never, ServedPortPersonLeft>((resume) => {
    const closed = () => resume(Effect.fail(personLeft))
    if (side.socket.destroyed) {
      closed()
      return Effect.void
    }
    side.socket.once("close", closed)
    return Effect.sync(() => {
      side.socket.off("close", closed)
    })
  })

const resetOnFailure =
  (side: ClientSide, connection: PlacePortConnection) =>
  <A, E, R>(relay: Effect.Effect<A, E, R>) =>
    relay.pipe(
      Effect.onExit((exit) =>
        Effect.andThen(
          Effect.sync(() => {
            if (side.socket.destroyed) return
            if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
              side.socket.resetAndDestroy()
            else side.socket.destroy()
          }),
          connection.close,
        ),
      ),
    )

const pump = (side: ClientSide, connection: PlacePortConnection) =>
  Effect.gen(function* () {
    const toPlace = Effect.gen(function* () {
      while (true) {
        const chunk = yield* takeFromClient(side)
        if (chunk === null) {
          yield* connection.end
          return
        }
        yield* connection.write(chunk)
      }
    })
    const toClient = Effect.gen(function* () {
      while (true) {
        const chunk = yield* connection.read
        if (chunk === null) {
          side.socket.end()
          return
        }
        yield* writeToClient(side.socket, chunk)
      }
    })
    yield* Effect.all([toPlace, toClient], {
      concurrency: 2,
      discard: true,
    }).pipe(Effect.raceFirst(closedByPerson(side)))
  }).pipe(resetOnFailure(side, connection), Effect.ignore)

const readHead = (side: ClientSide) =>
  Effect.gen(function* () {
    let buffered = new Uint8Array(0)
    while (buffered.byteLength <= REQUEST_HEAD_MAX_BYTES) {
      const chunk = yield* takeFromClient(side)
      if (chunk === null) return undefined
      buffered = concatenate(buffered, chunk)
      const end = indexOfHeadEnd(buffered)
      if (end >= 0)
        return {
          head: parseRequestHead(latin1Text(buffered.subarray(0, end))),
          rest: buffered.subarray(end + 4),
        }
    }
    return undefined
  }).pipe(
    Effect.timeoutOption(REQUEST_HEAD_WAIT),
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
  )

const answerAndClose = (
  side: ClientSide,
  answer: Extract<ServedPortAdmission, { readonly kind: "answer" }>,
) =>
  writeToClient(side.socket, encodeAnswer(answer)).pipe(
    Effect.andThen(
      Effect.sync(() => {
        side.socket.end()
      }),
    ),
    Effect.ignore,
  )

const forwardRequest = (
  side: ClientSide,
  connection: PlacePortConnection,
  request: {
    readonly head: Uint8Array
    readonly rest: Uint8Array
    readonly body: BodyReader
    readonly upgrade: boolean
  },
  switched: Deferred.Deferred<boolean>,
  answered: Deferred.Deferred<void>,
) =>
  Effect.gen(function* () {
    const left = Effect.flatMap(Deferred.isDone(answered), (done) =>
      done ? Effect.void : Effect.fail(personLeft),
    )
    const cutOf = (bytes: Uint8Array) => {
      const found = request.body(bytes)
      return found === undefined
        ? Effect.fail(
            new ServedPortUnframed({
              message:
                "A request's body did not keep to the length it declared.",
            }),
          )
        : Effect.succeed(found)
    }
    let cut = yield* cutOf(request.rest)
    yield* connection.write(concatenate(request.head, cut.body))
    while (!cut.done) {
      const chunk = yield* takeFromClient(side)
      if (chunk === null) return yield* left
      cut = yield* cutOf(chunk)
      if (cut.body.byteLength > 0) yield* connection.write(cut.body)
    }
    const raw = request.upgrade ? yield* Deferred.await(switched) : false
    if (!raw) {
      return yield* Effect.raceFirst(
        Effect.gen(function* () {
          while (true) {
            const chunk = yield* takeFromClient(side)
            if (chunk === null) return yield* left
          }
        }),
        Deferred.await(answered),
      )
    }
    if (cut.after.byteLength > 0) yield* connection.write(cut.after)
    while (true) {
      const chunk = yield* takeFromClient(side)
      if (chunk === null) return yield* connection.end
      yield* connection.write(chunk)
    }
  })

const forwardResponse = (
  side: ClientSide,
  connection: PlacePortConnection,
  upgrade: boolean,
  switched: Deferred.Deferred<boolean>,
  answered: Deferred.Deferred<void>,
) =>
  Effect.gen(function* () {
    let buffered: Uint8Array = EMPTY
    let ended = false
    while (!ended) {
      const end = indexOfHeadEnd(buffered)
      if (end < 0) {
        if (buffered.byteLength > RESPONSE_HEAD_MAX_BYTES) break
        const chunk = yield* connection.read
        if (chunk === null) ended = true
        else buffered = concatenate(buffered, chunk)
        continue
      }
      const text = latin1Text(buffered.subarray(0, end))
      const status = responseStatus(text)
      if (status === undefined) break
      const after = buffered.subarray(end + HEAD_END.byteLength)
      if (status === 101) {
        if (upgrade) {
          yield* writeToClient(side.socket, buffered)
          buffered = EMPTY
          yield* Deferred.succeed(switched, true)
        }
        break
      }
      if (status < 200) {
        yield* writeToClient(
          side.socket,
          buffered.subarray(0, end + HEAD_END.byteLength),
        )
        buffered = after
        continue
      }
      yield* writeToClient(side.socket, closingResponseHead(text))
      buffered = after
      break
    }
    yield* Deferred.succeed(switched, false)
    if (buffered.byteLength > 0) yield* writeToClient(side.socket, buffered)
    while (!ended) {
      const chunk = yield* connection.read
      if (chunk === null) ended = true
      else yield* writeToClient(side.socket, chunk)
    }
    yield* Deferred.succeed(answered, undefined)
    side.socket.end()
  }).pipe(Effect.ensuring(Deferred.succeed(switched, false)))

const relayOneRequest = (
  side: ClientSide,
  connection: PlacePortConnection,
  request: {
    readonly head: Uint8Array
    readonly rest: Uint8Array
    readonly body: BodyReader
    readonly upgrade: boolean
  },
) =>
  Effect.gen(function* () {
    const switched = yield* Deferred.make<boolean>()
    const answered = yield* Deferred.make<void>()
    yield* Effect.all(
      [
        forwardRequest(side, connection, request, switched, answered),
        forwardResponse(side, connection, request.upgrade, switched, answered),
      ],
      { concurrency: 2, discard: true },
    )
  }).pipe(resetOnFailure(side, connection), Effect.ignore)

const plainAnswer = (status: number, body: string) =>
  ({
    kind: "answer",
    status,
    headers: [["Content-Type", "text/plain; charset=utf-8"]],
    body,
  }) as const

export const loopbackEntrance = (input: {
  readonly port: number
  readonly names: Effect.Effect<ReadonlyArray<string>>
}): ServedPortEntrance => ({
  admit: (head) =>
    Effect.gen(function* () {
      const port = String(input.port)
      const accepted = [
        "localhost",
        "127.0.0.1",
        "[::1]",
        ...(yield* input.names),
      ].map((name) => `${name.toLowerCase()}:${port}`)
      const [asked, ...more] = headerValues(head, "host")
      return asked !== undefined &&
        more.length === 0 &&
        accepted.includes(asked.toLowerCase())
        ? ({ kind: "pass", head } as const)
        : plainAnswer(
            421,
            `This address serves a Task's page only as localhost:${port}; the request named another host, so it was not passed on.`,
          )
    }),
})

type ServedPortServe = {
  readonly port: number
  readonly web: boolean
  readonly dial: PlacePortDial
  readonly entrance: ServedPortEntrance | undefined
}

const dialLogged = (serve: ServedPortServe) =>
  serve
    .dial(serve.port)
    .pipe(
      Effect.tapError((failure) =>
        Effect.logWarning(
          "A connection to a Task's port could not reach the port in its place.",
          { port: serve.port, message: failure.message },
        ),
      ),
    )

export const relayServedConnection = (
  socket: Net.Socket,
  serve: ServedPortServe,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const side = yield* clientSide(socket)
      const caller = { address: socket.remoteAddress ?? "" }
      if (!serve.web) {
        if (serve.entrance !== undefined) {
          const admitted = yield* serve.entrance.admit(
            { method: "CONNECT", target: "", version: "HTTP/1.1", headers: [] },
            caller,
          )
          if (admitted.kind !== "pass") return
        }
        const dialed = yield* dialLogged(serve)
        if (dialed.kind === "refused") return
        yield* pump(side, dialed.connection)
        return
      }
      const read = yield* readHead(side)
      if (read === undefined || read.head === undefined) {
        yield* answerAndClose(
          side,
          plainAnswer(
            400,
            "This port serves a web page; the request was not one.",
          ),
        )
        return
      }
      const body = requestBody(read.head)
      if (body === undefined) {
        yield* answerAndClose(
          side,
          plainAnswer(
            400,
            "This port serves a web page; the request did not say plainly how long its body is, so it was not passed on.",
          ),
        )
        return
      }
      const admitted =
        serve.entrance === undefined
          ? ({ kind: "pass", head: read.head } as const)
          : yield* serve.entrance.admit(read.head, caller)
      if (admitted.kind === "answer") {
        yield* answerAndClose(side, admitted)
        return
      }
      const dialed = yield* dialLogged(serve)
      if (dialed.kind === "refused") {
        yield* answerAndClose(
          side,
          plainAnswer(502, refusalPage(dialed.refusal, serve.port)),
        )
        return
      }
      yield* relayOneRequest(side, dialed.connection, {
        head: encodeHead(
          presentedAsLocalhost(withoutOuterCookies(admitted.head), serve.port),
        ),
        rest: read.rest,
        body,
        upgrade: asksUpgrade(admitted.head),
      })
    }),
  ).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (!socket.destroyed) socket.destroy()
      }),
    ),
    Effect.ignore,
  )

const listenOn = (server: Net.Server, host: string, port: number) =>
  Effect.callback<number, ServedPortListenFailed>((resume) => {
    const failed = (cause: unknown) =>
      resume(
        Effect.fail(
          new ServedPortListenFailed({
            message: `Could not listen on ${host}:${String(port)}.`,
            cause,
          }),
        ),
      )
    server.once("error", failed)
    server.listen({ host, port, exclusive: true }, () => {
      server.off("error", failed)
      const address = server.address()
      resume(
        Effect.succeed(
          typeof address === "object" && address !== null ? address.port : 0,
        ),
      )
    })
  })

const closeServer = (server: Net.Server, sockets: Set<Net.Socket>) =>
  Effect.callback<void>((resume) => {
    for (const socket of sockets) socket.destroy()
    if (!server.listening) return resume(Effect.void)
    server.close(() => resume(Effect.void))
  })

export const listenServedPort = (input: {
  readonly hosts: ReadonlyArray<string>
  readonly port: number
  readonly serve: (socket: Net.Socket) => Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const context = yield* Effect.context()
    const scope = yield* Scope.make()
    const run = Effect.runForkWith(context)
    const sockets = new Set<Net.Socket>()
    const servers: Array<Net.Server> = []
    yield* Effect.addFinalizer(() =>
      Effect.forEach(servers, (server) => closeServer(server, sockets), {
        discard: true,
      }).pipe(Effect.andThen(Scope.close(scope, Exit.void))),
    )
    const make = () => {
      const server = Net.createServer({ allowHalfOpen: true }, (socket) => {
        sockets.add(socket)
        socket.once("close", () => sockets.delete(socket))
        run(Effect.forkIn(input.serve(socket), scope))
      })
      servers.push(server)
      return server
    }
    const [first, ...rest] = input.hosts
    if (first === undefined)
      return yield* new ServedPortListenFailed({
        message: "No address to listen on was given.",
      })
    const port = yield* listenOn(make(), first, input.port)
    for (const host of rest)
      yield* listenOn(make(), host, port).pipe(
        Effect.catch((failure) =>
          Effect.logInfo(
            "A served port could not also listen on one of its addresses.",
            { host, port, message: failure.message },
          ),
        ),
      )
    return { port }
  })
