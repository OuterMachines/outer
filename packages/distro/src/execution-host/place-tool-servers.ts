import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Predicate,
  Random,
  Schema,
  SchemaGetter,
  type Scope,
} from "effect"

const PROTOCOL_VERSION = "2025-06-18"
const HANDSHAKE_WITHIN = Duration.seconds(30)
const STRAY_LINES_KEPT = 2
const STRAY_LINE_CHARACTERS = 400
const STRAY_NOISE = /^(?:at\s|[{}[\]()]*$)/u

type PlaceToolServerOutput = {
  readonly stdout: ReadonlyArray<Uint8Array>
  readonly ended: string | null
}

type PlaceToolServerProcess = {
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, Error>
  readonly next: Effect.Effect<PlaceToolServerOutput>
  readonly stop: Effect.Effect<void>
}

export type PlaceToolServerClient = {
  readonly request: (
    method: string,
    params: Readonly<Record<string, Schema.Json>>,
  ) => Effect.Effect<Schema.Json, Error>
  readonly notify: (
    method: string,
    params: Readonly<Record<string, Schema.Json>>,
  ) => Effect.Effect<void>
  readonly alive: () => boolean
  readonly close: Effect.Effect<void>
}

const RequestIdSchema = Schema.Union([Schema.String, Schema.Number])

const MessageSchema = Schema.Struct({
  id: Schema.optional(RequestIdSchema),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
  result: Schema.optional(Schema.Json),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.optional(Schema.Number),
      message: Schema.String,
    }),
  ),
})

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(MessageSchema),
)

type PlaceToolServerAnswer = (
  method: string,
  params: Schema.Json | undefined,
) => Effect.Effect<Schema.Json, Error> | undefined

export const openPlaceToolServer = (input: {
  readonly name: string
  readonly process: PlaceToolServerProcess
  readonly answer?: PlaceToolServerAnswer
  readonly heard?: (
    method: string,
    params: Schema.Json | undefined,
  ) => Effect.Effect<void>
  readonly taken?: true
}) =>
  Effect.gen(function* () {
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const pending = new Map<string, Deferred.Deferred<Schema.Json, Error>>()
    let ended: string | null = null
    let nextId = 0
    const idPrefix = (yield* Random.nextIntBetween(0, 2 ** 31)).toString(36)
    let held = ""
    let strayed: ReadonlyArray<string> = []
    const send = (message: Readonly<Record<string, Schema.Json>>) =>
      input.process.write(
        encoder.encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`),
      )
    const settleAll = (reason: string) =>
      Effect.forEach(
        [...pending.values()],
        (waiting) => Deferred.fail(waiting, new Error(reason)),
        { discard: true },
      ).pipe(Effect.andThen(Effect.sync(() => pending.clear())))
    const onLine = (line: string) =>
      Effect.gen(function* () {
        const decoded = decodeMessage(line)
        if (Option.isNone(decoded)) {
          if (!STRAY_NOISE.test(line))
            strayed = [...strayed, line.slice(0, STRAY_LINE_CHARACTERS)].slice(
              -STRAY_LINES_KEPT,
            )
          return
        }
        const message = decoded.value
        if (message.method !== undefined) {
          const id = message.id
          if (id === undefined) {
            if (input.heard !== undefined)
              yield* input.heard(message.method, message.params)
            return
          }
          const answered =
            message.method === "ping"
              ? Effect.succeed<Schema.Json>({})
              : input.answer?.(message.method, message.params)
          if (answered === undefined) {
            yield* send({
              id,
              error: {
                code: -32601,
                message: `Method not found: ${message.method}`,
              },
            }).pipe(Effect.ignore)
            return
          }
          yield* answered.pipe(
            Effect.matchEffect({
              onSuccess: (result) => send({ id, result }),
              onFailure: (cause) =>
                send({ id, error: { code: -32000, message: cause.message } }),
            }),
            Effect.ignore,
            Effect.forkDetach,
          )
          return
        }
        if (message.id === undefined) return
        const waiting = pending.get(String(message.id))
        if (waiting === undefined) return
        pending.delete(String(message.id))
        if (message.error !== undefined)
          yield* Deferred.fail(waiting, new Error(message.error.message))
        else yield* Deferred.succeed(waiting, message.result ?? null)
      })
    const reader = yield* Effect.gen(function* () {
      while (ended === null) {
        const output = yield* input.process.next
        for (const bytes of output.stdout) {
          held += decoder.decode(bytes, { stream: true })
          let newline = held.indexOf("\n")
          while (newline >= 0) {
            const line = held.slice(0, newline).trim()
            held = held.slice(newline + 1)
            if (line.length > 0) yield* onLine(line)
            newline = held.indexOf("\n")
          }
        }
        if (output.ended !== null) {
          ended =
            strayed.length === 0
              ? output.ended
              : `${output.ended}, having written ${strayed.join(" ")}`
          yield* settleAll(`${input.name} stopped before it answered: ${ended}`)
        }
      }
    }).pipe(Effect.forkDetach)
    const request = (
      method: string,
      params: Readonly<Record<string, Schema.Json>>,
    ) =>
      Effect.gen(function* () {
        if (ended !== null)
          return yield* Effect.fail(
            new Error(`${input.name} is not running: ${ended}`),
          )
        nextId += 1
        const id = `outer-${idPrefix}-${String(nextId)}`
        const answer = yield* Deferred.make<Schema.Json, Error>()
        pending.set(id, answer)
        yield* send({ id, method, params }).pipe(
          Effect.onError(() => Effect.sync(() => pending.delete(id))),
        )
        return yield* Deferred.await(answer).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => pending.delete(id)).pipe(
              Effect.andThen(
                send({
                  method: "notifications/cancelled",
                  params: { requestId: id, reason: "The call was stopped." },
                }).pipe(Effect.ignore),
              ),
            ),
          ),
        )
      })
    let closed = false
    const close = Effect.uninterruptible(
      Effect.gen(function* () {
        if (closed) return
        closed = true
        ended ??= "it was stopped"
        yield* settleAll(`${input.name} was stopped.`)
        yield* input.process.stop
        yield* Fiber.interrupt(reader)
      }),
    )
    if (input.taken !== true) {
      yield* request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "outer", version: "1" },
      }).pipe(
        Effect.timeoutOrElse({
          duration: HANDSHAKE_WITHIN,
          orElse: () =>
            Effect.fail(
              new Error(`${input.name} did not answer its handshake.`),
            ),
        }),
        Effect.andThen(send({ method: "notifications/initialized" })),
        Effect.onError(() => close),
      )
    }
    const notify = (
      method: string,
      params: Readonly<Record<string, Schema.Json>>,
    ) =>
      ended === null
        ? send({ method, params }).pipe(Effect.ignore)
        : Effect.void
    return {
      request,
      notify,
      alive: () => ended === null,
      close,
    } satisfies PlaceToolServerClient
  })

export type PlaceToolServerExecution = {
  readonly serverId: string
  readonly serverName: string
  readonly arguments: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>>
} & (
  | { readonly command: string }
  | {
      readonly entryPath: string
      readonly packageRootHostPath: string
      readonly runtimePacks?: ReadonlyArray<{
        readonly packId: string
        readonly entrypoint: string
      }>
      readonly serves?: "task"
      readonly describes?: ReadonlyArray<string>
      readonly wake?: string
      readonly handles?: {
        readonly argument: string
        readonly list?: string
      }
    }
)

const pathSegment = (text: string) =>
  text.toLowerCase().replaceAll(/[^a-z0-9_]/gu, "_")

export type PlacePluginPack = (
  pack: {
    readonly packId: string
    readonly entrypoint: string
  },
  use: Scope.Scope,
) => Effect.Effect<
  {
    readonly path: string
    readonly version: string
    readonly readPaths: ReadonlyArray<string>
  },
  Error
>

export type PlacePluginServer = Extract<
  PlaceToolServerExecution,
  { readonly entryPath: string }
>

type PlaceToolServerNamed =
  | { readonly tool: string }
  | { readonly serverId: string }

function placeToolSegments(server: PlaceToolServerNamed, name: string) {
  return "tool" in server
    ? server.tool.split(".").filter((segment) => segment !== "tools")
    : [server.serverId, name]
}

export function placeToolOfServer(input: {
  readonly server: PlaceToolServerNamed
  readonly name: string
  readonly serverId: string
}) {
  if ("serverId" in input.server)
    return input.server.serverId === input.serverId ? input.name : undefined
  const segments = placeToolSegments(input.server, input.name)
  const index = segments.findLastIndex(
    (segment) =>
      segment === input.serverId || segment === pathSegment(input.serverId),
  )
  return index < 0 ? undefined : segments.slice(index + 1).join(".")
}

export function placeToolNameIs(input: {
  readonly called: string
  readonly tool: string
  readonly serverId: string
}) {
  return (
    input.called === input.tool ||
    input.called === pathSegment(input.tool) ||
    input.called ===
      `mcp_${pathSegment(input.serverId)}_${pathSegment(input.tool)}`
  )
}

export function placeToolSpecOf(input: {
  readonly server: PlaceToolServerNamed
  readonly name: string
  readonly executions: ReadonlyArray<PlaceToolServerExecution>
  readonly learned: ReadonlyArray<{
    readonly serverId: string
    readonly tools: ReadonlyArray<{ readonly name: string }>
  }>
  readonly unavailable?: ReadonlyArray<{
    readonly serverId: string
    readonly serverName: string
    readonly reason: string
  }>
  readonly place?: string
}):
  | {
      readonly kind: "found"
      readonly name: string
      readonly spec: {
        readonly key: string
        readonly argv: ReadonlyArray<string>
        readonly environment: Readonly<Record<string, string>>
      }
    }
  | {
      readonly kind: "plugin"
      readonly name: string
      readonly server: PlacePluginServer
    }
  | { readonly kind: "refused"; readonly message: string } {
  const segments = placeToolSegments(input.server, input.name)
  const exact = "serverId" in input.server ? input.server.serverId : undefined
  const named = (candidate: { readonly serverId: string }) =>
    exact !== undefined
      ? candidate.serverId === exact
        ? 0
        : -1
      : segments.findLastIndex(
          (segment) =>
            segment === candidate.serverId ||
            segment === pathSegment(candidate.serverId),
        )
  const matches = input.executions.filter((candidate) => named(candidate) >= 0)
  if (matches.length > 1)
    return {
      kind: "refused",
      message:
        "This name matches more than one tool server. Call the exact tool from the current catalog.",
    }
  const execution = matches[0]
  const notHere =
    execution === undefined
      ? input.unavailable?.find((candidate) => named(candidate) >= 0)
      : undefined
  if (notHere !== undefined)
    return {
      kind: "refused",
      message: `${notHere.serverName} cannot run in ${input.place ?? "that place"}: ${notHere.reason.replace(/\.$/u, "")}, so nothing ran.`,
    }
  if (execution === undefined)
    return {
      kind: "refused",
      message: `No tool server the Space offers in that place answers ${segments.join(".")}, so nothing ran.`,
    }
  const rest = segments.slice(named(execution) + 1).join(".")
  const tools =
    input.learned.find((known) => known.serverId === execution.serverId)
      ?.tools ?? []
  const prefixed = `mcp_${pathSegment(execution.serverId)}_`
  const methods = tools.filter((tool) =>
    exact !== undefined
      ? tool.name === rest
      : placeToolNameIs({
          called: rest,
          tool: tool.name,
          serverId: execution.serverId,
        }),
  )
  if (methods.length > 1)
    return {
      kind: "refused",
      message:
        "This name matches more than one method. Call the exact tool from the current catalog.",
    }
  const name =
    methods[0]?.name ??
    (exact === undefined && rest.startsWith(prefixed)
      ? rest.slice(prefixed.length)
      : rest)
  if (!("command" in execution))
    return { kind: "plugin", name, server: execution }
  return {
    kind: "found",
    name,
    spec: {
      key: execution.serverId,
      argv: execution.command.startsWith("/")
        ? [execution.command, ...execution.arguments]
        : ["/usr/bin/env", execution.command, ...execution.arguments],
      environment: execution.environment,
    },
  }
}

const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)
const decodeJsonObject = Schema.decodeUnknownOption(JsonObjectSchema)
const TypeNamesSchema = Schema.Union([
  Schema.String.pipe(
    Schema.decodeTo(Schema.Array(Schema.String), {
      decode: SchemaGetter.transform((name: string) => [name]),
      encode: SchemaGetter.transform(
        (names: ReadonlyArray<string>) => names[0] ?? "",
      ),
    }),
  ),
  Schema.Array(Schema.String),
])
const decodeTypeNames = Schema.decodeUnknownOption(TypeNamesSchema)
const decodeNames = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const jsonTypeChecks: ReadonlyArray<
  readonly [string, (value: Schema.Json) => boolean]
> = [
  ["string", Predicate.isString],
  ["number", Predicate.isNumber],
  ["integer", (value) => Predicate.isNumber(value) && Number.isInteger(value)],
  ["boolean", Predicate.isBoolean],
  ["array", (value) => Array.isArray(value)],
  ["object", (value) => Predicate.isObject(value) && !Array.isArray(value)],
  ["null", Predicate.isNull],
]

function typeFits(declared: Schema.Json | undefined, value: Schema.Json) {
  const names = Option.getOrElse(
    decodeTypeNames(declared),
    (): ReadonlyArray<string> => [],
  )
  const checks = jsonTypeChecks.filter(([name]) => names.includes(name))
  return checks.length === 0 || checks.some(([, check]) => check(value))
}

export const decodePlaceToolJsonObject = decodeJsonObject

export function placeToolArgumentProblems(input: {
  readonly inputSchema: Readonly<Record<string, Schema.Json>>
  readonly arguments: Readonly<Record<string, Schema.Json>>
}): ReadonlyArray<string> {
  const properties = Option.getOrUndefined(
    decodeJsonObject(input.inputSchema.properties ?? {}),
  )
  const required = Option.getOrElse(
    decodeNames(input.inputSchema.required ?? []),
    (): ReadonlyArray<string> => [],
  )
  return [
    ...required
      .filter((name) => !(name in input.arguments))
      .map((name) => `${name} is required`),
    ...Object.entries(input.arguments).flatMap(([name, value]) => {
      if (properties === undefined) return []
      const property = properties[name]
      if (property === undefined) return [`it takes no ${name}`]
      const declared = Option.getOrUndefined(decodeJsonObject(property))
      return declared === undefined || typeFits(declared.type, value)
        ? []
        : [`${name} must be ${JSON.stringify(declared.type)}`]
    }),
  ]
}
