import {
  earlierGatewayRunning,
  liveLegacyLeaseHolder,
  type SubstrateLeaseError,
} from "@outer/gate/substrate"
import { Clock, Effect, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const decodeLegacyState = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ baseUrl: Schema.String, shutdownToken: Schema.String }),
  ),
)
const decodeLegacyTokens = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ shutdownToken: Schema.String })),
)
const decodeLegacyPointer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String })),
)

function readText(path: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* fileSystem.readFileString(path).pipe(Effect.option)
  })
}

function processAlive(pid: number) {
  return Effect.sync(() => {
    try {
      process.kill(pid, 0)
      return true
    } catch (cause) {
      return Predicate.hasProperty(cause, "code") && cause.code === "EPERM"
    }
  })
}

function waitForExit(pid: number, timeoutMs: number) {
  return Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (!(yield* processAlive(pid))) return true
      yield* Effect.sleep("100 millis")
    }
    return !(yield* processAlive(pid))
  })
}

function requestShutdown(url: string, token: string) {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${url}/__outer/server/shutdown`, {
        method: "POST",
        headers: { connection: "close", "x-outer-shutdown-token": token },
        signal: AbortSignal.timeout(2_000),
      })
      await response.arrayBuffer()
      return response.ok
    },
    catch: () => false,
  }).pipe(Effect.catch(() => Effect.succeed(false)))
}

export function stopLegacyGateway(input: {
  readonly runtimeRoot: string
  readonly stateFile: string
  readonly tokenFile: string
}): Effect.Effect<void, SubstrateLeaseError, FileSystem | Path> {
  return Effect.gen(function* () {
    const path = yield* Path
    const holder = yield* liveLegacyLeaseHolder({
      substrateRoot: input.runtimeRoot,
    })
    if (holder === undefined) return
    const state = Option.getOrUndefined(
      Option.flatMap(yield* readText(input.stateFile), decodeLegacyState),
    )
    const tokens = Option.getOrUndefined(
      Option.flatMap(yield* readText(input.tokenFile), decodeLegacyTokens),
    )
    const pointer = Option.getOrUndefined(
      Option.flatMap(
        yield* readText(path.join(input.runtimeRoot, "gateway.pointer")),
        decodeLegacyPointer,
      ),
    )
    const url = state?.baseUrl ?? pointer?.url
    const token = state?.shutdownToken ?? tokens?.shutdownToken
    yield* Effect.logInfo(
      `An earlier Outer is still running on ${input.runtimeRoot} as process ${holder.pid}; stopping it first.`,
    )
    const requested =
      url !== undefined && token !== undefined
        ? yield* requestShutdown(url, token)
        : false
    if (yield* waitForExit(holder.pid, requested ? 15_000 : 1_000)) return
    yield* Effect.sync(() => process.kill(holder.pid, "SIGTERM")).pipe(
      Effect.ignore,
    )
    if (yield* waitForExit(holder.pid, 10_000)) return
    yield* Effect.fail(
      earlierGatewayRunning({
        substrateRoot: input.runtimeRoot,
        pid: holder.pid,
      }),
    )
  })
}
