import { Context, Effect, Layer, Option } from "effect"
import { FileSystem } from "effect/FileSystem"

type RuntimePackGuestHostFacts = {
  readonly platform: string
  readonly architecture: string
  readonly osVersion: string | null
}

type RuntimePackGuestHostProbeApi = {
  readonly observe: Effect.Effect<RuntimePackGuestHostFacts>
}

export class RuntimePackGuestHostProbe extends Context.Service<
  RuntimePackGuestHostProbe,
  RuntimePackGuestHostProbeApi
>()("@outer/distro/RuntimePackGuestHostProbe") {}

const darwinSystemVersionPath =
  "/System/Library/CoreServices/SystemVersion.plist"
const linuxKernelReleasePath = "/proc/sys/kernel/osrelease"
const darwinProductVersionPattern =
  /<key>ProductVersion<\/key>\s*<string>([0-9]{1,3}(?:\.[0-9]{1,3}){0,2})<\/string>/u
const leadingVersionPattern = /^([0-9]{1,3}(?:\.[0-9]{1,3}){0,2})/u

function runtimePackGuestHostOsVersion(platform: string, source: string) {
  const match =
    platform === "darwin"
      ? darwinProductVersionPattern.exec(source)
      : leadingVersionPattern.exec(source.trim())
  return match?.[1] ?? null
}

export const runtimePackGuestHostProbeLayer = Layer.effect(
  RuntimePackGuestHostProbe,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return RuntimePackGuestHostProbe.of({
      observe: Effect.gen(function* () {
        const platform = process.platform
        const architecture = process.arch
        const versionPath =
          platform === "darwin"
            ? darwinSystemVersionPath
            : platform === "linux"
              ? linuxKernelReleasePath
              : null
        const source = versionPath
          ? yield* fileSystem
              .readFileString(versionPath)
              .pipe(Effect.option, Effect.map(Option.getOrNull))
          : null
        return {
          platform,
          architecture,
          osVersion: source
            ? runtimePackGuestHostOsVersion(platform, source)
            : null,
        }
      }),
    })
  }),
)
