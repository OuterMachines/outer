import { chmodSync, rmSync } from "node:fs"
import net from "node:net"
import { Effect, Option, Schema } from "effect"
import { driverError } from "#environment-driver/contracts"
import { readControlLine } from "#environment-driver/processes"

const PARENT_EVERY_MS = 250
const RELAY_DEADLINE_MS = 30_000

export const TailnetHelperControlSchema = Schema.Struct({
  address: Schema.NonEmptyString,
  gateway: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
})

const proxyStatus = Schema.decodeUnknownOption(
  Schema.Struct({
    proxyPort: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    ),
  }),
)
const ReadySchema = Schema.Struct({ ready: Schema.Literal(true) })
const ReplySchema = Schema.Struct({
  id: Schema.Int,
  status: Schema.Int,
  body: Schema.NullOr(Schema.Json),
})
const decodeReady = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReadySchema),
)
const decodeReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReplySchema),
)
const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

type Pending = (reply: typeof ReplySchema.Type) => void

function socketPathOf(argv: ReadonlyArray<string>) {
  return argv.length === 2 && argv[0] === "--socket" && argv[1]?.startsWith("/")
    ? Option.some(argv[1])
    : Option.none<string>()
}

function connectChannel(
  control: typeof TailnetHelperControlSchema.Type,
  pending: Map<number, Pending>,
) {
  return Effect.callback<net.Socket, ReturnType<typeof driverError>>(
    (resume) => {
      const [host = "127.0.0.1", port = "0"] = control.address.split(":")
      const channel = net.connect(Number(port), host)
      let buffered = ""
      let ready = false
      channel.setEncoding("utf8")
      channel.once("error", () =>
        resume(
          Effect.fail(
            driverError(
              "unavailable",
              "The scripted tailnet could not be reached.",
            ),
          ),
        ),
      )
      channel.on("connect", () =>
        channel.write(
          `${JSON.stringify({ token: control.token, gateway: control.gateway, pid: process.pid })}\n`,
        ),
      )
      channel.on("data", (chunk: string) => {
        buffered += chunk
        for (;;) {
          const end = buffered.indexOf("\n")
          if (end < 0) return
          const line = buffered.slice(0, end)
          buffered = buffered.slice(end + 1)
          if (!ready) {
            if (Option.isNone(decodeReady(line))) {
              channel.destroy()
              return
            }
            ready = true
            resume(Effect.succeed(channel))
            continue
          }
          const reply = decodeReply(line)
          if (Option.isNone(reply)) continue
          const waiting = pending.get(reply.value.id)
          pending.delete(reply.value.id)
          waiting?.(reply.value)
        }
      })
      return Effect.sync(() => {
        if (!ready) channel.destroy()
      })
    },
  )
}

export const runTailnetHelperStandIn = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const socket = socketPathOf(argv)
    if (Option.isNone(socket))
      return yield* driverError(
        "invalid_input",
        "usage: outer env tailnet-helper --socket <absolute path>",
      )
    const control = yield* readControlLine(process.stdin).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(TailnetHelperControlSchema),
        ),
      ),
      Effect.mapError(() =>
        driverError(
          "invalid_input",
          "The Tailscale helper stand-in needs its scripted tailnet.",
        ),
      ),
    )
    const parent = process.ppid
    const pending = new Map<number, Pending>()
    const channel = yield* connectChannel(control, pending)
    let announced: number | null = null
    let next = 0
    const relay = (request: Request) =>
      request.text().then(
        (text) =>
          new Promise<Response>((resolve) => {
            const body = text === "" ? Option.some(null) : decodeBody(text)
            if (Option.isNone(body)) {
              resolve(
                Response.json(
                  { error: "the request is not valid JSON" },
                  { status: 400 },
                ),
              )
              return
            }
            next += 1
            const id = next
            const timer = setTimeout(() => {
              pending.delete(id)
              resolve(new Response(null, { status: 504 }))
            }, RELAY_DEADLINE_MS)
            pending.set(id, (reply) => {
              clearTimeout(timer)
              if (
                request.method === "GET" &&
                new URL(request.url).pathname === "/v1/status" &&
                reply.status === 200
              ) {
                const status = proxyStatus(reply.body)
                const port = Option.isSome(status)
                  ? status.value.proxyPort
                  : null
                if (port !== announced) {
                  announced = port
                  process.stdout.write(`scripted-proxy ${port ?? 0}\n`)
                }
              }
              resolve(
                reply.body === null
                  ? new Response(null, { status: reply.status })
                  : Response.json(reply.body, { status: reply.status }),
              )
            })
            channel.write(
              `${JSON.stringify({
                id,
                method: request.method,
                path: new URL(request.url).pathname,
                body: body.value,
              })}\n`,
            )
          }),
      )
    rmSync(socket.value, { force: true })
    const previous = process.umask(0o177)
    const server = Bun.serve({ unix: socket.value, fetch: relay })
    process.umask(previous)
    chmodSync(socket.value, 0o600)
    const stop = Effect.sync(() => {
      void server.stop(true)
      channel.destroy()
      rmSync(socket.value, { force: true })
    })
    yield* Effect.callback<void>((resume) => {
      const finish = () => resume(Effect.void)
      const watch = setInterval(() => {
        if (process.ppid !== parent) finish()
      }, PARENT_EVERY_MS)
      channel.once("close", finish)
      process.once("SIGTERM", finish)
      process.once("SIGINT", finish)
      return Effect.sync(() => clearInterval(watch))
    }).pipe(Effect.ensuring(stop))
    return yield* Effect.void
  })
