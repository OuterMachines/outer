import type { RuntimeExecutableApi } from "#services/runtime-executable/service"
import type { HostExecServer } from "#services/host-process/exec-server"
import {
  RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES,
  runtimeExecutableInternalModePermission,
  RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION,
} from "#services/runtime-executable/types"
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net"
import {
  Data,
  Deferred,
  Effect,
  FileSystem,
  Option,
  Path,
  Ref,
  Schema,
  type Scope,
} from "effect"
import type { PlaceError } from "#services/place/service"
import { unlessStoppingSilently } from "#services/host-process/local-places"

const PortSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65535 }),
)

export const SandboxBridgePlanSchema = Schema.Struct({
  outbound: Schema.Array(
    Schema.Struct({
      address: Schema.NonEmptyString,
      port: PortSchema,
      socket: Schema.NonEmptyString,
    }),
  ),
  served: Schema.Array(
    Schema.Struct({
      port: PortSchema,
      address: Schema.optional(Schema.NonEmptyString),
      socket: Schema.NonEmptyString,
    }),
  ),
}).annotate({
  identifier: "SandboxBridgePlan",
  description:
    "What one relay of a sandbox's bridge serves: each outbound endpoint listens at its own address and port and reaches its socket; each served socket listens at its path and reaches its address, loopback unless it names one, at its port. The relay inside the sandbox's network namespace and the relay beside it on the host each serve one half of the bridge, so neither half lives in the Gateway.",
})
export type SandboxBridgePlan = typeof SandboxBridgePlanSchema.Type

const RelayStartSchema = Schema.Union([
  Schema.Struct({ pid: Schema.Int }),
  Schema.Struct({
    addressInUse: Schema.Struct({
      address: Schema.NonEmptyString,
      port: PortSchema,
    }),
  }),
])

export class SandboxBridgeFailed extends Data.TaggedError(
  "SandboxBridgeFailed",
)<{
  readonly message: string
  readonly occupiedHostPort?: number
  readonly cause?: unknown
}> {}

export const SANDBOX_BRIDGE_PLAN_ENVIRONMENT_NAME = "OUTER_SANDBOX_BRIDGE_PLAN"

type Endpoint =
  | { readonly path: string }
  | { readonly host: string; readonly port: number }

const NSENTER = "/usr/bin/nsenter"
const BUBBLEWRAP = "/usr/bin/bwrap"
const JOIN_NAMESPACE_NAME = "outer-sandbox-bridge"
const RELAY_READY_DEADLINE = "60 seconds"
const SOCKET_LINK = /^socket:\[(\d+)\]$/u
const SERVED_SOCKET = /\/served-(\d+)$/u
const LISTENING_TCP_STATE = "0A"
const LISTENING_UNIX_FLAGS = "00010000"
const JOIN_NAMESPACE_SCRIPT =
  'test "$(PATH=/usr/bin:/bin readlink "/proc/$1/ns/net")" = "$2" || exit 125; target=$1; shift 2; exec /usr/bin/nsenter --target "$target" --user --net --preserve-credentials -- "$@"'

function described(endpoint: Endpoint) {
  return "path" in endpoint
    ? endpoint.path
    : `${endpoint.host}:${endpoint.port}`
}

function relayConnection(client: Socket, target: Endpoint, open: Set<Socket>) {
  const upstream = createConnection({ ...target, allowHalfOpen: true })
  const close = () => {
    client.destroy()
    upstream.destroy()
  }
  for (const socket of [client, upstream]) {
    open.add(socket)
    socket.once("close", () => open.delete(socket))
    socket.once("error", close)
  }
  client.pipe(upstream)
  upstream.pipe(client)
}

const ListenRefusalSchema = Schema.Struct({ code: Schema.String })

function listenRefusalOf(cause: unknown) {
  return Option.match(Schema.decodeUnknownOption(ListenRefusalSchema)(cause), {
    onSome: (refusal) => refusal.code,
    onNone: () => (cause instanceof Error ? cause.message : String(cause)),
  })
}

function forward(from: Endpoint, to: Endpoint) {
  const open = new Set<Socket>()
  return Effect.acquireRelease(
    Effect.callback<Server, SandboxBridgeFailed>((resume) => {
      const server = createServer({ allowHalfOpen: true }, (client) =>
        relayConnection(client, to, open),
      )
      server.once("error", (cause) =>
        resume(
          Effect.fail(
            new SandboxBridgeFailed({
              message: `The bridge could not listen on ${described(from)}: ${listenRefusalOf(cause)}.`,
              cause,
            }),
          ),
        ),
      )
      server.listen(from, () => {
        server.removeAllListeners("error")
        server.on("error", () => undefined)
        resume(Effect.succeed(server))
      })
    }),
    (server) =>
      Effect.callback<void>((resume) => {
        for (const socket of open) socket.destroy()
        server.close(() => resume(Effect.void))
      }),
  )
}

export function runSandboxBridgeRelay(admittedPlan: string | undefined) {
  return Effect.gen(function* () {
    const plan = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(SandboxBridgePlanSchema),
    )(admittedPlan).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxBridgeFailed({
            message: "The sandbox bridge relay takes one plan.",
            cause,
          }),
      ),
    )
    for (const endpoint of plan.outbound)
      yield* forward(
        { host: endpoint.address, port: endpoint.port },
        { path: endpoint.socket },
      ).pipe(
        Effect.tapError((failure) =>
          Effect.sync(() => {
            if (listenRefusalOf(failure.cause) !== "EADDRINUSE") return
            const { address, port } = endpoint
            process.stdout.write(
              `${JSON.stringify({ addressInUse: { address, port } })}\n`,
            )
          }),
        ),
      )
    for (const endpoint of plan.served)
      yield* forward(
        { path: endpoint.socket },
        { host: endpoint.address ?? "127.0.0.1", port: endpoint.port },
      )
    yield* Effect.sync(() =>
      process.stdout.write(`${JSON.stringify({ pid: process.pid })}\n`),
    )
    return yield* Effect.never
  }).pipe(Effect.scoped)
}

type BridgeRelayStarted = {
  readonly holderProcessId: number
  readonly relayProcessId: number
}

function startBridgeRelay(input: {
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "identity" | "environmentProjection" | "internalSpawnSpec"
  >
  readonly execServer: Effect.Effect<HostExecServer, PlaceError, Scope.Scope>
  readonly plan: SandboxBridgePlan
  readonly confinement?: {
    readonly kind: "wrapped"
    readonly command: string
    readonly args: ReadonlyArray<string>
  }
}) {
  return Effect.gen(function* () {
    const failed = (message: string) => (cause: unknown) =>
      new SandboxBridgeFailed({ message, cause })
    const admitted = `sandbox-bridge:${crypto.randomUUID()}`
    const artifact =
      RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES["sandbox-bridge"]
    const launch = yield* input.runtimeExecutable
      .internalSpawnSpec("sandbox-bridge", {
        environmentProjection:
          yield* input.runtimeExecutable.environmentProjection(
            "confinement_provider_host",
            { PATH: "/usr/bin:/bin" },
          ),
        ...(input.confinement === undefined
          ? {}
          : { confinement: input.confinement }),
        admission: {
          schemaVersion: RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION,
          protocolVersion: "1.0.0",
          mode: "sandbox-bridge",
          parentExecutable: input.runtimeExecutable.identity,
          artifactContentAddress: artifact,
          authority: { kind: "gateway" },
          grant: {
            grantId: admitted,
            permissions: [
              runtimeExecutableInternalModePermission("sandbox-bridge"),
            ],
            reaches: [{ kind: "artifact", contentAddress: artifact }],
          },
          transport: {
            kind: "inherited-authenticated-pipe",
            controlDescriptor: 3,
            inputDescriptor: 0,
            outputDescriptor: 1,
            errorDescriptor: 2,
          },
          cancellation: { cancellationId: admitted, deadlineEpochMs: null },
          hostAuthentication: {
            nonce: crypto.randomUUID(),
            oneTimeToken: crypto.randomUUID(),
          },
          execution: {
            kind: "builtin",
            environment: {
              [SANDBOX_BRIDGE_PLAN_ENVIRONMENT_NAME]: JSON.stringify(
                input.plan,
              ),
            },
          },
        },
      })
      .pipe(Effect.mapError(failed("The bridge's relay could not start.")))
    const holder = yield* input.execServer.pipe(
      Effect.flatMap((server) =>
        server.spawn({
          command: launch.command,
          args: launch.args,
          cwd: launch.cwd ?? "/",
          env: launch.env,
          admission: launch.admission,
          role: "bridge",
        }),
      ),
      Effect.mapError(failed("The bridge's relay could not start.")),
    )
    const diagnostics = yield* Ref.make("")
    const firstLine = yield* Deferred.make<string>()
    yield* Effect.gen(function* () {
      let stdout = ""
      while (true) {
        const output = yield* holder.output
        if (output.kind === "exit") return
        const text = new TextDecoder().decode(output.payload)
        if (output.kind === "stderr")
          yield* Ref.update(diagnostics, (tail) =>
            `${tail}${text}`.slice(-4_096),
          )
        else {
          stdout += text
          const end = stdout.indexOf("\n")
          if (end >= 0) yield* Deferred.succeed(firstLine, stdout.slice(0, end))
        }
      }
    }).pipe(
      Effect.ignore,
      Effect.ensuring(Deferred.succeed(firstLine, "")),
      Effect.forkScoped,
    )
    const line = yield* Deferred.await(firstLine).pipe(
      Effect.timeoutOrElse({
        duration: RELAY_READY_DEADLINE,
        orElse: () => Effect.succeed(""),
      }),
    )
    const ready = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(RelayStartSchema),
    )(line).pipe(
      Effect.catch((cause) =>
        Ref.get(diagnostics).pipe(
          Effect.flatMap((tail) =>
            Effect.fail(
              new SandboxBridgeFailed({
                message: `The bridge's relay did not become ready: ${tail.trim() || "it gave no reason"}.`,
                cause,
              }),
            ),
          ),
        ),
      ),
    )
    if ("addressInUse" in ready) {
      const { address, port } = ready.addressInUse
      const host = input.confinement === undefined
      const served =
        host &&
        address === "127.0.0.1" &&
        input.plan.outbound.some(
          (entry) => entry.address === address && entry.port === port,
        )
      return yield* new SandboxBridgeFailed({
        message: `The bridge could not listen on ${address}:${port} in the ${host ? "host" : "sandbox"} network: EADDRINUSE.`,
        ...(served ? { occupiedHostPort: port } : {}),
      })
    }
    return {
      holderProcessId: holder.processId,
      relayProcessId: ready.pid,
    } satisfies BridgeRelayStarted
  })
}

export function openSandboxBridge(input: {
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "identity" | "environmentProjection" | "internalSpawnSpec"
  >
  readonly execServer: Effect.Effect<HostExecServer, PlaceError, Scope.Scope>
  readonly outbound: ReadonlyArray<{
    readonly address: string
    readonly port: number
  }>
  readonly served: ReadonlyArray<number>
  readonly into?: {
    readonly command: string
    readonly args: ReadonlyArray<string>
  }
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const failed = (message: string) => (cause: unknown) =>
      new SandboxBridgeFailed({ message, cause })
    if (
      !(yield* fileSystem
        .exists(NSENTER)
        .pipe(Effect.orElseSucceed(() => false)))
    )
      return yield* new SandboxBridgeFailed({
        message: `Joining a sandbox's network namespace needs ${NSENTER} from util-linux, and this computer has none.`,
      })
    const directory = yield* Effect.acquireRelease(
      fileSystem
        .makeTempDirectory({ prefix: "outer-bridge-" })
        .pipe(
          Effect.mapError(
            failed("The bridge's socket folder could not be made."),
          ),
        ),
      (made) =>
        unlessStoppingSilently(
          fileSystem.remove(made, { recursive: true }).pipe(Effect.ignore),
        ),
    )
    const plan: SandboxBridgePlan = {
      outbound: [
        ...new Map(
          input.outbound.map((endpoint) => [
            `${endpoint.address}:${endpoint.port}`,
            endpoint,
          ]),
        ).values(),
      ].map((endpoint, index) => ({
        address: endpoint.address,
        port: endpoint.port,
        socket: path.join(directory, `out-${index}`),
      })),
      served: [...new Set(input.served)].map((port) => ({
        port,
        socket: path.join(directory, `served-${port}`),
      })),
    }
    const beside = startBridgeRelay({
      runtimeExecutable: input.runtimeExecutable,
      execServer: input.execServer,
      plan: {
        outbound: plan.served.map((endpoint) => ({
          address: "127.0.0.1",
          port: endpoint.port,
          socket: endpoint.socket,
        })),
        served: plan.outbound.map((endpoint) => ({
          port: endpoint.port,
          address: endpoint.address,
          socket: endpoint.socket,
        })),
      },
    })
    const within = startBridgeRelay({
      runtimeExecutable: input.runtimeExecutable,
      execServer: input.execServer,
      plan,
      confinement:
        input.into !== undefined
          ? {
              kind: "wrapped",
              command: input.into.command,
              args: [...input.into.args],
            }
          : {
              kind: "wrapped",
              command: BUBBLEWRAP,
              args: [
                "--unshare-user",
                "--unshare-net",
                "--die-with-parent",
                "--cap-drop",
                "ALL",
                "--ro-bind",
                "/",
                "/",
                "--dev-bind",
                "/dev",
                "/dev",
                "--bind",
                directory,
                directory,
                "--",
              ],
            },
    })
    const [, inside] = yield* Effect.all([beside, within], {
      concurrency: "unbounded",
    })
    const status = yield* fileSystem
      .readFileString(`/proc/${inside.relayProcessId}/status`)
      .pipe(Effect.mapError(failed("The bridge's relay cannot be observed.")))
    const own = yield* fileSystem
      .readLink("/proc/self/ns/net")
      .pipe(
        Effect.mapError(
          failed("This process's network namespace cannot be read."),
        ),
      )
    const network = yield* fileSystem
      .readLink(`/proc/${inside.relayProcessId}/ns/net`)
      .pipe(
        Effect.mapError(
          failed("The bridge's network namespace cannot be read."),
        ),
      )
    const started =
      input.into === undefined
        ? /^PPid:\s*(\d+)$/mu.exec(status)?.[1] ===
          String(inside.holderProcessId)
        : inside.relayProcessId === inside.holderProcessId
    if (!started || network === own)
      return yield* new SandboxBridgeFailed({
        message:
          "The bridge's relay is not the isolated process this bridge started.",
      })
    return {
      command: "/bin/sh",
      args: [
        "-c",
        JOIN_NAMESPACE_SCRIPT,
        JOIN_NAMESPACE_NAME,
        String(inside.relayProcessId),
        network,
      ],
    }
  })
}

export function sandboxBridgeJoinOf(launch: {
  readonly command: string
  readonly args: ReadonlyArray<string>
}) {
  const [flag, script, name, relay, network, ...sandbox] = launch.args
  return launch.command === "/bin/sh" &&
    flag === "-c" &&
    script === JOIN_NAMESPACE_SCRIPT &&
    name === JOIN_NAMESPACE_NAME &&
    relay !== undefined &&
    /^\d+$/u.test(relay) &&
    network !== undefined
    ? { relayProcessId: Number(relay), network, sandbox }
    : undefined
}

function listeningTcp(table: string, sockets: ReadonlySet<string>) {
  return table
    .split("\n")
    .slice(1)
    .flatMap((row) => {
      const [, local, , state, , , , , , inode] = row.trim().split(/\s+/u)
      const [address, port] = local?.split(":") ?? []
      return state === LISTENING_TCP_STATE &&
        inode !== undefined &&
        sockets.has(inode) &&
        address?.length === 8 &&
        port !== undefined
        ? [
            `${(address.match(/../gu) ?? [])
              .reverse()
              .map((octet) => Number.parseInt(octet, 16))
              .join(".")}:${Number.parseInt(port, 16)}`,
          ]
        : []
    })
}

function servedUnix(table: string, sockets: ReadonlySet<string>) {
  return table
    .split("\n")
    .slice(1)
    .flatMap((row) => {
      const [, , , flags, , , inode, path] = row.trim().split(/\s+/u)
      const port = SERVED_SOCKET.exec(path ?? "")?.[1]
      return flags === LISTENING_UNIX_FLAGS &&
        inode !== undefined &&
        sockets.has(inode) &&
        port !== undefined
        ? [Number(port)]
        : []
    })
}

export function readSandboxBridge(relayProcessId: number) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const network = yield* fileSystem.readLink(`/proc/${relayProcessId}/ns/net`)
    if (network === (yield* fileSystem.readLink("/proc/self/ns/net")))
      return yield* new SandboxBridgeFailed({
        message: "The bridge's relay shares this process's network namespace.",
      })
    const descriptors = yield* fileSystem.readDirectory(
      `/proc/${relayProcessId}/fd`,
    )
    const sockets = new Set(
      (yield* Effect.forEach(descriptors, (descriptor) =>
        fileSystem
          .readLink(`/proc/${relayProcessId}/fd/${descriptor}`)
          .pipe(Effect.orElseSucceed(() => "")),
      )).flatMap((link) => SOCKET_LINK.exec(link)?.[1] ?? []),
    )
    return {
      network,
      outbound: listeningTcp(
        yield* fileSystem.readFileString(`/proc/${relayProcessId}/net/tcp`),
        sockets,
      ),
      served: servedUnix(
        yield* fileSystem.readFileString(`/proc/${relayProcessId}/net/unix`),
        sockets,
      ),
    }
  })
}
