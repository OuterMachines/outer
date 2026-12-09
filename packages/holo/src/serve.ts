import { BUILT_IN_ADAPTERS, makeCore } from "#holo/core/core"
import { loadInstalled } from "#holo/installed-adapters"
import { type Places, placesOf, preparedPlaces, stateRoot } from "#holo/places"
import { callService } from "#holo/service"
import { openSqliteStore } from "#holo/store/sqlite"
import { Effect, FileSystem, Path, Schema } from "effect"

export const IDLE_MS = 120_000

const RequestSchema = Schema.Struct({
  method: Schema.String,
  input: Schema.Json,
})
const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(RequestSchema),
)

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const claimLock = (places: Places) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const written = yield* fileSystem
      .writeFileString(places.lock, `${String(process.pid)}\n`, {
        flag: "wx",
        mode: 0o600,
      })
      .pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    if (written) return true
    let held = 0
    for (let tries = 0; tries < 20 && held === 0; tries += 1) {
      const text = (yield* fileSystem
        .readFileString(places.lock)
        .pipe(Effect.orElseSucceed(() => ""))).trim()
      const read = Number(text)
      held = text !== "" && Number.isInteger(read) && read > 0 ? read : 0
      if (held === 0) yield* Effect.sleep(50)
    }
    if (held !== 0 && held !== process.pid && alive(held)) return false
    yield* fileSystem
      .writeFileString(places.lock, `${String(process.pid)}\n`, { mode: 0o600 })
      .pipe(Effect.orDie)
    return true
  })

export const servePlaces = Effect.gen(function* () {
  const root = yield* stateRoot
  return yield* preparedPlaces(yield* placesOf(root))
})

export const serve = (options: { readonly idleMs: number }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const places = yield* servePlaces
      if (!(yield* claimLock(places)))
        return "another holo serve holds this state root"
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const held = yield* fileSystem
            .readFileString(places.lock)
            .pipe(Effect.orElseSucceed(() => ""))
          if (held.trim() === String(process.pid))
            yield* fileSystem.remove(places.lock).pipe(Effect.ignore)
        }),
      )
      const installed = yield* loadInstalled(places)
      const store = yield* openSqliteStore(places)
      const core = makeCore({
        places,
        store,
        adapters: [...installed.adapters, ...BUILT_IN_ADAPTERS],
        missing: installed.missing,
        unreadable: installed.unreadable,
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => core.close()))
      yield* fileSystem
        .makeDirectory(path.dirname(places.socket), {
          recursive: true,
          mode: 0o700,
        })
        .pipe(Effect.ignore)
      yield* fileSystem.remove(places.socket).pipe(Effect.ignore)
      const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const state = { inFlight: 0, last: Date.now(), stopping: false }
      const server = Bun.serve({
        unix: places.socket,
        fetch: async (request) => {
          state.inFlight += 1
          state.last = Date.now()
          try {
            const decoded = decodeRequest(await request.text())
            if (decoded._tag === "None")
              return Response.json({
                ok: false,
                error: {
                  code: "input",
                  message: "holo serve reads one JSON call.",
                },
              })
            const { method, input } = decoded.value
            if (method === "stop") {
              state.stopping = true
              return Response.json({ ok: true, result: { stopping: true } })
            }
            const answer = await Effect.runPromiseWith(context)(
              callService(core, method, input),
            )
            return Response.json(answer)
          } catch (cause) {
            return Response.json({
              ok: false,
              error: { code: "failed", message: String(cause) },
            })
          } finally {
            state.inFlight -= 1
            state.last = Date.now()
          }
        },
      })
      yield* fileSystem.chmod(places.socket, 0o600).pipe(Effect.ignore)
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* Effect.promise(() => server.stop(true))
          yield* fileSystem.remove(places.socket).pipe(Effect.ignore)
        }),
      )
      while (!state.stopping) {
        yield* Effect.sleep(250)
        if (state.inFlight === 0 && Date.now() - state.last >= options.idleMs)
          break
        const ours = yield* fileSystem.exists(places.socket)
        if (!ours) break
      }
      while (state.inFlight > 0) yield* Effect.sleep(50)
      return "stopped"
    }),
  )
