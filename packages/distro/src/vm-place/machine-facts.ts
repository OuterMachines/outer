import { statfs } from "node:fs/promises"
import { cpus, totalmem } from "node:os"
import type { ComputerSystem } from "@outer/gate/contracts/computer-identity"
import type {
  GatewayMachineArchitecture,
  GatewayMachineFacts,
  GatewayMachineHostFeature,
  GatewayMachinePlatform,
} from "@outer/gate/contracts/vm-place"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Context, Effect, Layer, Option, type Types } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { RuntimePackGuestHostProbe } from "#outer/runtime-packs/guest-host"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"

type GatewayMachineProbeApi = {
  readonly observe: Effect.Effect<GatewayMachineFacts>
}

export class GatewayMachineProbe extends Context.Service<
  GatewayMachineProbe,
  GatewayMachineProbeApi
>()("@outer/distro/GatewayMachineProbe") {}

type GatewayMachineHost = {
  readonly platform: string
  readonly architecture: string
  readonly cpuModel: string | null
  readonly memoryBytes: number
  readonly darwinOsVersion: Effect.Effect<string | null>
  readonly readText: (path: string) => Effect.Effect<Option.Option<string>>
  readonly freeDiskBytes: Effect.Effect<number | null>
  readonly kvmAccessible: Effect.Effect<boolean>
}

const linuxOsReleasePath = "/etc/os-release"
const linuxKvmDevicePath = "/dev/kvm"
const maximumLabelLength = 120

function gatewayMachinePlatform(platform: string): GatewayMachinePlatform {
  return platform === "darwin" || platform === "linux"
    ? platform
    : platform === "win32"
      ? "windows"
      : "other"
}

function gatewayMachineArchitecture(
  architecture: string,
): GatewayMachineArchitecture {
  return architecture === "arm64" || architecture === "x64"
    ? architecture
    : "other"
}

export function computerSystemOf(
  facts: Pick<GatewayMachineFacts, "platform" | "architecture" | "osVersion">,
): ComputerSystem {
  const system: Types.Mutable<ComputerSystem> = {}
  if (facts.platform !== "other")
    system.os = facts.platform === "darwin" ? "macos" : facts.platform
  if (facts.architecture !== "other") system.arch = facts.architecture
  if (facts.osVersion !== null) system.osVersion = facts.osVersion
  return system
}

const boundedLabel = (value: string | undefined) => {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed.slice(0, maximumLabelLength)
}

function parseLinuxOsRelease(source: string) {
  const fields = new Map<string, string>()
  for (const line of source.split("\n")) {
    const match = /^([A-Z_]+)=(.*)$/u.exec(line.trim())
    if (!match?.[1] || match[2] === undefined) continue
    fields.set(match[1], match[2].replace(/^"(.*)"$/u, "$1"))
  }
  return {
    name: boundedLabel(fields.get("NAME")),
    version: boundedLabel(fields.get("VERSION_ID")),
  }
}

const osNames = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  other: "An unrecognized operating system",
} satisfies Readonly<Record<GatewayMachinePlatform, string>>

function observeGatewayMachine(
  host: GatewayMachineHost,
): Effect.Effect<GatewayMachineFacts> {
  return Effect.gen(function* () {
    const platform = gatewayMachinePlatform(host.platform)
    const architecture = gatewayMachineArchitecture(host.architecture)
    const os =
      platform === "darwin"
        ? {
            name: osNames.darwin,
            version: yield* host.darwinOsVersion,
          }
        : platform === "linux"
          ? (yield* host.readText(linuxOsReleasePath)).pipe(
              Option.map(parseLinuxOsRelease),
              Option.map((release) => ({
                name: release.name ?? osNames.linux,
                version: release.version,
              })),
              Option.getOrElse(() => ({
                name: osNames.linux,
                version: null,
              })),
            )
          : { name: osNames[platform], version: null }
    const hostFeatures: Array<GatewayMachineHostFeature> =
      platform === "linux" && (yield* host.kvmAccessible) ? ["kvm"] : []
    const freeDiskBytes = yield* host.freeDiskBytes
    return {
      platform,
      osName: os.name,
      osVersion: os.version,
      architecture,
      chip: boundedLabel(host.cpuModel ?? undefined),
      memoryBytes: Math.max(0, Math.floor(host.memoryBytes)),
      freeDiskBytes:
        freeDiskBytes === null || !Number.isFinite(freeDiskBytes)
          ? null
          : Math.max(0, Math.floor(freeDiskBytes)),
      hostFeatures,
    }
  })
}

const nearestExistingDirectory = (
  fileSystem: FileSystem,
  path: Path,
  directory: string,
) =>
  Effect.gen(function* () {
    let current = directory
    for (;;) {
      const exists = yield* fileSystem
        .exists(current)
        .pipe(Effect.orElseSucceed(() => false))
      const parent = path.dirname(current)
      if (exists || parent === current) return current
      current = parent
    }
  })

export const gatewayMachineProbeLayer = Layer.effect(
  GatewayMachineProbe,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const guestHost = yield* RuntimePackGuestHostProbe
    const dataRoot = outerRuntimeRoots(path).dataRoot
    const readText = (file: string) =>
      fileSystem.readFileString(file).pipe(Effect.option)
    const freeDiskBytes = nearestExistingDirectory(
      fileSystem,
      path,
      dataRoot,
    ).pipe(
      Effect.flatMap((directory) => Effect.tryPromise(() => statfs(directory))),
      Effect.map((stats) => stats.bavail * stats.bsize),
      Effect.orElseSucceed(() => null),
    )
    const kvmAccessible = fileSystem
      .access(linuxKvmDevicePath, { readable: true, writable: true })
      .pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    return GatewayMachineProbe.of({
      observe: Effect.suspend(() =>
        observeGatewayMachine({
          platform: process.platform,
          architecture: process.arch,
          cpuModel: cpus()[0]?.model ?? null,
          memoryBytes: totalmem(),
          darwinOsVersion: guestHost.observe.pipe(
            Effect.map((facts) => facts.osVersion),
          ),
          readText,
          freeDiskBytes,
          kvmAccessible,
        }),
      ),
    })
  }),
).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))
