import { BunFileSystem, BunPath, BunRuntime } from "@effect/platform-bun"
import {
  HELD_EGRESS_FORWARDER_FILE,
  HELD_EGRESS_LISTENING_FILE,
  HELD_EGRESS_SERVES,
  HELD_EGRESS_INSIDE,
  HELD_EGRESS_INSIDE_FILE,
  HELD_EGRESS_SOCKET,
  type HeldEgressForwarder,
  HeldEgressForwarderSchema,
  HeldEgressListeningSchema,
  loopbackAnswers,
  processAlive,
} from "#outer/egress/held-egress-files"
import { timingSafeEqual } from "node:crypto"
import net from "node:net"
import { Clock, Data, Duration, Effect, Layer, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const HEAD_LIMIT_BYTES = 65_536
const CHECK_EVERY = Duration.seconds(5)
const BIND_RETRY_EVERY = Duration.seconds(1)
const BIND_TRIES_FOR = Duration.seconds(10)
const HEAD_END = Buffer.from("\r\n\r\n")

const platform = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

class ForwardFailed extends Data.TaggedError("ForwardFailed")<{
  readonly status: number
  readonly reason: string
}> {}

const refusal = (status: number, reason: string, extra: string) =>
  `HTTP/1.1 ${String(status)} ${reason}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`

const sameText = (left: string, right: string) => {
  const leftBytes = Buffer.from(left, "utf8")
  const rightBytes = Buffer.from(right, "utf8")
  return (
    leftBytes.byteLength === rightBytes.byteLength &&
    timingSafeEqual(leftBytes, rightBytes)
  )
}

const readState = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.orElseSucceed(() => ""))
    return Schema.decodeUnknownOption(
      Schema.fromJsonString(HeldEgressForwarderSchema),
    )(text)
  })

const readHead = (socket: net.Socket) =>
  Effect.callback<Buffer, ForwardFailed>((resume) => {
    let received = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk])
      const end = received.indexOf(HEAD_END)
      if ((end >= 0 ? end : received.byteLength) > HEAD_LIMIT_BYTES) {
        socket.off("data", onData)
        resume(
          Effect.fail(
            new ForwardFailed({
              status: 431,
              reason: "Request Header Fields Too Large",
            }),
          ),
        )
      } else if (end >= 0) {
        socket.off("data", onData)
        socket.pause()
        resume(Effect.succeed(received))
      }
    }
    const onEnd = () =>
      resume(
        Effect.fail(new ForwardFailed({ status: 400, reason: "Bad Request" })),
      )
    socket.on("data", onData)
    socket.once("end", onEnd)
    socket.once("error", onEnd)
    return Effect.sync(() => {
      socket.off("data", onData)
      socket.off("end", onEnd)
      socket.off("error", onEnd)
    })
  })

const rewrittenHead = (head: string, state: HeldEgressForwarder) =>
  Effect.gen(function* () {
    const lines = head.split("\r\n")
    const requestLine = lines[0] ?? ""
    const tunnel = requestLine.toUpperCase().startsWith("CONNECT ")
    const headers = lines.slice(1).filter((line) => line.length > 0)
    const named = (line: string) => line.split(":")[0]?.trim().toLowerCase()
    const presented = headers
      .filter((line) => named(line) === "proxy-authorization")
      .map((line) => line.slice(line.indexOf(":") + 1).trim())
    if (presented.length !== 1 || !sameText(presented[0] ?? "", state.accepts))
      return yield* new ForwardFailed({
        status: 407,
        reason: "Proxy Authentication Required",
      })
    const kept = headers.filter((line) => {
      const name = named(line)
      return (
        name !== "proxy-authorization" &&
        (tunnel || (name !== "connection" && name !== "proxy-connection"))
      )
    })
    return [
      requestLine,
      ...kept,
      `Proxy-Authorization: ${state.target.authorization}`,
      ...(tunnel ? [] : ["Connection: close"]),
      "",
      "",
    ].join("\r\n")
  })

const connectTarget = (state: HeldEgressForwarder) =>
  Effect.callback<net.Socket, ForwardFailed>((resume) => {
    const upstream = net.connect({
      host: state.target.address,
      port: state.target.port,
    })
    const failed = () =>
      resume(
        Effect.fail(new ForwardFailed({ status: 502, reason: "Bad Gateway" })),
      )
    upstream.once("error", failed)
    upstream.once("connect", () => {
      upstream.off("error", failed)
      resume(Effect.succeed(upstream))
    })
    return Effect.sync(() => {
      upstream.off("error", failed)
      upstream.destroy()
    })
  })

const FORWARD_READ_HEAD_TIMEOUT = Duration.seconds(15)
const FORWARD_CONNECT_TIMEOUT = Duration.seconds(15)

const forward = (socket: net.Socket, stateFile: string) =>
  Effect.gen(function* () {
    const received = yield* readHead(socket).pipe(
      Effect.timeoutOrElse({
        duration: FORWARD_READ_HEAD_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new ForwardFailed({ status: 408, reason: "Request Timeout" }),
          ),
      }),
    )
    const end = received.indexOf(HEAD_END)
    const state = yield* readState(stateFile).pipe(
      Effect.flatMap((found) =>
        Option.isNone(found)
          ? Effect.fail(
              new ForwardFailed({
                status: 503,
                reason: "Service Unavailable",
              }),
            )
          : Effect.succeed(found.value),
      ),
    )
    const head = yield* rewrittenHead(
      received.subarray(0, end).toString("latin1"),
      state,
    )
    if (socket.destroyed) return
    const upstream = yield* connectTarget(state).pipe(
      Effect.timeoutOrElse({
        duration: FORWARD_CONNECT_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new ForwardFailed({ status: 504, reason: "Gateway Timeout" }),
          ),
      }),
    )
    if (socket.destroyed) {
      upstream.destroy()
      return
    }
    upstream.write(Buffer.from(head, "latin1"))
    upstream.write(received.subarray(end + HEAD_END.byteLength))
    socket.pipe(upstream)
    upstream.pipe(socket)
    socket.resume()
    const closeBoth = () => {
      socket.destroy()
      upstream.destroy()
    }
    socket.once("close", closeBoth)
    upstream.once("close", closeBoth)
    socket.on("error", closeBoth)
    upstream.on("error", closeBoth)
  }).pipe(
    Effect.catchTag("ForwardFailed", (failed) =>
      Effect.sync(() => {
        socket.end(
          refusal(
            failed.status,
            failed.reason,
            failed.status === 407
              ? 'Proxy-Authenticate: Basic realm="outer-held-egress"\r\n'
              : "",
          ),
        )
      }),
    ),
  )

class ForwarderNotListening extends Data.TaggedError("ForwarderNotListening")<{
  readonly port: number
  readonly message: string
}> {}

const listen = (server: net.Server, port: number) =>
  Effect.callback<number, ForwarderNotListening>((resume) => {
    const failed = (cause: Error) =>
      resume(
        Effect.fail(
          new ForwarderNotListening({ port, message: cause.message }),
        ),
      )
    server.once("error", failed)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", failed)
      const address = server.address()
      if (address === null || typeof address === "string") {
        server.close()
        resume(
          Effect.fail(
            new ForwarderNotListening({
              port,
              message: "the forwarder has no TCP address",
            }),
          ),
        )
      } else resume(Effect.succeed(address.port))
    })
  })

const readListening = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    return Schema.decodeUnknownOption(
      Schema.fromJsonString(HeldEgressListeningSchema),
    )(yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => "")))
  })

const recordNames = (listening: string, pid: number) =>
  Effect.map(
    readListening(listening),
    (owner) => Option.isSome(owner) && owner.value.pid === pid,
  )

const anotherForwarder = (listening: string) =>
  Effect.gen(function* () {
    const owner = yield* readListening(listening)
    return (
      Option.isSome(owner) &&
      owner.value.pid !== process.pid &&
      (yield* processAlive(owner.value.pid))
    )
  })

const anotherServes = (listening: string) =>
  Effect.gen(function* () {
    const owner = yield* readListening(listening)
    return (
      Option.isSome(owner) &&
      (yield* anotherForwarder(listening)) &&
      (yield* loopbackAnswers(owner.value.port))
    )
  })

const bound = (
  makeServer: () => net.Server,
  wanted: number,
  stateFile: string,
  listening: string,
) =>
  Effect.gen(function* () {
    if (wanted === 0) {
      const server = makeServer()
      const port = yield* listen(server, 0)
      return Option.some({ server, port })
    }
    const giveUpAt =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(BIND_TRIES_FOR)
    while (true) {
      const server = makeServer()
      const attempt = yield* listen(server, wanted).pipe(Effect.option)
      if (Option.isSome(attempt))
        return Option.some({ server, port: attempt.value })
      if (yield* anotherServes(listening)) return Option.none()
      if (Option.isNone(yield* readState(stateFile))) return Option.none()
      if ((yield* Clock.currentTimeMillis) >= giveUpAt)
        return yield* new ForwarderNotListening({
          port: wanted,
          message: `another program holds the recorded port ${String(wanted)}`,
        })
      yield* Effect.sleep(BIND_RETRY_EVERY)
    }
  })

const serve = (folder: string, wanted: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const stateFile = path.join(folder, HELD_EGRESS_FORWARDER_FILE)
    const listening = path.join(folder, HELD_EGRESS_LISTENING_FILE)
    if (Option.isNone(yield* readState(stateFile))) return
    if (yield* anotherServes(listening)) return
    const sockets = new Set<net.Socket>()
    const makeServer = () =>
      net.createServer((socket) => {
        sockets.add(socket)
        socket.once("close", () => sockets.delete(socket))
        socket.on("error", () => socket.destroy())
        Effect.runFork(
          forward(socket, stateFile).pipe(Effect.provide(platform)),
        )
      })
    const serving = yield* bound(makeServer, wanted, stateFile, listening)
    if (Option.isNone(serving)) return
    const { server, port } = serving.value
    const local = makeServer()
    yield* fs.remove(path.join(folder, HELD_EGRESS_SOCKET), { force: true })
    yield* listenAt(local, HELD_EGRESS_SOCKET, folder)
    const written = `${listening}.${String(process.pid)}`
    yield* fs.writeFileString(
      written,
      JSON.stringify({ pid: process.pid, port, serves: HELD_EGRESS_SERVES }),
      { mode: 0o600 },
    )
    yield* fs.rename(written, listening)
    let recordGone = false
    while (true) {
      yield* Effect.sleep(CHECK_EVERY)
      if (Option.isNone(yield* readState(stateFile))) {
        recordGone = true
        break
      }
      if (yield* anotherForwarder(listening)) break
    }
    server.close()
    local.close()
    for (const socket of sockets) socket.destroy()
    const owner = yield* readListening(listening)
    if (recordGone && Option.isSome(owner) && owner.value.pid === process.pid) {
      yield* fs.remove(listening, { force: true })
      yield* fs.remove(path.join(folder, HELD_EGRESS_SOCKET), { force: true })
    }
  })

const listenAt = (server: net.Server, socket: string, folder: string) =>
  Effect.callback<void, ForwarderNotListening>((resume) => {
    const failed = (cause: Error) =>
      resume(
        Effect.fail(
          new ForwarderNotListening({ port: 0, message: cause.message }),
        ),
      )
    server.once("error", failed)
    process.chdir(folder)
    server.listen(socket, () => {
      server.off("error", failed)
      resume(Effect.void)
    })
  })

const holdInside = (folder: string, port: number) =>
  Effect.gen(function* () {
    const path = yield* Path
    const stateFile = path.join(folder, HELD_EGRESS_FORWARDER_FILE)
    if (Option.isNone(yield* readState(stateFile))) return
    process.chdir(folder)
    const sockets = new Set<net.Socket>()
    const server = net.createServer({ allowHalfOpen: true }, (client) => {
      const upstream = net.connect({
        path: HELD_EGRESS_SOCKET,
        allowHalfOpen: true,
      })
      const closeBoth = () => {
        client.destroy()
        upstream.destroy()
      }
      for (const socket of [client, upstream]) {
        sockets.add(socket)
        socket.once("close", () => sockets.delete(socket))
        socket.once("error", closeBoth)
      }
      client.pipe(upstream)
      upstream.pipe(client)
    })
    const listened = yield* listen(server, port).pipe(Effect.option)
    if (Option.isNone(listened)) return
    const fs = yield* FileSystem
    const inside = path.join(folder, HELD_EGRESS_INSIDE_FILE)
    const written = `${inside}.${String(process.pid)}`
    yield* fs.writeFileString(
      written,
      JSON.stringify({ pid: process.pid, port }),
      { mode: 0o600 },
    )
    yield* fs.rename(written, inside)
    while (
      Option.isSome(yield* readState(stateFile)) &&
      (yield* recordNames(inside, process.pid))
    )
      yield* Effect.sleep(CHECK_EVERY)
    server.close()
    for (const socket of sockets) socket.destroy()
    const owner = yield* readListening(inside)
    if (Option.isSome(owner) && owner.value.pid === process.pid)
      yield* fs.remove(inside, { force: true })
  })

BunRuntime.runMain(
  (process.argv[2] === HELD_EGRESS_INSIDE
    ? holdInside(process.argv[3] ?? "", Number(process.argv[4] ?? "0"))
    : serve(process.argv[2] ?? "", Number(process.argv[3] ?? "0"))
  ).pipe(Effect.provide(platform)),
)
