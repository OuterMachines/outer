import type { RunnerCapabilityMaterialization } from "@outer/invocation-runtime-protocol"
import { Data, Effect, FileSystem, Option, Random, Schema } from "effect"

export class LocalHttpPortsUnavailable extends Data.TaggedError(
  "LocalHttpPortsUnavailable",
)<{ readonly message: string; readonly cause?: unknown }> {}

const HARNESS_LOCAL_HTTP_SERVERS = 2

export function harnessLocalHttpPortCount(input: {
  readonly networkDenied: boolean
  readonly sharedModelEndpoint: boolean
  readonly capabilities:
    | Pick<
        RunnerCapabilityMaterialization,
        "processorExecution" | "llmHarnesses"
      >
    | undefined
}) {
  const executions = [
    input.capabilities?.processorExecution,
    ...(input.capabilities?.llmHarnesses ?? []),
  ]
  return input.networkDenied
    ? executions.filter((execution) => execution?.localHttpServer === true)
        .length *
        HARNESS_LOCAL_HTTP_SERVERS +
        (!input.sharedModelEndpoint &&
        executions.some(
          (execution) => (execution?.modelEndpointAdapters?.length ?? 0) > 0,
        )
          ? 1
          : 0)
    : 0
}

const LINUX_EPHEMERAL_PORTS = "/proc/sys/net/ipv4/ip_local_port_range"
const DARWIN_EPHEMERAL_FIRST = 49152
const LOCAL_HTTP_PORT_FIRST = 20000
const LOCAL_HTTP_PORT_TRIES = 64

const ephemeralFirst = Effect.gen(function* () {
  if (process.platform !== "linux") return DARWIN_EPHEMERAL_FIRST
  const range = yield* (yield* FileSystem.FileSystem)
    .readFileString(LINUX_EPHEMERAL_PORTS)
    .pipe(Effect.orElseSucceed(() => ""))
  const first = Number.parseInt(range.trim().split(/\s+/u)[0] ?? "", 10)
  return Number.isInteger(first) ? first : DARWIN_EPHEMERAL_FIRST
})

const listenOn = (port: number) =>
  Effect.try({
    try: () =>
      Bun.listen({
        hostname: "127.0.0.1",
        port,
        socket: {
          data: (socket) => {
            socket.end()
          },
        },
      }),
    catch: (cause) =>
      new LocalHttpPortsUnavailable({
        message: `The worker's local HTTP port could not be reserved: ${String(cause)}`,
        cause,
      }),
  })

const promised = new Set<number>()

export const localHttpPortIsFree = (port: number) =>
  listenOn(port).pipe(
    Effect.map((listener) => {
      listener.stop(true)
      return true
    }),
    Effect.orElseSucceed(() => false),
  )

const listenUnpromised = (port: number) =>
  Effect.gen(function* () {
    const listener = yield* listenOn(port)
    if (!promised.has(listener.port)) return Option.some(listener)
    listener.stop(true)
    return Option.none<typeof listener>()
  })

const RefusalCodeSchema = Schema.Struct({ code: Schema.String })

const refusalOf = (cause: unknown) =>
  Option.match(Schema.decodeUnknownOption(RefusalCodeSchema)(cause), {
    onSome: (refusal) => refusal.code,
    onNone: () => (cause instanceof Error ? cause.message : String(cause)),
  })

const listenOutsideEphemeral = (first: number) =>
  Effect.gen(function* () {
    const ranged = first - LOCAL_HTTP_PORT_FIRST >= LOCAL_HTTP_PORT_TRIES
    let heldHere = 0
    const refused = new Map<string, number>()
    for (let tried = 0; tried < LOCAL_HTTP_PORT_TRIES; tried += 1) {
      const port = ranged
        ? yield* Random.nextIntBetween(LOCAL_HTTP_PORT_FIRST, first)
        : 0
      const listener = yield* listenUnpromised(port).pipe(
        Effect.tap((held) =>
          Effect.sync(() => {
            if (Option.isNone(held)) heldHere += 1
          }),
        ),
        Effect.catch((refusal) =>
          Effect.sync(() => {
            const reason = refusalOf(refusal.cause)
            refused.set(reason, (refused.get(reason) ?? 0) + 1)
            return Option.none()
          }),
        ),
      )
      if (Option.isSome(listener)) return listener.value
    }
    const reasons = [...refused].map(
      ([reason, count]) => `${String(count)} refused with ${reason}`,
    )
    return yield* new LocalHttpPortsUnavailable({
      message: `No local HTTP port this computer's other places were not given could be reserved in ${String(LOCAL_HTTP_PORT_TRIES)} tries: ${[`${String(heldHere)} held by its other places`, ...reasons].join(", ")}.`,
    })
  })

export function reserveInstanceLocalHttpPorts(count: number) {
  return Effect.gen(function* () {
    const first = yield* ephemeralFirst
    const reservations = yield* Effect.forEach(
      Array.from({ length: count }),
      () =>
        Effect.acquireRelease(listenOutsideEphemeral(first), (listener) =>
          Effect.sync(() => listener.stop(true)),
        ).pipe(
          Effect.tap((listener) =>
            Effect.acquireRelease(
              Effect.sync(() => promised.add(listener.port)),
              () => Effect.sync(() => promised.delete(listener.port)),
            ),
          ),
        ),
    )
    return {
      ports: reservations.map((listener) => listener.port),
      release: Effect.sync(() => {
        for (const listener of reservations) listener.stop(true)
      }),
    }
  })
}
