import type { PluginNetworkOption } from "@outer/gate/contracts/network-option"
import { NetworkOptionError } from "@outer/services/network-option"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  Config,
  Context,
  Effect,
  FileSystem,
  Option,
  Path,
  Ref,
  Schema,
  type Scope,
  Stream,
} from "effect"
import type { PlatformError } from "effect/PlatformError"
import type { ProductDistributionPlugin } from "#outer/distribution/product-distribution"
import { isCompiledRuntimeExecutable } from "#outer/runtime-executable/identity"
import {
  NativeHelperDeclarationSchema,
  resolvePreparedNativeHelper,
  resolveReleasedNativeHelper,
} from "#outer/runtime-executable/native-helper-resources"
import {
  pluginHostKey,
  pluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import {
  type HostedNetworkOption,
  hostedNetworkOption,
} from "#outer/network-options/hosted-option"
import * as BunServices from "@outer/utils/bun-services"

type NetworkOptionHelperProcess = {
  readonly exited: Effect.Effect<string>
}

export class NetworkOptionProcessHost extends Context.Service<
  NetworkOptionProcessHost,
  {
    readonly spawn: (
      executable: string,
      args: ReadonlyArray<string>,
    ) => Effect.Effect<
      NetworkOptionHelperProcess,
      NetworkOptionError,
      Scope.Scope
    >
  }
>()("@outer/distro/NetworkOptionProcessHost") {}

export type NetworkOptionSource = {
  readonly pluginId: string
  readonly plugin: ProductDistributionPlugin
  readonly declaration: PluginNetworkOption
  readonly option: HostedNetworkOption
  readonly helper: Effect.Effect<string, NetworkOptionError>
}

const helperUnavailable = (message: string) =>
  new NetworkOptionError({ code: "helper", message })

const HELPER_LOG_BYTES = 4 * 1024 * 1024

const configuredPath = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Effect.map(Option.filter((value) => value.trim() !== "")),
    Effect.orElseSucceed(() => Option.none<string>()),
  )

const networkOptionHelperLogPath = (pluginId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const gatewayLog = yield* configuredPath("OUTER_LOG_STREAM_REF")
    const runtimeRoot = yield* configuredPath("OUTER_RUNTIME_ROOT")
    const folderPath = Option.isSome(gatewayLog)
      ? Option.some(path.dirname(gatewayLog.value.trim()))
      : Option.map(runtimeRoot, (root) => path.join(root.trim(), "logs"))
    return Option.map(folderPath, (logs) =>
      path.join(logs, `network-option-${pluginId}.log`),
    )
  })

const keepHelperLog = (
  file: string,
  output: Stream.Stream<Uint8Array, PlatformError>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(file), {
      recursive: true,
      mode: 0o700,
    })
    const written = yield* Ref.make(
      yield* fs.stat(file).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => 0),
      ),
    )
    yield* output.pipe(
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          const held = yield* Ref.get(written)
          if (held > 0 && held + chunk.byteLength > HELPER_LOG_BYTES) {
            yield* fs.rename(file, `${file}.1`)
            yield* Ref.set(written, 0)
          }
          yield* fs.writeFile(file, chunk, { flag: "a", mode: 0o600 })
          yield* Ref.update(written, (bytes) => bytes + chunk.byteLength)
        }),
      ),
    )
  }).pipe(Effect.ignore)

export const spawnNetworkOptionHelper = (input: {
  readonly executable: string
  readonly args: ReadonlyArray<string>
  readonly pluginId: string
  readonly directory: string
}): Effect.Effect<
  NetworkOptionHelperProcess,
  NetworkOptionError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const environmentProjection =
      yield* makeRuntimeExecutableEnvironmentProjection({
        projectionClass: "sidecar",
      })
    const log = yield* networkOptionHelperLogPath(input.pluginId)
    const handle = yield* spawnProjectedCommand(
      makeProjectedCommand(input.executable, input.args, {
        environmentProjection,
        cwd: input.directory,
        stdin: "ignore",
        stdout: "ignore",
        stderr: Option.isSome(log) ? "pipe" : "ignore",
        forceKillAfter: "5 seconds",
      }),
    )
    if (Option.isSome(log))
      yield* keepHelperLog(log.value, handle.stderr).pipe(Effect.forkScoped)
    return {
      exited: handle.exitCode.pipe(
        Effect.map((code) => `exited with code ${Number(code)}`),
        Effect.catch(() => Effect.succeed("ended")),
      ),
    } satisfies NetworkOptionHelperProcess
  }).pipe(
    Effect.provide(BunServices.layer),
    Effect.mapError(() =>
      helperUnavailable("The network option's helper could not start."),
    ),
  )

function resolveHelper(input: {
  readonly plugin: ProductDistributionPlugin
  readonly declaration: PluginNetworkOption
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const helpers = (input.plugin.pluginJson.sidecars ?? []).filter(
      (candidate) =>
        (input.declaration.nativeHelpers ?? []).includes(candidate.id) &&
        candidate.nativeHelper?.platform === process.platform &&
        candidate.nativeHelper.architectures.some(
          (architecture) => architecture === process.arch,
        ),
    )
    if (helpers.length !== 1)
      return yield* helperUnavailable(
        `${input.declaration.label} has no helper for this computer (${process.platform} ${process.arch}).`,
      )
    const sidecar = yield* Schema.decodeUnknownEffect(
      NativeHelperDeclarationSchema,
    )(helpers[0]).pipe(
      Effect.mapError(() =>
        helperUnavailable(
          `${input.declaration.label}'s helper is declared in a form Outer cannot read.`,
        ),
      ),
    )
    const resource = yield* (
      isCompiledRuntimeExecutable()
        ? resolveReleasedNativeHelper({
            pluginId: input.plugin.pluginJson.id,
            sidecar,
          })
        : resolvePreparedNativeHelper({
            pluginRoot: input.plugin.sourceRoot,
            sidecar,
          })
    ).pipe(
      Effect.mapError(() =>
        helperUnavailable(
          `${input.declaration.label}'s helper is missing from this build or does not match its hash.`,
        ),
      ),
    )
    return path.join(
      resource.sourcePath,
      sidecar.nativeHelper.executableRelativePath,
    )
  })
}

export function networkOptionSources(input: {
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const distribution = Option.some({ plugins: input.plugins })
    return input.plugins.flatMap(
      (plugin): ReadonlyArray<NetworkOptionSource> => {
        const declaration = plugin.pluginJson.networkOption
        if (!plugin.isDefault || declaration === undefined) return []
        const target = {
          kind: "built" as const,
          modulePath: path.resolve(
            plugin.sourceRoot,
            plugin.pluginJson.entrypoint,
          ),
        }
        return [
          {
            pluginId: plugin.pluginJson.id,
            plugin,
            declaration,
            option: hostedNetworkOption({
              key: pluginHostKey({
                target,
                artifactFingerprint: plugin.integrity.artifactFingerprint,
              }),
              pluginId: plugin.pluginJson.id,
              placement: pluginHostPlacement({
                distribution,
                pluginId: plugin.pluginJson.id,
                artifactFingerprint: plugin.integrity.artifactFingerprint,
                target,
              }),
              modulePath: path.join(plugin.sourceRoot, declaration.module),
            }),
            helper: resolveHelper({ plugin, declaration }).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            ),
          },
        ]
      },
    )
  })
}
