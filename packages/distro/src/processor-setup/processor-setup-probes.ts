import { readAccountDatabase } from "#outer/processor-setup/account-database"
import type {
  ProcessorSetupFileLocation,
  ProcessorSetupPresenceProbe,
  ProcessorSetupSignInProbe,
} from "@outer/gate/contracts/processor-setup"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
  isInstalledCommand,
} from "@outer/process-environment/process"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  BunChildProcessSpawner,
  BunFileSystem,
  BunPath,
} from "@effect/platform-bun"
import {
  Config,
  Context,
  Data,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { OwnerOsAccountResolver } from "#outer/execution-host/owner-os-account"
import { personalHost } from "#outer/gateway/boot-env"

export type ProcessorSetupHost = "local" | "hosted"

export class AccountSourceUnreadableError extends Data.TaggedError(
  "AccountSourceUnreadableError",
)<{
  readonly source: string
  readonly message: string
}> {}

export type ProcessorSetupSignInObservation =
  | "signed_in"
  | "signed_out"
  | "unchecked"

type ProcessorSetupProbesApi = {
  readonly host: () => Effect.Effect<ProcessorSetupHost>
  readonly signIn: (
    probe: ProcessorSetupSignInProbe,
  ) => Effect.Effect<ProcessorSetupSignInObservation>
  readonly present: (
    probes: ReadonlyArray<ProcessorSetupPresenceProbe>,
  ) => Effect.Effect<boolean | null>
  readonly readAccountDatabase: (
    location: ProcessorSetupFileLocation,
  ) => Effect.Effect<Option.Option<string>>
  readonly readAccountFile: (
    location: ProcessorSetupFileLocation,
    options?: { readonly maxBytes: number | null },
  ) => Effect.Effect<Option.Option<string>, AccountSourceUnreadableError>
  readonly readAccountKeychain: (
    service: string,
  ) => Effect.Effect<Option.Option<string>, AccountSourceUnreadableError>
  readonly hasAccountKeychain: (service: string) => Effect.Effect<boolean>
}

export class ProcessorSetupProbes extends Context.Service<
  ProcessorSetupProbes,
  ProcessorSetupProbesApi
>()("@outer/distro/ProcessorSetupProbes") {}

const ACCOUNT_FILE_MAX_BYTES = 256 * 1024
const ACCOUNT_IDENTITY_FILE_MAX_BYTES = 16 * 1024 * 1024
const KEYCHAIN_LOOKUP_TIMEOUT = Duration.seconds(10)
const ALLOWED_DIRECTORY_ENV_VARS = new Set([
  "PI_CODING_AGENT_DIR",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
])

function makeProcessorSetupProbes(input: {
  readonly host: ProcessorSetupHost
  readonly homeDirectory: Effect.Effect<Option.Option<string>>
  readonly environmentVariable: (
    name: string,
  ) => Effect.Effect<Option.Option<string>>
  readonly keychainItem: (
    service: string,
  ) => Effect.Effect<Option.Option<string>, AccountSourceUnreadableError>
  readonly keychainItemPresent: (
    service: string,
    account?: string,
  ) => Effect.Effect<boolean>
  readonly systemApplicationsDirectory?: string
  readonly fileSystem: FileSystem
  readonly path: Path
}): ProcessorSetupProbesApi {
  const exists = (file: string) =>
    input.fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false))

  const locate = (location: ProcessorSetupFileLocation) =>
    Effect.gen(function* () {
      const override =
        location.directoryEnvironmentVariable === undefined ||
        !ALLOWED_DIRECTORY_ENV_VARS.has(location.directoryEnvironmentVariable)
          ? Option.none<string>()
          : (yield* input.environmentVariable(
              location.directoryEnvironmentVariable,
            )).pipe(
              Option.map((value) => value.trim()),
              Option.filter((value) => input.path.isAbsolute(value)),
            )
      const directory = Option.isSome(override)
        ? Option.some(override.value)
        : (yield* input.homeDirectory).pipe(
            Option.map((home) => input.path.join(home, location.homeDirectory)),
          )
      if (Option.isNone(directory)) return Option.none<string>()
      const root = directory.value
      const candidate = input.path.join(root, location.relativePath)
      const realRoot = yield* input.fileSystem
        .realPath(root)
        .pipe(Effect.orElseSucceed(() => null))
      if (realRoot === null) return Option.none<string>()
      const realFile = yield* input.fileSystem
        .realPath(candidate)
        .pipe(Effect.orElseSucceed(() => null))
      if (realFile === null) return Option.none<string>()
      const prefix = realRoot.endsWith(input.path.sep)
        ? realRoot
        : `${realRoot}${input.path.sep}`
      if (!realFile.startsWith(prefix)) return Option.none<string>()
      return Option.some(realFile)
    })

  const signIn: ProcessorSetupProbesApi["signIn"] = (probe) =>
    Effect.gen(function* () {
      if (input.host !== "local") return "unchecked" as const
      if (probe.kind === "keychain")
        return (yield* input.keychainItemPresent(probe.service, probe.account))
          ? ("signed_in" as const)
          : ("signed_out" as const)
      const file = yield* locate(probe.location)
      if (Option.isNone(file)) return "unchecked" as const
      return (yield* exists(file.value))
        ? ("signed_in" as const)
        : ("signed_out" as const)
    })

  const presentAt = (probe: ProcessorSetupPresenceProbe) =>
    Effect.gen(function* () {
      if (probe.kind === "executable")
        return yield* isInstalledCommand({
          name: probe.name,
          searchPath: Option.getOrElse(
            yield* input.environmentVariable("PATH"),
            () => "",
          ),
          homeDirectory: Option.getOrElse(yield* input.homeDirectory, () => ""),
        }).pipe(
          Effect.provide(processLayer),
          Effect.provideService(FileSystem, input.fileSystem),
          Effect.provideService(Path, input.path),
        )
      if (probe.kind === "file") {
        const file = yield* locate(probe.location)
        return Option.isSome(file) && (yield* exists(file.value))
      }
      const home = yield* input.homeDirectory
      const directories = [
        input.systemApplicationsDirectory ?? "/Applications",
        ...Option.toArray(
          Option.map(home, (root) => input.path.join(root, "Applications")),
        ),
      ]
      for (const directory of directories)
        if (yield* exists(input.path.join(directory, probe.bundleName)))
          return true
      return false
    })

  const present: ProcessorSetupProbesApi["present"] = (probes) =>
    Effect.gen(function* () {
      if (input.host !== "local" || probes.length === 0) return null
      for (const probe of probes) if (yield* presentAt(probe)) return true
      return false
    })

  const readAccountFile: ProcessorSetupProbesApi["readAccountFile"] = (
    location,
    options,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        if (input.host !== "local") return Option.none()
        const file = yield* locate(location)
        if (Option.isNone(file)) return Option.none()
        const info = yield* input.fileSystem.stat(file.value)
        const requestedMax =
          options === undefined || options.maxBytes === null
            ? ACCOUNT_IDENTITY_FILE_MAX_BYTES
            : options.maxBytes
        const maxBytes = Math.min(
          Math.max(0, requestedMax),
          ACCOUNT_IDENTITY_FILE_MAX_BYTES,
        )
        const effectiveMax =
          options === undefined ? ACCOUNT_FILE_MAX_BYTES : maxBytes
        if (info.type !== "File" || Number(info.size) > effectiveMax)
          return Option.none()
        const opened = yield* input.fileSystem.open(file.value, { flag: "r" })
        const chunks: Array<Uint8Array> = []
        let total = 0
        while (total <= effectiveMax) {
          const read = yield* opened.readAlloc(
            Math.min(65_536, effectiveMax - total + 1),
          )
          if (Option.isNone(read) || read.value.byteLength === 0) break
          total += read.value.byteLength
          if (total > effectiveMax) return Option.none()
          chunks.push(read.value)
        }
        const combined = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) {
          combined.set(chunk, offset)
          offset += chunk.byteLength
        }
        return Option.some(new TextDecoder().decode(combined))
      }),
    ).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed(Option.none<string>())
          : Effect.fail(
              new AccountSourceUnreadableError({
                source: location.relativePath,
                message: `The sign-in file ${location.relativePath} could not be read.`,
              }),
            ),
      ),
    )

  return {
    host: () => Effect.succeed(input.host),
    signIn,
    present,
    readAccountFile,
    readAccountKeychain: (service) =>
      input.host === "local"
        ? input
            .keychainItem(service)
            .pipe(
              Effect.map(
                Option.filter(
                  (text) =>
                    text.length > 0 && text.length <= ACCOUNT_FILE_MAX_BYTES,
                ),
              ),
            )
        : Effect.succeed(Option.none()),
    hasAccountKeychain: (service) =>
      input.host === "local"
        ? input.keychainItemPresent(service)
        : Effect.succeed(false),
    readAccountDatabase: (location) =>
      Effect.gen(function* () {
        if (input.host !== "local") return Option.none()
        const file = yield* locate(location)
        if (
          Option.isNone(file) ||
          !(yield* input.fileSystem.exists(file.value))
        )
          return Option.none()
        return yield* readAccountDatabase(file.value)
      }).pipe(Effect.orElseSucceed(() => Option.some("[]"))),
  }
}

const processLayer = BunChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
)

function macKeychainItem(service: string) {
  return macKeychainLookup(service, [
    "find-generic-password",
    "-s",
    service,
    "-w",
  ])
}

function macKeychainItemPresent(service: string, account?: string) {
  return macKeychainLookup(service, [
    "find-generic-password",
    "-s",
    service,
    ...(account === undefined ? [] : ["-a", account]),
  ]).pipe(
    Effect.map(Option.isSome),
    Effect.orElseSucceed(() => false),
  )
}

const KEYCHAIN_ITEM_NOT_FOUND_EXIT_CODE = 44

type KeychainStdoutBuffer = {
  readonly chunks: Array<Uint8Array>
  total: number
  overflow: boolean
}

function macKeychainLookup(service: string, args: ReadonlyArray<string>) {
  const unreadable = new AccountSourceUnreadableError({
    source: service,
    message: `The Keychain item ${service} could not be read.`,
  })
  if (process.platform !== "darwin")
    return Effect.succeed(Option.none<string>())
  return Effect.scoped(
    Effect.gen(function* () {
      const environmentProjection =
        yield* makeRuntimeExecutableEnvironmentProjection({
          projectionClass: "confinement_provider_host",
          launchDeclaration: { PATH: "/usr/bin:/bin" },
        })
      const lookup = yield* spawnProjectedCommand(
        makeProjectedCommand("/usr/bin/security", args, {
          environmentProjection,
          stdin: "ignore",
        }),
      )
      const stdout = yield* Stream.runFold(
        lookup.stdout,
        (): KeychainStdoutBuffer => ({ chunks: [], total: 0, overflow: false }),
        (state, chunk) => {
          if (state.overflow) return state
          const nextTotal = state.total + chunk.byteLength
          if (nextTotal > ACCOUNT_FILE_MAX_BYTES)
            return { chunks: [], total: nextTotal, overflow: true }
          state.chunks.push(chunk)
          state.total = nextTotal
          return state
        },
      ).pipe(Effect.forkScoped)
      yield* Stream.runDrain(lookup.stderr)
      const exitCode = Number(yield* lookup.exitCode)
      const collected = yield* Fiber.join(stdout)
      if (collected.overflow) return yield* unreadable
      const combined = new Uint8Array(collected.total)
      let offset = 0
      for (const chunk of collected.chunks) {
        combined.set(chunk, offset)
        offset += chunk.byteLength
      }
      const text = new TextDecoder().decode(combined).trim()
      if (exitCode === 0) return Option.some(text)
      if (exitCode === KEYCHAIN_ITEM_NOT_FOUND_EXIT_CODE)
        return Option.none<string>()
      return yield* unreadable
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: KEYCHAIN_LOOKUP_TIMEOUT,
      orElse: () => Effect.fail(unreadable),
    }),
    Effect.provide(processLayer),
    Effect.catchIf(
      (cause) => !(cause instanceof AccountSourceUnreadableError),
      () => Effect.fail(unreadable),
    ),
  )
}

export const processorSetupProbesLayer = Layer.effect(
  ProcessorSetupProbes,
  Effect.gen(function* () {
    const personal = yield* personalHost
    const accounts = yield* OwnerOsAccountResolver
    const fileSystem = yield* FileSystem
    const path = yield* Path
    return ProcessorSetupProbes.of(
      makeProcessorSetupProbes({
        host: personal ? "local" : "hosted",
        homeDirectory: accounts.current().pipe(
          Effect.map((account) => Option.some(account.homeDirectory)),
          Effect.orElseSucceed(() => Option.none()),
        ),
        environmentVariable: (name) =>
          Effect.gen(function* () {
            return yield* Config.option(Config.String(name))
          }).pipe(Effect.orElseSucceed(() => Option.none())),
        keychainItem: macKeychainItem,
        keychainItemPresent: macKeychainItemPresent,
        fileSystem,
        path,
      }),
    )
  }),
).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))
