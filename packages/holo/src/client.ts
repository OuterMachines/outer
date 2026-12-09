import { alive, servePlaces } from "#holo/serve"
import { Data, Effect, FileSystem, Schema } from "effect"

export class HoloCallFailed extends Data.TaggedError("HoloCallFailed")<{
  readonly code: string
  readonly message: string
}> {}

const START_WITHIN_MS = 15_000

const compiled = import.meta.path.startsWith("/$bunfs/")

export const selfCommand = (words: ReadonlyArray<string>) =>
  compiled
    ? [process.execPath, ...words]
    : [process.execPath, "--no-env-file", `${import.meta.dir}/cli.ts`, ...words]

const AnswerSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), result: Schema.Json }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({ code: Schema.String, message: Schema.String }),
  }),
])
const decodeAnswer = Schema.decodeUnknownOption(AnswerSchema)

const post = (socket: string, method: string, input: Schema.Json) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch("http://holo/v1/call", {
        unix: socket,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, input }),
      })
      return decodeAnswer(await response.json())
    },
    catch: (cause) =>
      new HoloCallFailed({ code: "unreachable", message: String(cause) }),
  })

const environment = () => {
  const kept: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined) kept[name] = value
  return kept
}

const startServe = (log: string, home: string) =>
  Effect.try({
    try: () => {
      const child = Bun.spawn({
        cmd: selfCommand(["serve"]),
        cwd: home,
        env: environment(),
        detached: true,
        stdin: "ignore",
        stdout: Bun.file(log),
        stderr: Bun.file(log),
      })
      child.unref()
    },
    catch: (cause) =>
      new HoloCallFailed({
        code: "start",
        message: `holo serve could not be started: ${String(cause)}`,
      }),
  })

export const callHolo = (method: string, input: Schema.Json) =>
  Effect.gen(function* () {
    const places = yield* servePlaces.pipe(
      Effect.mapError(
        (failure) =>
          new HoloCallFailed({ code: "places", message: failure.message }),
      ),
    )
    let raw = yield* post(places.socket, method, input).pipe(Effect.option)
    if (raw._tag === "None") {
      yield* startServe(places.log, places.root)
      const started = Date.now()
      while (raw._tag === "None" && Date.now() - started < START_WITHIN_MS) {
        yield* Effect.sleep(100)
        raw = yield* post(places.socket, method, input).pipe(Effect.option)
      }
    }
    if (raw._tag === "None")
      return yield* new HoloCallFailed({
        code: "unreachable",
        message: `holo serve did not answer on ${places.socket}; its log is ${places.log}.`,
      })
    const answer = raw.value
    if (answer._tag === "None")
      return yield* new HoloCallFailed({
        code: "answer",
        message: "holo serve answered in a shape this holo does not read.",
      })
    if (!answer.value.ok)
      return yield* new HoloCallFailed({
        code: answer.value.error.code,
        message: answer.value.error.message,
      })
    return answer.value.result
  })

export const stopHolo = Effect.gen(function* () {
  const places = yield* servePlaces.pipe(
    Effect.mapError(
      (failure) =>
        new HoloCallFailed({ code: "places", message: failure.message }),
    ),
  )
  return yield* post(places.socket, "stop", {}).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )
})

export const stopHoloAndWait = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem
  const places = yield* servePlaces.pipe(
    Effect.mapError(
      (failure) =>
        new HoloCallFailed({ code: "places", message: failure.message }),
    ),
  )
  for (let waited = 0; waited < 10_000; waited += 50) {
    const held = Number(
      (yield* fileSystem
        .readFileString(places.lock)
        .pipe(Effect.orElseSucceed(() => ""))).trim(),
    )
    if (!(Number.isInteger(held) && held > 0 && alive(held))) return true
    if (
      yield* fileSystem
        .exists(places.socket)
        .pipe(Effect.orElseSucceed(() => false))
    )
      yield* stopHolo
    yield* Effect.sleep(50)
  }
  return yield* new HoloCallFailed({
    code: "stopping",
    message: `holo serve did not stop within 10 seconds; its log is ${places.log}.`,
  })
})
