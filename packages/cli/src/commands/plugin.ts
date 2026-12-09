import {
  PLUGIN_COMMAND_STREAM_PATH,
  PLUGIN_COMMANDS_PATH,
  PluginCommandListSchema,
  type PluginCommandOpenSchema,
  PluginCommandSocketControlSchema,
} from "@outer/gate/contracts/place-server"
import { Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { loadSession, type SessionOptions } from "#cli/session"
import { cliError, gatewayUnreachable } from "#cli/output"

const DETACH = 0x1d

type HeaderedSocketInit = { readonly headers: Readonly<Record<string, string>> }

function headeredSocket(url: string, init: HeaderedSocketInit): WebSocket {
  return Reflect.construct(WebSocket, [url, init])
}

const decodeControl = Schema.decodeUnknownOption(
  Schema.fromJsonString(PluginCommandSocketControlSchema),
)

const ListedSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: PluginCommandListSchema,
})

const RefusedSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

type Flags = {
  readonly profile: string | undefined
  readonly space: string | undefined
  readonly words: ReadonlyArray<string>
}

function flagsOf(argv: ReadonlyArray<string>): Flags {
  let profile: string | undefined
  let space: string | undefined
  const words: Array<string> = []
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index] ?? ""
    if (word === "--") {
      words.push(...argv.slice(index))
      break
    }
    if (word === "--profile" || word === "--space") {
      const value = argv[index + 1]
      index += 1
      if (word === "--profile") profile = value
      else space = value
      continue
    }
    words.push(word)
  }
  return { profile, space, words }
}

function pluginCommandsOf(input: {
  readonly gatewayUrl: string
  readonly token: string | undefined
  readonly space: string | undefined
}) {
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const url = new URL(PLUGIN_COMMANDS_PATH, input.gatewayUrl)
    if (input.space !== undefined) url.searchParams.set("space", input.space)
    const asked = HttpClientRequest.get(url)
    const response = yield* client
      .execute(
        input.token === undefined
          ? asked
          : HttpClientRequest.bearerToken(asked, input.token),
      )
      .pipe(
        Effect.mapError(() =>
          cliError("no_gateway", gatewayUnreachable(input.gatewayUrl)),
        ),
      )
    const body: unknown = yield* response.json.pipe(
      Effect.orElseSucceed(() => null),
    )
    if (response.status === 200)
      return yield* Schema.decodeUnknownEffect(ListedSchema)(body).pipe(
        Effect.map((listed) => listed.data.commands),
        Effect.mapError(() =>
          cliError("failed", "The Gateway answered in an unexpected shape."),
        ),
      )
    return yield* cliError(
      response.status === 401 ? "not_signed_in" : "refused",
      Option.match(Schema.decodeUnknownOption(RefusedSchema)(body), {
        onNone: () =>
          `The Gateway did not list the plugin commands of this Space (status ${response.status}).`,
        onSome: (refused) => refused.data.message,
      }),
    )
  })
}

type StreamEnded =
  | { readonly kind: "answered"; readonly exitCode: number }
  | {
      readonly kind: "unanswered"
      readonly opened: boolean
      readonly code: number | undefined
      readonly reason: string
      readonly error: string | undefined
    }

function streamOver(input: {
  readonly url: string
  readonly token: string | undefined
  readonly interactive: boolean
  readonly open: Schema.Schema.Type<typeof PluginCommandOpenSchema>
}) {
  return Effect.callback<StreamEnded>((resume) => {
    const socket = headeredSocket(input.url, {
      headers:
        input.token === undefined
          ? {}
          : { authorization: `Bearer ${input.token}` },
    })
    socket.binaryType = "arraybuffer"
    let opened = false
    let answered = false
    let failure: string | undefined
    let ended = false
    socket.addEventListener("open", () => {
      opened = true
      socket.send(JSON.stringify(input.open))
    })
    let streaming = false
    let exitCode = 1
    const stdin = process.stdin
    const restore = () => {
      if (streaming && input.interactive) stdin.setRawMode(false)
      stdin.pause()
      process.off("SIGWINCH", resize)
    }
    const resize = () => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(
          JSON.stringify({
            cols: process.stdout.columns,
            rows: process.stdout.rows,
          }),
        )
    }
    const typed = (chunk: Buffer) => {
      if (!streaming || socket.readyState !== WebSocket.OPEN) return
      const detachAt = input.interactive ? chunk.indexOf(DETACH) : -1
      if (detachAt >= 0) {
        if (detachAt > 0)
          socket.send(new Uint8Array(chunk.subarray(0, detachAt)))
        socket.send(JSON.stringify({ end: true }))
        exitCode = 0
        socket.close(1000)
        return
      }
      socket.send(new Uint8Array(chunk))
    }
    socket.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        process.stdout.write(new Uint8Array(event.data))
        return
      }
      if (typeof event.data !== "string") return
      const control = Option.getOrUndefined(decodeControl(event.data))
      if (control === undefined) return
      answered = true
      if (control.output !== undefined && control.output !== "")
        process.stdout.write(
          streaming ? `\r\n${control.output}\r\n` : `${control.output}\n`,
        )
      if (control.streaming === true && !streaming) {
        streaming = true
        if (input.interactive) {
          stdin.setRawMode(true)
          process.on("SIGWINCH", resize)
          process.stderr.write(
            `Attached in ${control.place ?? "its place"}. Ctrl-] detaches.\r\n`,
          )
        }
        stdin.on("data", typed)
        stdin.resume()
      }
      if (control.exit !== undefined) exitCode = control.exit
    })
    const end = (closed: {
      readonly code: number
      readonly reason: string
    }) => {
      if (ended) return
      ended = true
      restore()
      resume(
        Effect.succeed(
          answered
            ? { kind: "answered", exitCode }
            : {
                kind: "unanswered",
                opened,
                code: closed.code > 0 ? closed.code : undefined,
                reason: closed.reason,
                error: failure,
              },
        ),
      )
    }
    socket.addEventListener("close", (event) =>
      end({ code: event.code, reason: event.reason }),
    )
    socket.addEventListener("error", (event) => {
      failure =
        event instanceof ErrorEvent && event.message !== ""
          ? event.message
          : undefined
      end({ code: 0, reason: "" })
    })
  })
}

function whyUnanswered(input: {
  readonly command: string
  readonly gatewayUrl: string
  readonly streamUrl: string
  readonly token: string | undefined
  readonly ended: Extract<StreamEnded, { readonly kind: "unanswered" }>
}) {
  return Effect.gen(function* () {
    const { ended } = input
    const said = [
      ended.code === undefined ? undefined : `code ${String(ended.code)}`,
      ended.reason === "" ? undefined : ended.reason,
      ended.error,
    ].filter((part) => part !== undefined)
    const detail = said.length === 0 ? "" : ` (${said.join(": ")})`
    if (ended.opened)
      return cliError(
        "failed",
        `The Gateway closed outer ${input.command}'s connection before it answered${detail}.`,
      )
    const client = yield* HttpClient.HttpClient
    const asked = HttpClientRequest.get(input.streamUrl)
    const probe = yield* client
      .execute(
        input.token === undefined
          ? asked
          : HttpClientRequest.bearerToken(asked, input.token),
      )
      .pipe(Effect.option)
    if (Option.isNone(probe))
      return cliError("no_gateway", gatewayUnreachable(input.gatewayUrl))
    const status = probe.value.status
    const body: unknown = yield* probe.value.json.pipe(
      Effect.orElseSucceed(() => null),
    )
    const message = Option.match(
      Schema.decodeUnknownOption(RefusedSchema)(body),
      {
        onNone: () => `the Gateway answered status ${String(status)}`,
        onSome: (refused) => refused.data.message,
      },
    )
    return cliError(
      status === 401 ? "not_signed_in" : "refused",
      `The Gateway refused outer ${input.command}'s connection: ${message}${detail}.`,
    )
  })
}

export function runPluginCommand(
  argv: ReadonlyArray<string>,
  environment: Readonly<Record<string, string | undefined>>,
) {
  return Effect.gen(function* () {
    const [command, ...rest] = argv
    if (command === undefined)
      return yield* cliError("invalid_arguments", "Name a command.")
    const flags = flagsOf(rest)
    const options: SessionOptions = {
      profile: flags.profile,
      gateway: undefined,
      report: undefined,
    }
    const session = yield* loadSession({ options, environment })
    const declared = yield* pluginCommandsOf({
      gatewayUrl: session.connection.gatewayUrl,
      token: session.token,
      space: flags.space,
    })
    if (!declared.some((entry) => entry.command === command))
      return yield* cliError(
        "invalid_arguments",
        `outer ${command} is not a command of Outer or of a plugin you have on in this Space. Run outer --help for Outer's own commands.`,
      )
    const url = new URL(
      PLUGIN_COMMAND_STREAM_PATH,
      session.connection.gatewayUrl,
    )
    const streamUrl = url.toString()
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const ended = yield* streamOver({
      url: url.toString(),
      token: session.token,
      interactive: process.stdin.isTTY,
      open: {
        command,
        words: flags.words,
        ...(flags.space === undefined ? {} : { space: flags.space }),
        cols: process.stdout.columns ?? 120,
        rows: process.stdout.rows ?? 32,
      },
    })
    if (ended.kind === "answered") return ended.exitCode
    return yield* Effect.flip(
      whyUnanswered({
        command,
        gatewayUrl: session.connection.gatewayUrl,
        streamUrl,
        token: session.token,
        ended,
      }),
    )
  })
}
