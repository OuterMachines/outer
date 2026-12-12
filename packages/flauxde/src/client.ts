import { Data, Duration, Effect, Path, Schema } from "effect"
import { spawn, type ChildProcess } from "node:child_process"
import { CONTROL_PATH, harnessEnvironment } from "#flauxde/endpoints"
import { platformBinary } from "#flauxde/platform-binary"
import {
  ConversationSchema,
  parseScript,
  type ScriptAction,
  type ScriptRulesSchema,
} from "#flauxde/script"

export type { Conversation, ScriptAction } from "#flauxde/script"

export type ScriptRules = typeof ScriptRulesSchema.Type

const TagsSchema = Schema.Record(Schema.String, Schema.String)

const RecordedRequestSchema = Schema.Struct({
  requestId: Schema.String,
  api: Schema.String,
  method: Schema.String,
  path: Schema.String,
  receivedAt: Schema.Number,
  tags: TagsSchema,
  model: Schema.optionalKey(Schema.String),
  stream: Schema.Boolean,
  status: Schema.Number,
  toolNames: Schema.Array(Schema.String),
  conversation: ConversationSchema,
  reply: Schema.Array(Schema.Json),
  matchedRuleId: Schema.optionalKey(Schema.String),
})

export type FlauxdeRequest = typeof RecordedRequestSchema.Type

const PendingRequestSchema = Schema.Struct({
  requestId: Schema.String,
  receivedAt: Schema.Number,
  tags: TagsSchema,
  conversation: ConversationSchema,
})

export type FlauxdePendingRequest = typeof PendingRequestSchema.Type

const RequestsSchema = Schema.Struct({
  requests: Schema.Array(RecordedRequestSchema),
})
const PendingSchema = Schema.Struct({
  pending: Schema.Array(PendingRequestSchema),
})
const OpenStreamSchema = Schema.Struct({
  requestId: Schema.String,
  api: Schema.String,
  totalEvents: Schema.Int,
  sentEvents: Schema.Int,
  remainingEvents: Schema.Int,
  closed: Schema.Boolean,
})
export type FlauxdeOpenStream = typeof OpenStreamSchema.Type
const StreamsSchema = Schema.Struct({
  streams: Schema.Array(OpenStreamSchema),
})

export class FlauxdeError extends Data.TaggedError("FlauxdeError")<{
  readonly message: string
}> {}

export type Script = string | ReadonlyArray<ScriptAction>

export type FlauxdeOptions = {
  readonly script?: Script
  readonly rules?: ScriptRules
  readonly hold?: boolean
  readonly models?: ReadonlyArray<string>
  readonly tagHeaders?: Readonly<Record<string, string>>
  readonly host?: string
  readonly port?: number
  readonly binary?: string
  readonly startTimeoutMs?: number
}

export type WaitOptions<A> = {
  readonly match?: (request: A) => boolean
  readonly timeoutMs?: number
}

export type FlauxdeControl = {
  readonly url: string
  readonly requests: () => Promise<ReadonlyArray<FlauxdeRequest>>
  readonly pending: () => Promise<ReadonlyArray<FlauxdePendingRequest>>
  readonly script: (script: Script) => Promise<void>
  readonly rules: (rules: ScriptRules) => Promise<void>
  readonly hold: (
    enabled: boolean,
    options?: { readonly silent?: boolean },
  ) => Promise<void>
  readonly respond: (requestId: string, script?: Script) => Promise<void>
  readonly streams: () => Promise<ReadonlyArray<FlauxdeOpenStream>>
  readonly streamOpen: (
    requestId: string,
    script?: Script,
    options?: { readonly emit?: number },
  ) => Promise<FlauxdeOpenStream>
  readonly streamNext: (
    requestId: string,
    count?: number,
  ) => Promise<FlauxdeOpenStream>
  readonly streamFinish: (requestId: string) => Promise<FlauxdeOpenStream>
  readonly streamCut: (
    requestId: string,
    options?: { readonly error?: boolean },
  ) => Promise<FlauxdeOpenStream>
  readonly release: () => Promise<void>
  readonly waitForRequest: (
    options?: WaitOptions<FlauxdeRequest>,
  ) => Promise<FlauxdeRequest>
  readonly waitForPending: (
    options?: WaitOptions<FlauxdePendingRequest>,
  ) => Promise<FlauxdePendingRequest>
}

export type Flauxde = FlauxdeControl & {
  readonly env: Readonly<Record<string, string>>
  readonly close: () => Promise<void>
}

const SERVING_LINE = /is serving (http:\/\/\S+)\r?\n/
const POLL_INTERVAL = Duration.millis(50)
const DEFAULT_WAIT_MS = 10_000
const DEFAULT_START_MS = 10_000
const STOP_GRACE = Duration.seconds(5)

const failure = (message: string) => new FlauxdeError({ message })

const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause)

const actionsOf = (script: Script) => {
  if (typeof script !== "string") return Effect.succeed(script)
  const parsed = parseScript(script)
  return "invalid" in parsed
    ? Effect.fail(failure(`The script is not valid: ${parsed.invalid}`))
    : Effect.succeed(parsed.actions)
}

const send = (url: string, init: RequestInit) =>
  Effect.tryPromise({
    try: (signal) => fetch(url, { ...init, signal }),
    catch: (cause) =>
      failure(`flauxde at ${url} could not be reached: ${describe(cause)}`),
  }).pipe(
    Effect.flatMap((response) =>
      response.ok
        ? Effect.succeed(response)
        : Effect.tryPromise({
            try: () => response.text(),
            catch: describe,
          }).pipe(
            Effect.orElseSucceed(() => ""),
            Effect.flatMap((text) =>
              Effect.fail(
                failure(
                  `flauxde refused ${url} with ${response.status}: ${text}`,
                ),
              ),
            ),
          ),
    ),
  )

const read = <S extends Schema.Top & { readonly DecodingServices: never }>(
  baseUrl: string,
  path: string,
  schema: S,
) =>
  send(`${baseUrl}${CONTROL_PATH}/${path}`, { method: "GET" }).pipe(
    Effect.flatMap((response) =>
      Effect.tryPromise({
        try: () => response.json(),
        catch: (cause) =>
          failure(`flauxde sent ${path} that is not JSON: ${describe(cause)}`),
      }),
    ),
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError((cause) =>
          failure(
            `flauxde sent ${path} this client cannot read: ${cause.message}`,
          ),
        ),
      ),
    ),
  )

type MutableControlBody = {
  requestId: string
  actions?: ReadonlyArray<ScriptAction>
  emit?: number
  count?: number
  error?: boolean
}

type ControlBody =
  | { readonly actions: ReadonlyArray<ScriptAction> }
  | { readonly rules: ScriptRules }
  | { readonly enabled: boolean; readonly silent: boolean }
  | MutableControlBody

const write = (baseUrl: string, path: string, body: ControlBody) =>
  send(`${baseUrl}${CONTROL_PATH}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).pipe(Effect.asVoid)

const writeJson = <S extends Schema.Top & { readonly DecodingServices: never }>(
  baseUrl: string,
  path: string,
  body: ControlBody,
  schema: S,
) =>
  send(`${baseUrl}${CONTROL_PATH}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).pipe(
    Effect.flatMap((response) =>
      Effect.tryPromise({
        try: () => response.json(),
        catch: (cause) =>
          failure(`flauxde sent ${path} that is not JSON: ${describe(cause)}`),
      }),
    ),
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError((cause) =>
          failure(
            `flauxde sent ${path} this client cannot read: ${cause.message}`,
          ),
        ),
      ),
    ),
  )

const waitFor = <A>(
  list: Effect.Effect<ReadonlyArray<A>, FlauxdeError>,
  what: string,
  options: WaitOptions<A> | undefined,
) => {
  const match = options?.match ?? (() => true)
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WAIT_MS
  return Effect.gen(function* () {
    while (true) {
      const found = (yield* list).find(match)
      if (found !== undefined) return found
      yield* Effect.sleep(POLL_INTERVAL)
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail(failure(`No ${what} arrived within ${timeoutMs} ms`)),
    }),
  )
}

const control = (baseUrl: string): FlauxdeControl => {
  const requests = Effect.map(
    read(baseUrl, "requests", RequestsSchema),
    (body) => body.requests,
  )
  const pending = Effect.map(
    read(baseUrl, "pending", PendingSchema),
    (body) => body.pending,
  )
  const streams = Effect.map(
    read(baseUrl, "streams", StreamsSchema),
    (body) => body.streams,
  )
  return {
    url: baseUrl,
    requests: () => Effect.runPromise(requests),
    pending: () => Effect.runPromise(pending),
    streams: () => Effect.runPromise(streams),
    script: (script) =>
      Effect.runPromise(
        Effect.flatMap(actionsOf(script), (actions) =>
          write(baseUrl, "script", { actions }),
        ),
      ),
    rules: (rules) => Effect.runPromise(write(baseUrl, "rules", { rules })),
    hold: (enabled, options) =>
      Effect.runPromise(
        write(baseUrl, "hold", { enabled, silent: options?.silent === true }),
      ),
    respond: (requestId, script) =>
      Effect.runPromise(
        script === undefined
          ? write(baseUrl, "respond", { requestId })
          : Effect.flatMap(actionsOf(script), (actions) =>
              write(baseUrl, "respond", { requestId, actions }),
            ),
      ),
    streamOpen: (requestId, script, options) => {
      const openBody = (actions?: ReadonlyArray<ScriptAction>): ControlBody => {
        const body: MutableControlBody = { requestId }
        if (actions !== undefined) body.actions = actions
        if (options?.emit !== undefined) body.emit = options.emit
        return body
      }
      return Effect.runPromise(
        script === undefined
          ? writeJson(baseUrl, "stream/open", openBody(), OpenStreamSchema)
          : Effect.flatMap(actionsOf(script), (actions) =>
              writeJson(
                baseUrl,
                "stream/open",
                openBody(actions),
                OpenStreamSchema,
              ),
            ),
      )
    },
    streamNext: (requestId, count) => {
      const body: MutableControlBody = { requestId }
      if (count !== undefined) body.count = count
      return Effect.runPromise(
        writeJson(baseUrl, "stream/next", body, OpenStreamSchema),
      )
    },
    streamFinish: (requestId) =>
      Effect.runPromise(
        writeJson(baseUrl, "stream/finish", { requestId }, OpenStreamSchema),
      ),
    streamCut: (requestId, options) => {
      const body: MutableControlBody = { requestId }
      if (options?.error !== undefined) body.error = options.error
      return Effect.runPromise(
        writeJson(baseUrl, "stream/cut", body, OpenStreamSchema),
      )
    },
    release: () =>
      Effect.runPromise(
        send(`${baseUrl}${CONTROL_PATH}/release`, { method: "POST" }).pipe(
          Effect.asVoid,
        ),
      ),
    waitForRequest: (options) =>
      Effect.runPromise(waitFor(requests, "request", options)),
    waitForPending: (options) =>
      Effect.runPromise(waitFor(pending, "held request", options)),
  }
}

export const connectFlauxde = (url: string): FlauxdeControl =>
  control(url.replace(/\/+$/, ""))

const sourceCommand = Effect.gen(function* () {
  const path = yield* Path.Path
  return [
    process.execPath,
    yield* path.fromFileUrl(new URL("./cli.ts", import.meta.url)),
  ]
}).pipe(
  Effect.mapError((cause) => failure(describe(cause))),
  Effect.provide(Path.layer),
)

const commandFor = (binary: string | undefined) =>
  binary !== undefined
    ? Effect.succeed([binary])
    : platformBinary.pipe(
        Effect.map((found) => [found]),
        Effect.catch((missing) =>
          process.versions["bun"] === undefined
            ? Effect.fail(failure(missing.message))
            : sourceCommand,
        ),
      )

const argumentsFor = (options: FlauxdeOptions) => [
  "serve",
  "--port",
  String(options.port ?? 0),
  "--host",
  options.host ?? "127.0.0.1",
  ...(typeof options.script === "string" ? ["--script", options.script] : []),
  ...(options.hold === true ? ["--hold"] : []),
  ...(options.models ?? []).flatMap((model) => ["--model", model]),
  ...Object.entries(options.tagHeaders ?? {}).flatMap(([tag, header]) => [
    "--tag-header",
    `${tag}=${header}`,
  ]),
]

const servingUrl = (child: ChildProcess) =>
  Effect.callback<string, FlauxdeError>((resume) => {
    const seen: Array<string> = []
    const stop = () => {
      child.stdout?.off("data", onData)
      child.off("exit", onExit)
      child.off("error", onError)
    }
    const onData = (chunk: Buffer) => {
      seen.push(chunk.toString("utf8"))
      const line = SERVING_LINE.exec(seen.join(""))?.[1]
      if (line === undefined) return
      stop()
      child.stdout?.resume()
      resume(Effect.succeed(line))
    }
    const onExit = (code: number | null, signal: string | null) => {
      stop()
      resume(
        Effect.fail(
          failure(
            `flauxde stopped (${code ?? signal ?? "unknown"}) before it served; its error is above`,
          ),
        ),
      )
    }
    const onError = (error: Error) => {
      stop()
      resume(Effect.fail(failure(`flauxde could not start: ${error.message}`)))
    }
    child.stdout?.on("data", onData)
    child.once("exit", onExit)
    child.once("error", onError)
    return Effect.sync(stop)
  })

const stopChild = (child: ChildProcess) =>
  Effect.callback<void>((resume) => {
    if (
      child.pid === undefined ||
      child.killed ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      resume(Effect.void)
      return undefined
    }
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(killer)
      child.off("exit", done)
      child.off("error", done)
      resume(Effect.void)
    }
    const killer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL")
        } catch {}
      }
      done()
    }, Duration.toMillis(STOP_GRACE))
    child.once("exit", done)
    child.once("error", done)
    try {
      if (!child.kill("SIGTERM")) {
        done()
        return undefined
      }
    } catch {
      done()
      return undefined
    }
    return Effect.sync(() => {
      clearTimeout(killer)
      child.off("exit", done)
      child.off("error", done)
    })
  })

const start = (options: FlauxdeOptions) =>
  Effect.gen(function* () {
    const [command, ...prefix] = yield* commandFor(options.binary)
    if (command === undefined)
      return yield* Effect.fail(failure("flauxde has no command to run"))
    const child = yield* Effect.try({
      try: () =>
        spawn(command, [...prefix, ...argumentsFor(options)], {
          stdio: ["ignore", "pipe", "inherit"],
        }),
      catch: (cause) => failure(`flauxde could not start: ${describe(cause)}`),
    })
    const killOnExit = () => child.kill("SIGKILL")
    process.once("exit", killOnExit)
    const close = Effect.suspend(() => {
      process.off("exit", killOnExit)
      return stopChild(child)
    })
    const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_MS
    const baseUrl = yield* servingUrl(child).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(startTimeoutMs),
        orElse: () =>
          Effect.fail(
            failure(
              `flauxde did not start serving within ${startTimeoutMs} ms`,
            ),
          ),
      }),
      Effect.tapError(() => close),
    )
    const scripted =
      options.script === undefined || typeof options.script === "string"
        ? Effect.void
        : write(baseUrl, "script", { actions: options.script })
    const ruled =
      options.rules === undefined
        ? Effect.void
        : write(baseUrl, "rules", { rules: options.rules })
    yield* Effect.andThen(scripted, ruled).pipe(Effect.tapError(() => close))
    const server: Flauxde = {
      ...control(baseUrl),
      env: harnessEnvironment(baseUrl),
      close: () => Effect.runPromise(close),
    }
    return server
  })

export const startFlauxde = (options: FlauxdeOptions = {}): Promise<Flauxde> =>
  Effect.runPromise(start(options))
