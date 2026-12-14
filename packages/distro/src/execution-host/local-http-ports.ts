import type { RunnerCapabilityMaterialization } from "@outer/invocation-runtime-protocol"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  BunChildProcessSpawner,
  BunFileSystem,
  BunPath,
} from "@effect/platform-bun"
import {
  Data,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Random,
  Schema,
  Stream,
} from "effect"

const lsofProcessLayer = BunChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
)

export const TASK_HTTP_PORT_ENVIRONMENT = "OUTER_TASK_HTTP_PORT"

export function validHttpPort(text: string | undefined) {
  const trimmed = text?.trim()
  if (trimmed === undefined || !/^[0-9]+$/u.test(trimmed)) return undefined
  const port = Number(trimmed)
  return port >= 1 && port <= 65_535 ? port : undefined
}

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

export function reserveTaskHttpPort() {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const first = yield* ephemeralFirst
      const listener = yield* restore(listenOutsideEphemeral(first))
      const port = listener.port
      promised.add(port)
      listener.stop(true)
      return {
        port,
        release: Effect.sync(() => {
          promised.delete(port)
        }),
      }
    }),
  ).pipe(Effect.provide(BunFileSystem.layer))
}

function parseLsofListeningPorts(
  output: string,
  pids: ReadonlySet<number>,
): ReadonlyArray<number> {
  const found = new Set<number>()
  let active = false
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) {
      const pid = Number(line.slice(1))
      active = Number.isInteger(pid) && pids.has(pid)
      continue
    }
    if (!active || !line.startsWith("n")) continue
    const match = /:([0-9]{1,5})$/u.exec(line.slice(1))
    const port = match?.[1] === undefined ? NaN : Number(match[1])
    if (Number.isInteger(port) && port >= 1 && port <= 65_535) found.add(port)
  }
  return [...found].sort((left, right) => left - right)
}

function parseProcListeningPorts(
  content: string,
  inodes: ReadonlySet<string>,
  found: Set<number>,
) {
  for (const line of content.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/u)
    const localAddress = fields[1]
    const state = fields[3]
    const inode = fields[9]
    if (
      localAddress === undefined ||
      state !== "0A" ||
      inode === undefined ||
      !inodes.has(inode)
    )
      continue
    const colon = localAddress.lastIndexOf(":")
    if (colon < 0) continue
    const port = Number.parseInt(localAddress.slice(colon + 1), 16)
    if (Number.isInteger(port) && port >= 1 && port <= 65_535) found.add(port)
  }
}

export function discoveredLocalListeningPorts(
  pids: ReadonlySet<number>,
): Effect.Effect<ReadonlyArray<number>, never, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    if (pids.size === 0) return []
    if (process.platform === "darwin") {
      const output = yield* Effect.scoped(
        Effect.gen(function* () {
          const environmentProjection =
            yield* makeRuntimeExecutableEnvironmentProjection({
              projectionClass: "confinement_provider_host",
              launchDeclaration: { PATH: "/usr/sbin:/usr/bin:/bin" },
            })
          const lookup = yield* spawnProjectedCommand(
            makeProjectedCommand(
              "/usr/sbin/lsof",
              [
                "-nP",
                "-a",
                "-iTCP",
                "-sTCP:LISTEN",
                "-Fpn",
                "-p",
                [...pids].join(","),
              ],
              { environmentProjection, stdin: "ignore" },
            ),
          )
          const stdout = yield* Stream.mkString(
            Stream.decodeText(lookup.stdout),
          ).pipe(Effect.forkScoped)
          yield* Stream.runDrain(lookup.stderr)
          yield* lookup.exitCode
          return yield* Fiber.join(stdout)
        }),
      ).pipe(
        Effect.provide(lsofProcessLayer),
        Effect.orElseSucceed(() => ""),
      )
      return parseLsofListeningPorts(output, pids)
    }
    if (process.platform === "linux") {
      const fs = yield* FileSystem.FileSystem
      const found = new Set<number>()
      for (const pid of pids) {
        const inodes = new Set<string>()
        const entries = yield* fs
          .readDirectory(`/proc/${String(pid)}/fd`)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        for (const entry of entries) {
          const target = yield* fs
            .readLink(`/proc/${String(pid)}/fd/${entry}`)
            .pipe(Effect.orElseSucceed(() => ""))
          const match = /^socket:\[(\d+)\]$/u.exec(target)
          if (match?.[1] !== undefined) inodes.add(match[1])
        }
        if (inodes.size === 0) continue
        for (const file of ["tcp", "tcp6"] as const) {
          const table = yield* fs
            .readFileString(`/proc/${String(pid)}/net/${file}`)
            .pipe(Effect.orElseSucceed(() => ""))
          parseProcListeningPorts(table, inodes, found)
        }
      }
      return [...found].sort((left, right) => left - right)
    }
    return []
  })
}
