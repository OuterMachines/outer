import dgram from "node:dgram"
import net from "node:net"
import type { OuterNamesOnThisComputer } from "@outer/gate/contracts/private-network"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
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
  Context,
  Data,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Scope,
  Stream,
} from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerServices } from "#outer/private-network/computer-services"

const RESOLVER_PATH = "/etc/resolver/outer"
const RESOLVER_MARKER = "# Outer: .outer names for every program on this Mac"
const COMPUTER_LINE = "# outer-computer "
const DAEMON_LABEL = "computer.outer.loopback-addresses"
const DAEMON_PATH = `/Library/LaunchDaemons/${DAEMON_LABEL}.plist`
const ADDRESS_COUNT = 64
const ADDRESS_PREFIX = "127.77.0."
const NAME_TTL_SECONDS = 5
const DNS_TYPE_A = 1
const DNS_TYPE_ANY = 255
const DNS_NAME_ERROR = 3
const DNS_REFUSED = 5

export class MacOuterNamesError extends Data.TaggedError("MacOuterNamesError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const addressAt = (index: number) => `${ADDRESS_PREFIX}${index + 1}`

const addressesCommand = (flag: "alias" | "-alias") =>
  `for n in $(/usr/bin/jot ${ADDRESS_COUNT} 1); do /sbin/ifconfig lo0 ${flag} ${ADDRESS_PREFIX}$n${flag === "alias" ? " up" : ""}; done`

const daemonPlist = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  "<dict>",
  "  <key>Label</key>",
  `  <string>${DAEMON_LABEL}</string>`,
  "  <key>ProgramArguments</key>",
  "  <array>",
  "    <string>/bin/sh</string>",
  "    <string>-c</string>",
  `    <string>${addressesCommand("alias")}</string>`,
  "  </array>",
  "  <key>RunAtLoad</key>",
  "  <true/>",
  "</dict>",
  "</plist>",
].join("\n")

const notOurs = (computerId: string) =>
  `[ -e ${RESOLVER_PATH} ] && ! /usr/bin/grep -qxF '${COMPUTER_LINE}${computerId}' ${RESOLVER_PATH}`

const ANOTHER_OUTER =
  "Another Outer on this Mac answers .outer names; turn it off there first."

const leaveOthersAlone = (computerId: string) =>
  `if ${notOurs(computerId)}; then echo "${RESOLVER_PATH} belongs to another program; Outer leaves it alone." >&2; exit 3; fi`

const macOuterNamesInstallScript = (input: {
  readonly port: number
  readonly computerId: string
}) =>
  [
    "set -eu",
    leaveOthersAlone(input.computerId),
    "/bin/mkdir -p /etc/resolver",
    `/usr/bin/printf '%s\\n' '${RESOLVER_MARKER}' '${COMPUTER_LINE}${input.computerId}' 'nameserver 127.0.0.1' 'port ${input.port}' > ${RESOLVER_PATH}`,
    `/bin/cat > ${DAEMON_PATH} <<'PLIST'`,
    daemonPlist,
    "PLIST",
    `/usr/sbin/chown root:wheel ${DAEMON_PATH}`,
    `/bin/chmod 644 ${DAEMON_PATH}`,
    `/bin/launchctl bootout system/${DAEMON_LABEL} 2>/dev/null || true`,
    `/bin/launchctl bootstrap system ${DAEMON_PATH}`,
  ].join("\n")

const macOuterNamesUndoScript = (computerId: string) =>
  [
    "set -u",
    leaveOthersAlone(computerId),
    `/bin/launchctl bootout system/${DAEMON_LABEL} 2>/dev/null || true`,
    `/bin/rm -f ${DAEMON_PATH}`,
    `${addressesCommand("-alias")} 2>/dev/null || true`,
    `/bin/rm -f ${RESOLVER_PATH}`,
  ].join("\n")

const installed = Effect.gen(function* () {
  const text = yield* (yield* FileSystem.FileSystem)
    .readFileString(RESOLVER_PATH)
    .pipe(Effect.orElseSucceed(() => ""))
  if (!text.includes(RESOLVER_MARKER)) return Option.none()
  const lines = text.split("\n").map((line) => line.trim())
  const port = Number(
    lines.find((line) => line.startsWith("port "))?.slice("port ".length),
  )
  const computer = lines
    .find((line) => line.startsWith(COMPUTER_LINE))
    ?.slice(COMPUTER_LINE.length)
  return Number.isInteger(port) && port > 0 && computer !== undefined
    ? Option.some({ port, computer })
    : Option.none()
})

const NAME_SERVER_PORTS = { first: 53_000, count: 1_000 }

const nameServerPortOf = (computerId: string) => {
  let hash = 2_166_136_261
  for (let index = 0; index < computerId.length; index += 1)
    hash = Math.imul(hash ^ computerId.charCodeAt(index), 16_777_619)
  return NAME_SERVER_PORTS.first + ((hash >>> 0) % NAME_SERVER_PORTS.count)
}

const udpPort = (wanted: number) =>
  Effect.callback<number, MacOuterNamesError>((resume) => {
    const probe = dgram.createSocket("udp4")
    probe.once("error", (cause) =>
      resume(
        Effect.fail(
          new MacOuterNamesError({
            message: "No port was free for the .outer name server.",
            cause,
          }),
        ),
      ),
    )
    probe.bind(wanted, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resume(Effect.succeed(port)))
    })
  })

const appleScriptText = (text: string) =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`

const asAdministrator = (script: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "outer-names-",
      })
      const file = path.join(directory, "outer-names.sh")
      yield* fileSystem.writeFileString(file, `${script}\n`, { mode: 0o600 })
      const environmentProjection =
        yield* makeRuntimeExecutableEnvironmentProjection({
          projectionClass: "confinement_provider_host",
          launchDeclaration: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
        })
      const asked = yield* spawnProjectedCommand(
        makeProjectedCommand(
          "/usr/bin/osascript",
          [
            "-e",
            `do shell script ${appleScriptText(`/bin/sh '${file.replaceAll("'", "'\\''")}'`)} with prompt ${appleScriptText("Outer needs your administrator password to change how this Mac looks up .outer names.")} with administrator privileges`,
          ],
          { environmentProjection, stdin: "ignore" },
        ),
      )
      const stderr = yield* Stream.mkString(
        Stream.decodeText(asked.stderr),
      ).pipe(Effect.forkScoped)
      yield* Stream.runDrain(asked.stdout)
      const exitCode = Number(yield* asked.exitCode)
      const said = (yield* Fiber.join(stderr)).trim()
      if (exitCode !== 0)
        yield* Effect.fail(
          new MacOuterNamesError({
            message: said.includes("User canceled")
              ? "The administrator password was not given, so nothing changed."
              : `The administrator step did not finish: ${said || `osascript exited ${exitCode}`}`,
          }),
        )
    }),
  ).pipe(
    Effect.mapError((cause) =>
      cause instanceof MacOuterNamesError
        ? cause
        : new MacOuterNamesError({
            message: "The administrator step could not start.",
            cause,
          }),
    ),
  )

const question = (message: Buffer) => {
  if (message.byteLength < 17 || message.readUInt16BE(4) !== 1) return undefined
  const labels: Array<string> = []
  let offset = 12
  while (offset < message.byteLength) {
    const length = message[offset] ?? 0
    if (length === 0) break
    if (length > 63) return undefined
    labels.push(
      message
        .subarray(offset + 1, offset + 1 + length)
        .toString("latin1")
        .toLowerCase(),
    )
    offset += length + 1
  }
  const end = offset + 5
  if (end > message.byteLength) return undefined
  return {
    labels,
    type: message.readUInt16BE(offset + 1),
    section: message.subarray(12, end),
  }
}

const answer = (input: {
  readonly query: Buffer
  readonly section: Buffer
  readonly code: number
  readonly address: string | undefined
}) => {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(input.query.readUInt16BE(0), 0)
  header.writeUInt16BE(
    0x8000 | 0x0400 | (input.query.readUInt16BE(2) & 0x0100) | input.code,
    2,
  )
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(input.address === undefined ? 0 : 1, 6)
  if (input.address === undefined) return Buffer.concat([header, input.section])
  const record = Buffer.alloc(16)
  record.writeUInt16BE(0xc00c, 0)
  record.writeUInt16BE(DNS_TYPE_A, 2)
  record.writeUInt16BE(1, 4)
  record.writeUInt32BE(NAME_TTL_SECONDS, 6)
  record.writeUInt16BE(4, 10)
  for (const [index, part] of input.address.split(".").entries())
    record.writeUInt8(Number(part), 12 + index)
  return Buffer.concat([header, input.section, record])
}

const serve = (input: {
  readonly port: number
  readonly personId: Effect.Effect<string | null>
  readonly services: Context.Service.Shape<typeof ComputerServices>
}) =>
  Effect.gen(function* () {
    const addresses = new Map<string, string>()
    const listeners = new Map<string, net.Server>()
    const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect)
    const forward = (label: string, port: number) => (client: net.Socket) => {
      client.pause()
      client.on("error", () => client.destroy())
      void run(
        Effect.gen(function* () {
          const personId = yield* input.personId
          if (personId === null)
            return yield* Effect.sync(() => client.destroy())
          const reached = yield* input.services
            .reachAsPerson({ personId, hostname: `${label}.outer`, port })
            .pipe(Effect.result)
          if (reached._tag === "Failure") {
            yield* Effect.logWarning(
              `A program on this Mac asked for ${label}.outer:${port}: ${reached.failure.message}`,
            )
            return yield* Effect.sync(() => client.destroy())
          }
          const upstream = reached.success
          return yield* Effect.sync(() => {
            if (client.destroyed) {
              upstream.destroy()
              return
            }
            upstream.on("error", () => client.destroy())
            client.once("close", () => upstream.destroy())
            upstream.once("close", () => client.destroy())
            client.pipe(upstream)
            upstream.pipe(client)
          })
        }),
      )
    }
    const listen = (address: string, label: string, port: number) => {
      const key = `${address}:${port}`
      if (listeners.has(key)) return
      const server = net.createServer(forward(label, port))
      server.on("error", () => listeners.delete(key))
      listeners.set(key, server)
      server.listen({ host: address, port })
    }
    const resolve = (label: string) =>
      Effect.gen(function* () {
        const personId = yield* input.personId
        if (personId === null) return undefined
        const named = (yield* input.services.personNames(personId)).find(
          (entry) => entry.label === label,
        )
        if (named === undefined) return undefined
        const address =
          addresses.get(label) ??
          (addresses.size < ADDRESS_COUNT
            ? addressAt(addresses.size)
            : undefined)
        if (address === undefined) return undefined
        addresses.set(label, address)
        for (const port of named.ports) listen(address, label, port)
        return address
      })
    const socket = dgram.createSocket("udp4")
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        socket.close()
        for (const server of listeners.values()) server.close()
        listeners.clear()
      }),
    )
    socket.on("message", (query, remote) => {
      const asked = question(query)
      if (asked === undefined) return
      const reply = (code: number, address: string | undefined) =>
        socket.send(
          answer({ query, section: asked.section, code, address }),
          remote.port,
          remote.address,
        )
      const [label, suffix, ...rest] = asked.labels
      if (label === undefined || suffix !== "outer" || rest.length > 0) {
        reply(DNS_REFUSED, undefined)
        return
      }
      void run(resolve(label)).then((address) =>
        address === undefined
          ? reply(DNS_NAME_ERROR, undefined)
          : reply(
              0,
              asked.type === DNS_TYPE_A || asked.type === DNS_TYPE_ANY
                ? address
                : undefined,
            ),
      )
    })
    yield* Effect.callback<void, MacOuterNamesError>((resume) => {
      socket.once("error", (cause) =>
        resume(
          Effect.fail(
            new MacOuterNamesError({
              message: `The .outer name server could not listen on port ${input.port}.`,
              cause,
            }),
          ),
        ),
      )
      socket.bind(input.port, "127.0.0.1", () => resume(Effect.void))
    })
  })

type MacOuterNamesApi = {
  readonly status: Effect.Effect<OuterNamesOnThisComputer>
  readonly set: (input: {
    readonly enabled: boolean
  }) => Effect.Effect<OuterNamesOnThisComputer, MacOuterNamesError>
}

export class MacOuterNames extends Context.Service<
  MacOuterNames,
  MacOuterNamesApi
>()("@outer/distro/MacOuterNames") {}

const platformLayer = Layer.mergeAll(
  BunFileSystem.layer,
  BunPath.layer,
  BunChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  ),
)

export const macOuterNamesLayer = Layer.effect(
  MacOuterNames,
  Effect.gen(function* () {
    const services = yield* ComputerServices
    const database = yield* SqliteGatewayDatabase
    const local = yield* LocalComputerIdentity
    const ownerScope = yield* Effect.scope
    const mac = process.platform === "darwin"
    const personId = database.db
      .select({ personId: outerServerSettings.hostOwnerPersonId })
      .from(outerServerSettings)
      .get()
      .pipe(
        Effect.map((row) => row?.personId ?? null),
        Effect.orElseSucceed(() => null),
      )
    const computerId = local.current().pipe(
      Effect.map((computer) => computer.computerId),
      Effect.mapError(
        (cause) =>
          new MacOuterNamesError({
            message: "This computer's identity could not be read.",
            cause,
          }),
      ),
    )
    let running: Scope.Closeable | undefined
    const stop = Effect.suspend(() => {
      const scope = running
      running = undefined
      return scope === undefined ? Effect.void : Scope.close(scope, Exit.void)
    })
    const start = (port: number) =>
      Effect.gen(function* () {
        yield* stop
        const scope = yield* Scope.fork(ownerScope)
        running = scope
        yield* serve({ port, personId, services }).pipe(
          Scope.provide(scope),
          Effect.catch((cause) =>
            Effect.logWarning(cause.message).pipe(Effect.andThen(stop)),
          ),
        )
      })
    const current = installed.pipe(Effect.provide(platformLayer))
    const plan = (port: number | undefined) =>
      computerId.pipe(
        Effect.map((computer) => ({
          install: macOuterNamesInstallScript({
            port: port ?? nameServerPortOf(computer),
            computerId: computer,
          }),
          undo: macOuterNamesUndoScript(computer),
        })),
      )
    const status = Effect.gen(function* () {
      if (!mac)
        return {
          state: "unavailable" as const,
          reason: "Only a Mac takes .outer names for all its programs.",
          install: "",
          undo: "",
        }
      const found = yield* current
      const computer = yield* computerId
      const ours = Option.isSome(found) && found.value.computer === computer
      const port = Option.isSome(found) ? found.value.port : undefined
      return {
        state: ours ? ("on" as const) : ("off" as const),
        ...(Option.isSome(found) && !ours
          ? {
              reason: ANOTHER_OUTER,
            }
          : {}),
        ...(yield* plan(port)),
      }
    })
    const statusOrUnavailable = status.pipe(
      Effect.catch((cause) =>
        Effect.succeed({
          state: "unavailable" as const,
          reason: cause.message,
          install: "",
          undo: "",
        }),
      ),
    )
    const found = mac ? yield* current : Option.none()
    const computer = yield* computerId.pipe(Effect.option)
    if (
      Option.isSome(found) &&
      Option.isSome(computer) &&
      found.value.computer === computer.value
    )
      yield* start(found.value.port)
    return MacOuterNames.of({
      status: statusOrUnavailable,
      set: ({ enabled }) =>
        Effect.gen(function* () {
          if (!mac)
            return yield* Effect.fail(
              new MacOuterNamesError({
                message: "Only a Mac takes .outer names for all its programs.",
              }),
            )
          const computer = yield* computerId
          const found = yield* current
          if (Option.isSome(found) && found.value.computer !== computer)
            return yield* Effect.fail(
              new MacOuterNamesError({ message: ANOTHER_OUTER }),
            )
          if (enabled) {
            const port = yield* udpPort(nameServerPortOf(computer)).pipe(
              Effect.catch(() => udpPort(0)),
            )
            const { install } = yield* plan(port)
            yield* asAdministrator(install).pipe(Effect.provide(platformLayer))
            yield* start(port)
          } else {
            yield* asAdministrator(macOuterNamesUndoScript(computer)).pipe(
              Effect.provide(platformLayer),
            )
            yield* stop
          }
          return yield* statusOrUnavailable
        }),
    })
  }),
)
