import type { FleetEd25519VerifierRuntime } from "@outer/gate/contracts/fleet-fact"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  BunChildProcessSpawner,
  BunFileSystem,
  BunPath,
} from "@effect/platform-bun"
import { Context, Effect, Fiber, Layer, Option, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"

const LINUX_MACHINE_ID_FILES = ["/etc/machine-id", "/var/lib/dbus/machine-id"]
const MAC_PLATFORM_UUID = /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{36})"/u

const processLayer = BunChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
)

const linuxMachineId = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  for (const file of LINUX_MACHINE_ID_FILES) {
    const text = yield* fileSystem
      .readFileString(file)
      .pipe(Effect.orElseSucceed(() => ""))
    const id = text.trim()
    if (/^[0-9a-f]{32}$/u.test(id)) return Option.some(id)
  }
  return Option.none<string>()
}).pipe(Effect.provide(BunFileSystem.layer))

const macMachineId = Effect.scoped(
  Effect.gen(function* () {
    const environmentProjection =
      yield* makeRuntimeExecutableEnvironmentProjection({
        projectionClass: "confinement_provider_host",
        launchDeclaration: { PATH: "/usr/sbin:/usr/bin:/bin" },
      })
    const lookup = yield* spawnProjectedCommand(
      makeProjectedCommand(
        "/usr/sbin/ioreg",
        ["-rd1", "-c", "IOPlatformExpertDevice"],
        { environmentProjection, stdin: "ignore" },
      ),
    )
    const stdout = yield* Stream.mkString(
      Stream.decodeText(lookup.stdout),
    ).pipe(Effect.forkScoped)
    yield* Stream.runDrain(lookup.stderr)
    const exitCode = Number(yield* lookup.exitCode)
    const text = yield* Fiber.join(stdout)
    const match = exitCode === 0 ? MAC_PLATFORM_UUID.exec(text) : null
    return match?.[1] === undefined
      ? Option.none<string>()
      : Option.some(match[1].toLowerCase())
  }),
).pipe(
  Effect.provide(processLayer),
  Effect.orElseSucceed(() => Option.none<string>()),
)

const platformMachineId =
  process.platform === "darwin"
    ? macMachineId
    : process.platform === "linux"
      ? linuxMachineId
      : Effect.succeed(Option.none<string>())

export const MachineId = Context.Reference<{
  readonly read: Effect.Effect<Option.Option<string>>
}>("@outer/distro/MachineId", {
  defaultValue: () => ({ read: platformMachineId }),
})

export const readMachineId = Effect.flatMap(
  MachineId,
  (machine) => machine.read,
)

export function machineIdHashFor(input: {
  readonly sha256: FleetEd25519VerifierRuntime["sha256"]
  readonly contextIdentityId: string
  readonly machineId: string
}) {
  return input.sha256(
    new TextEncoder().encode(
      canonicalJson({
        schemaVersion: "outer.machine-id.v1",
        contextIdentityId: input.contextIdentityId,
        machineId: input.machineId,
      }),
    ),
  )
}
