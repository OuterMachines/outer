import {
  makeRuntimeExecutableEnvironmentProjection as makeSharedEnvironmentProjection,
  projectRuntimeExecutableEnvironment as projectSharedEnvironment,
  decodeEnvironmentProjection as decodeSharedEnvironmentProjection,
} from "@outer/process-environment"
import { encodeTextFrame } from "@outer/process-environment/frame"
import { gatewayPlacesFolders } from "#services/host-process/local-places"
import {
  closedSeatbeltGrants,
  closedSeatbeltPath,
  seatbeltProfile,
} from "@outer/process-environment/seatbelt"
import { endProcessGroup } from "@outer/process-environment/process-group"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  isNativeStdio,
  type NativeChildSpec,
  spawnNativeChild,
} from "@outer/process-environment/spawner"
import {
  Data,
  Deferred,
  Effect,
  Context as EffectContext,
  Fiber,
  Layer,
  Option,
  type Scope,
  Semaphore,
  Stream,
} from "effect"
import type { Input as DurationInput } from "effect/Duration"
import { Path } from "effect/Path"
import { FileSystem } from "effect/FileSystem"
import { linuxPreparationCommand } from "#services/runtime-executable/linux-preparation"
import {
  type RuntimeExecutableOutboundEndpoint,
  RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION,
  RUNTIME_EXECUTABLE_LAUNCH_PLAN_SCHEMA_VERSION,
} from "#services/runtime-executable/types"
import { ChildProcessSpawner } from "effect/process"
import type {
  CommandInput,
  CommandOutput,
  Signal,
} from "effect/process/ChildProcess"
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner"
import {
  decodeRuntimeExecutableAdmission,
  decodeRuntimeExecutableInternalLaunchPlan,
  type RuntimeExecutableAdmissionEnvelope,
  type RuntimeExecutableAuthorityScope,
  type RuntimeExecutableEnvironmentProjection,
  type RuntimeExecutableEnvironmentProjectionClass,
  type RuntimeExecutableIdentity,
  type RuntimeExecutableInternalExecution,
  type RuntimeExecutableInternalLaunchPlan,
  type RuntimeExecutableInternalMode,
  type RuntimeExecutablePermissionGrant,
  type RuntimeExecutablePublicMode,
  runtimeExecutableInternalModePermission,
} from "./types.js"

const CONTROL_DESCRIPTOR = 3 as const
const DEFAULT_FORCE_KILL_AFTER = "5 seconds" as const
const INTERNAL_RUNTIME_SPAWN_GATE = Semaphore.makeUnsafe(1)
export type RuntimeExecutablePlatformConfig = {
  readonly kind: "compiled" | "source"
  readonly executablePath: string
  readonly internalExecutablePaths?: Readonly<
    Partial<Record<RuntimeExecutableInternalMode, string>>
  >
  readonly sourceArgumentPrefix?: ReadonlyArray<string>
  readonly executableCopyPath?: string
  readonly identity: RuntimeExecutableIdentity
  readonly environment?: Readonly<Record<string, string | undefined>>
  readonly preparationConfinement?: {
    readonly kind: "linux_bubblewrap"
    readonly executablePath: string
    readonly runtimeReadPaths: ReadonlyArray<string>
  }
  readonly readOnlyNoNetworkConfinement?: {
    readonly kind: "darwin_sandbox"
    readonly executablePath: string
    readonly runtimeReadPaths: ReadonlyArray<string>
    readonly runtimeWritePaths?: ReadonlyArray<string>
  }
}

export type RuntimeExecutableCommandSpec = {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly env: Readonly<Record<string, string>>
}

export type RuntimeExecutableAdministratorCommand =
  | {
      readonly kind: "direct"
      readonly command: string
      readonly args: ReadonlyArray<string>
    }
  | {
      readonly kind: "copied"
      readonly source: string
      readonly sha256: `sha256:${string}`
      readonly args: ReadonlyArray<string>
    }

export type RuntimeExecutableSpawnOptions = {
  readonly cwd?: string
  readonly environmentProjection: RuntimeExecutableEnvironmentProjection
  readonly env?: never
  readonly extendEnv?: never
  readonly inheritEnv?: never
  readonly inheritEnvironment?: never
  readonly confinement?:
    | {
        readonly kind: "wrapped"
        readonly command: string
        readonly args: ReadonlyArray<string>
      }
    | {
        readonly kind: "folder_preparation"
        readonly sourcePath: string
        readonly outputPath: string
        readonly runtimePaths: ReadonlyArray<string>
        readonly network: "deny" | "allow"
      }
    | {
        readonly kind: "read_only_no_network"
        readonly allowedReadPaths: ReadonlyArray<string>
      }
    | {
        readonly kind: "darwin_profile"
        readonly allowedReadPaths: ReadonlyArray<string>
        readonly allowedWritePaths: ReadonlyArray<string>
        readonly allowedExecutablePaths?: ReadonlyArray<string>
        readonly network: "deny" | "allow"
        /** Exact loopback endpoints a network-denied cell may still reach (the cell egress broker). */
        readonly allowedOutboundEndpoints?: ReadonlyArray<RuntimeExecutableOutboundEndpoint>
        readonly loopbackNetwork?: "deny" | "allow"
        readonly modelEndpointPort?: number | undefined
        readonly localHttpPorts?: ReadonlyArray<number>
        readonly childProcesses: "deny" | "allow"
        readonly allowedUnixSocketPaths: ReadonlyArray<string>
      }
  readonly stdin?: CommandInput
  readonly stdout?: CommandOutput
  readonly stderr?: CommandOutput
  readonly forceKillAfter?: DurationInput
}

export type RuntimeExecutableInternalSpawnOptions =
  RuntimeExecutableSpawnOptions & {
    readonly admission: RuntimeExecutableAdmissionEnvelope
  }

export type RuntimeExecutableEnvironmentIdentity = {
  readonly projectionId: string
  readonly projectionClass: RuntimeExecutableEnvironmentProjectionClass
  readonly digest: string
  readonly provenance: ReadonlyArray<string>
}

export class RuntimeExecutableError extends Data.TaggedError(
  "RuntimeExecutableError",
)<{
  readonly code:
    | "invalid_platform_config"
    | "invalid_admission"
    | "invalid_environment"
    | "invalid_runtime_pack"
    | "confinement_unavailable"
    | "spawn_failed"
    | "wait_failed"
    | "deadline_exceeded"
    | "signal_failed"
  readonly message: string
  readonly environmentProjection?: RuntimeExecutableEnvironmentIdentity
}> {}

export type RuntimeExecutableApi = {
  readonly identity: RuntimeExecutableIdentity
  readonly confinementReadPaths?: ReadonlyArray<string>
  readonly readOnlyNoNetworkConfinementAvailable: boolean
  readonly kernelConfinementAvailable: boolean
  readonly folderPreparationConfinementAvailable?: boolean
  readonly environmentProjection: (
    projectionClass: RuntimeExecutableEnvironmentProjectionClass,
    environment?: Readonly<Record<string, string | undefined>>,
  ) => Effect.Effect<
    RuntimeExecutableEnvironmentProjection,
    RuntimeExecutableError
  >
  readonly publicCommand: (
    mode: RuntimeExecutablePublicMode,
    args: ReadonlyArray<string>,
    options: RuntimeExecutableSpawnOptions,
  ) => Effect.Effect<RuntimeExecutableCommandSpec, RuntimeExecutableError>
  readonly administratorCommand: (
    mode: RuntimeExecutablePublicMode,
    args: ReadonlyArray<string>,
  ) => RuntimeExecutableAdministratorCommand
  readonly internalCommand: (
    mode: RuntimeExecutableInternalMode,
    options: RuntimeExecutableSpawnOptions,
  ) => Effect.Effect<RuntimeExecutableCommandSpec, RuntimeExecutableError>
  readonly internalLaunchPlan: (
    mode: RuntimeExecutableInternalMode,
    artifactContentAddress: `sha256:${string}`,
    options: RuntimeExecutableSpawnOptions,
  ) => Effect.Effect<
    RuntimeExecutableInternalLaunchPlan,
    RuntimeExecutableError
  >
  readonly internalSpawnSpec: (
    mode: RuntimeExecutableInternalMode,
    options: RuntimeExecutableInternalSpawnOptions,
  ) => Effect.Effect<
    RuntimeExecutableCommandSpec & { readonly admission: Uint8Array },
    RuntimeExecutableError
  >
}

export class RuntimeExecutable extends EffectContext.Service<
  RuntimeExecutable,
  RuntimeExecutableApi
>()("@outer/RuntimeExecutable") {}

function environmentProjectionIdentity(
  projection: RuntimeExecutableEnvironmentProjection,
): RuntimeExecutableEnvironmentIdentity {
  return Object.freeze({
    projectionId: projection.projectionId,
    projectionClass: projection.projectionClass,
    digest: projection.digest,
    provenance: Object.freeze(
      projection.entries.map((entry) => entry.provenance),
    ),
  })
}

function retainEnvironmentIdentity(
  identity: RuntimeExecutableEnvironmentIdentity | undefined,
) {
  return (error: RuntimeExecutableError) =>
    identity
      ? new RuntimeExecutableError({
          code: error.code,
          message: error.message,
          environmentProjection: identity,
        })
      : error
}

function withEnvironmentProjection<
  A,
  R,
  Options extends RuntimeExecutableSpawnOptions,
>(
  options: Options,
  effect: (snapshot: Options) => Effect.Effect<A, RuntimeExecutableError, R>,
) {
  return decodeEnvironmentProjection(options.environmentProjection).pipe(
    Effect.flatMap((validated) =>
      effect(
        Object.freeze({ ...options, environmentProjection: validated }),
      ).pipe(
        Effect.mapError(
          retainEnvironmentIdentity(environmentProjectionIdentity(validated)),
        ),
      ),
    ),
  )
}

export function admittedRuntimeExecutableArguments(
  mode: RuntimeExecutableInternalMode,
  options: Pick<RuntimeExecutableInternalSpawnOptions, "admission" | "stdin">,
  args: ReadonlyArray<string>,
) {
  const descriptor = options.admission.transport.controlDescriptor
  const suffix = ["internal", mode, "--control-fd", String(CONTROL_DESCRIPTOR)]
  if (
    options.admission.mode !== mode ||
    args.length < suffix.length ||
    !suffix.every(
      (value, index) => args[args.length - suffix.length + index] === value,
    ) ||
    descriptor !== CONTROL_DESCRIPTOR
  ) {
    return Effect.fail(
      runtimeError(
        "invalid_platform_config",
        "Internal runtime admission does not match its named mode and control descriptor.",
      ),
    )
  }
  return Effect.succeed([...args.slice(0, -1), String(descriptor)])
}

function runtimeError(code: RuntimeExecutableError["code"], message: string) {
  return new RuntimeExecutableError({ code, message })
}

const DARWIN_CONFINEMENT_DENIED_READ_ROOTS = [
  "/Users",
  "/Volumes",
  "/Network",
  "/private/tmp",
  "/private/var/folders",
] as const

const FORBIDDEN_CONFINEMENT_ALLOW_ROOTS = new Set([
  "/",
  ...DARWIN_CONFINEMENT_DENIED_READ_ROOTS,
  "/private",
  "/private/var",
])

/**
 * Whether this runtime platform has a host-owned OS primitive for the
 * read-only/no-network execution class. Callers still fail closed when the
 * configured primitive is absent at spawn time.
 */
export function runtimeExecutablePlatformSupportsReadOnlyNoNetworkConfinement(
  platform: string,
) {
  return platform === "darwin"
}

function encodeAdmission(envelope: RuntimeExecutableAdmissionEnvelope) {
  return encodeTextFrame(
    JSON.stringify({
      ...envelope,
      transport: { ...envelope.transport, controlDescriptorHeld: true },
    }),
  )
}

function transientDarwinSandboxSpawnFailure(error: RuntimeExecutableError) {
  return (
    process.platform === "darwin" &&
    error.code === "spawn_failed" &&
    (error.message.includes("Failed to connect") ||
      error.message.includes("before accepting its native admission") ||
      error.message.includes("did not accept its admission") ||
      error.message.includes("Native internal runtime admission failed") ||
      error.message.includes("did not expose a writable control descriptor"))
  )
}

function retireProcessGroupOnExit(handle: ChildProcessHandle) {
  return handle.exitCode.pipe(
    Effect.ignore,
    Effect.andThen(endProcessGroup(Number(handle.pid))),
    Effect.forkScoped,
  )
}

function spawnNativeInternal(
  spec: Omit<NativeChildSpec, "controlFrame">,
  admission: RuntimeExecutableAdmissionEnvelope,
) {
  const attempt = (
    retriesRemaining: number,
  ): Effect.Effect<ChildProcessHandle, RuntimeExecutableError, Scope.Scope> =>
    spawnNativeChild({
      ...spec,
      controlFrame: {
        descriptor: admission.transport.controlDescriptor,
        frame: encodeAdmission(admission),
        deadline: "5 seconds",
      },
    }).pipe(
      Effect.mapError((cause) =>
        runtimeError(
          "spawn_failed",
          cause.stage === "control"
            ? `Native internal runtime admission failed: ${cause.message}`
            : `Native internal runtime spawn failed: ${cause.message}`,
        ),
      ),
      Effect.catch((error) =>
        retriesRemaining > 0 && transientDarwinSandboxSpawnFailure(error)
          ? Effect.promise(() => Bun.sleep(25)).pipe(
              Effect.andThen(attempt(retriesRemaining - 1)),
            )
          : Effect.fail(error),
      ),
    )
  return attempt(2)
}

function writeAdmissionDescriptor(input: {
  readonly handle: ChildProcessHandle
  readonly descriptor: number
  readonly admission: RuntimeExecutableAdmissionEnvelope
}) {
  const write = Effect.gen(function* () {
    const written = yield* Deferred.make<void>()
    const holder = yield* Stream.make(encodeAdmission(input.admission)).pipe(
      Stream.concat(
        Stream.fromEffectDrain(Deferred.succeed(written, undefined)),
      ),
      Stream.concat(Stream.never),
      Stream.run(input.handle.getInputFd(input.descriptor)),
      Effect.forkScoped,
    )
    return yield* Effect.raceFirst(Deferred.await(written), Fiber.join(holder))
  })
  const earlyExit = input.handle.exitCode.pipe(
    Effect.flatMap((exitCode) =>
      input.handle.stderr.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.flatMap((stderr) =>
          Effect.fail(
            new Error(
              `Runtime executable exited with code ${Number(exitCode)} before accepting its admission${stderr.trim() ? `: ${stderr.trim().slice(0, 2_000)}` : "."}`,
            ),
          ),
        ),
      ),
    ),
  )
  return Effect.raceFirst(write, earlyExit).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () =>
        Effect.fail(
          new Error(
            "Runtime executable did not accept its admission within 15 seconds.",
          ),
        ),
    }),
    Effect.mapError((cause) =>
      runtimeError(
        "spawn_failed",
        `Internal runtime admission descriptor write failed: ${String(cause)}`,
      ),
    ),
  )
}

function validateRuntimeExecutableAdmission(input: {
  readonly admission: unknown
  readonly mode: RuntimeExecutableInternalMode
}): Effect.Effect<RuntimeExecutableAdmissionEnvelope, RuntimeExecutableError> {
  return decodeRuntimeExecutableAdmission(input.admission).pipe(
    Effect.mapError((cause) =>
      runtimeError(
        "invalid_admission",
        `Internal runtime admission is malformed before spawn: ${String(cause)}`,
      ),
    ),
    Effect.flatMap((admission) => {
      if (admission.mode !== input.mode) {
        return Effect.fail(
          runtimeError(
            "invalid_admission",
            `Internal runtime admission mode ${admission.mode} does not match launch mode ${input.mode}.`,
          ),
        )
      }
      const requiredPermission = runtimeExecutableInternalModePermission(
        input.mode,
      )
      if (!admission.grant.permissions.includes(requiredPermission)) {
        return Effect.fail(
          runtimeError(
            "invalid_admission",
            `Internal runtime ${input.mode} admission requires permission ${requiredPermission}.`,
          ),
        )
      }
      return Effect.succeed(admission)
    }),
  )
}

function killAndReapChildProcess(
  handle: ChildProcessHandle,
  signal: Signal,
  forceKillAfter: DurationInput,
) {
  return handle.kill({ killSignal: signal }).pipe(
    Effect.timeoutOrElse({
      duration: forceKillAfter,
      orElse: () =>
        handle
          .kill({ killSignal: "SIGKILL" })
          .pipe(Effect.timeout(forceKillAfter)),
    }),
  )
}

export function spawnRuntimeExecutableInternalLaunchPlan(input: {
  readonly plan: unknown
  readonly authority: RuntimeExecutableAuthorityScope
  readonly grant: RuntimeExecutablePermissionGrant
  readonly cancellation: {
    readonly cancellationId: string
    readonly deadlineEpochMs: number | null
  }
  readonly execution: RuntimeExecutableInternalExecution
  readonly stdin?: CommandInput
  readonly stdout?: CommandOutput
  readonly stderr?: CommandOutput
  readonly forceKillAfter?: DurationInput
}): Effect.Effect<
  ChildProcessHandle,
  RuntimeExecutableError,
  ChildProcessSpawner.ChildProcessSpawner | Path | Scope.Scope
> {
  return Semaphore.withPermit(
    INTERNAL_RUNTIME_SPAWN_GATE,
    Effect.gen(function* () {
      const path = yield* Path
      const plan = yield* decodeRuntimeExecutableInternalLaunchPlan(
        input.plan,
      ).pipe(
        Effect.mapError((cause) =>
          runtimeError(
            "invalid_platform_config",
            `Internal runtime launch plan is malformed: ${String(cause)}`,
          ),
        ),
      )
      const environmentProjection = yield* decodeEnvironmentProjection(
        plan.environmentProjection,
      )
      return yield* Effect.gen(function* () {
        if (!path.isAbsolute(plan.command)) {
          return yield* Effect.fail(
            runtimeError(
              "invalid_platform_config",
              "Internal runtime launch plan command must be absolute.",
            ),
          )
        }
        const expectedSuffix = [
          "internal",
          plan.mode,
          "--control-fd",
          String(plan.controlDescriptor),
        ]
        if (
          plan.args.length < expectedSuffix.length ||
          !expectedSuffix.every(
            (value, index) =>
              plan.args[plan.args.length - expectedSuffix.length + index] ===
              value,
          )
        ) {
          return yield* Effect.fail(
            runtimeError(
              "invalid_platform_config",
              "Internal runtime launch plan does not end in its closed named-mode grammar.",
            ),
          )
        }
        const admission: RuntimeExecutableAdmissionEnvelope = {
          schemaVersion: RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION,
          protocolVersion: "1.0.0",
          mode: plan.mode,
          parentExecutable: plan.parentExecutable,
          artifactContentAddress: plan.artifactContentAddress,
          authority: input.authority,
          grant: input.grant,
          transport: {
            kind: "inherited-authenticated-pipe",
            controlDescriptor: plan.controlDescriptor,
            inputDescriptor: 0,
            outputDescriptor: 1,
            errorDescriptor: 2,
          },
          cancellation: input.cancellation,
          hostAuthentication: {
            nonce: crypto.randomUUID(),
            oneTimeToken: crypto.randomUUID(),
          },
          execution: input.execution,
        }
        const validatedAdmission = yield* validateRuntimeExecutableAdmission({
          admission,
          mode: plan.mode,
        })
        const controlDescriptorName: `fd${number}` = `fd${plan.controlDescriptor}`
        const nativeNodeSpawn =
          typeof Bun !== "undefined" &&
          isNativeStdio(input.stdin) &&
          isNativeStdio(input.stdout) &&
          isNativeStdio(input.stderr)
        const handle = nativeNodeSpawn
          ? yield* spawnNativeInternal(
              {
                command: plan.command,
                args: plan.args,
                ...(plan.cwd ? { cwd: plan.cwd } : {}),
                environmentProjection,
                stdin: input.stdin ?? "pipe",
                stdout: input.stdout ?? "pipe",
                stderr: input.stderr ?? "pipe",
              },
              validatedAdmission,
            )
          : yield* spawnProjectedCommand(
              makeProjectedCommand(plan.command, plan.args, {
                ...(plan.cwd ? { cwd: plan.cwd } : {}),
                environmentProjection,
                detached: true,
                stdin: input.stdin ?? "pipe",
                stdout: input.stdout ?? "pipe",
                stderr: input.stderr ?? "pipe",
                forceKillAfter:
                  input.forceKillAfter ?? DEFAULT_FORCE_KILL_AFTER,
                additionalFds: {
                  [controlDescriptorName]: {
                    type: "input" as const,
                  },
                },
              }),
            ).pipe(
              Effect.mapError((cause) =>
                runtimeError(
                  "spawn_failed",
                  `Internal runtime launch-plan spawn failed: ${String(cause)}`,
                ),
              ),
            )
        if (!nativeNodeSpawn) {
          yield* writeAdmissionDescriptor({
            handle,
            descriptor: plan.controlDescriptor,
            admission: validatedAdmission,
          })
        }
        yield* Effect.addFinalizer(() =>
          killAndReapChildProcess(
            handle,
            "SIGTERM",
            input.forceKillAfter ?? DEFAULT_FORCE_KILL_AFTER,
          ).pipe(
            Effect.ignore,
            Effect.andThen(endProcessGroup(Number(handle.pid))),
          ),
        )
        yield* retireProcessGroupOnExit(handle)
        return handle
      }).pipe(
        Effect.mapError(
          retainEnvironmentIdentity(
            environmentProjectionIdentity(environmentProjection),
          ),
        ),
      )
    }),
  )
}

export function runtimeExecutableLayer(
  config: RuntimeExecutablePlatformConfig,
) {
  return Layer.effect(
    RuntimeExecutable,
    Effect.gen(function* () {
      const path = yield* Path
      const restrictedFileSystem = yield* Effect.serviceOption(FileSystem)
      if (!path.isAbsolute(config.executablePath)) {
        return yield* Effect.fail(
          runtimeError(
            "invalid_platform_config",
            "Runtime executable platform path must be absolute.",
          ),
        )
      }
      for (const [mode, executablePath] of Object.entries(
        config.internalExecutablePaths ?? {},
      )) {
        if (path.isAbsolute(executablePath)) continue
        return yield* Effect.fail(
          runtimeError(
            "invalid_platform_config",
            `Internal runtime executable path for ${mode} must be absolute.`,
          ),
        )
      }
      const prefix =
        config.kind === "source" ? [...(config.sourceArgumentPrefix ?? [])] : []

      const confineCommandSpec = (
        spec: RuntimeExecutableCommandSpec,
        confinement: RuntimeExecutableSpawnOptions["confinement"],
      ): Effect.Effect<
        RuntimeExecutableCommandSpec & {
          readonly preparationSeccomp?: Uint8Array
        },
        RuntimeExecutableError
      > => {
        if (!confinement) return Effect.succeed(spec)
        if (confinement.kind === "wrapped")
          return Effect.succeed({
            ...spec,
            command: confinement.command,
            args: [...confinement.args, spec.command, ...spec.args],
          })
        if (confinement.kind === "folder_preparation") {
          if (
            config.identity.platform === "linux" &&
            config.preparationConfinement?.kind === "linux_bubblewrap" &&
            Option.isSome(restrictedFileSystem)
          )
            return linuxPreparationCommand({
              architecture: config.identity.architecture,
              executablePath: config.preparationConfinement.executablePath,
              command: spec.command,
              args: spec.args,
              ...confinement,
            }).pipe(
              Effect.provideService(FileSystem, restrictedFileSystem.value),
              Effect.provideService(Path, path),
              Effect.map((command) => ({ ...spec, ...command })),
              Effect.mapError((cause) =>
                runtimeError("confinement_unavailable", cause.message),
              ),
            )
          return confineCommandSpec(spec, {
            kind: "darwin_profile",
            allowedReadPaths: [confinement.sourcePath, confinement.outputPath],
            allowedWritePaths: [confinement.outputPath],
            allowedExecutablePaths: confinement.runtimePaths,
            network: confinement.network,
            childProcesses: "allow",
            allowedUnixSocketPaths: [],
          })
        }
        const platformConfinement = config.readOnlyNoNetworkConfinement
        if (
          config.identity.platform !== "darwin" ||
          platformConfinement?.kind !== "darwin_sandbox"
        ) {
          return Effect.fail(
            runtimeError(
              "confinement_unavailable",
              "This runtime cannot enforce the requested read-only/no-network execution boundary.",
            ),
          )
        }
        const candidatePaths = [
          ...platformConfinement.runtimeReadPaths,
          ...confinement.allowedReadPaths,
          ...(confinement.kind === "darwin_profile"
            ? (confinement.allowedExecutablePaths ?? [])
            : []),
          path.dirname(spec.command),
          ...(spec.cwd ? [spec.cwd] : []),
        ]
        const allowedReadPaths: string[] = []
        for (const candidate of candidatePaths) {
          const canonicalCandidate = closedSeatbeltPath(candidate)
          if (
            !path.isAbsolute(candidate) ||
            candidate.includes("\0") ||
            FORBIDDEN_CONFINEMENT_ALLOW_ROOTS.has(canonicalCandidate)
          ) {
            return Effect.fail(
              runtimeError(
                "invalid_platform_config",
                `Runtime confinement read root ${candidate} is absent, relative, or overly broad.`,
              ),
            )
          }
          allowedReadPaths.push(candidate)
        }
        const allowedWritePaths: string[] = []
        for (const candidate of confinement.kind === "darwin_profile"
          ? [
              ...(platformConfinement.runtimeWritePaths ?? []),
              ...confinement.allowedWritePaths,
            ]
          : []) {
          const canonicalCandidate = closedSeatbeltPath(candidate)
          if (
            !path.isAbsolute(candidate) ||
            candidate.includes("\0") ||
            FORBIDDEN_CONFINEMENT_ALLOW_ROOTS.has(canonicalCandidate)
          ) {
            return Effect.fail(
              runtimeError(
                "invalid_platform_config",
                `Runtime confinement write root ${candidate} is absent, relative, or overly broad.`,
              ),
            )
          }
          allowedWritePaths.push(candidate)
        }
        const allowedUnixSocketPaths: string[] = []
        for (const candidate of confinement.kind === "darwin_profile"
          ? confinement.allowedUnixSocketPaths
          : []) {
          const canonicalCandidate = closedSeatbeltPath(candidate)
          if (
            !path.isAbsolute(candidate) ||
            candidate.includes("\0") ||
            candidate.endsWith("/")
          ) {
            return Effect.fail(
              runtimeError(
                "invalid_platform_config",
                `Runtime confinement Unix socket ${candidate} must be one exact absolute path.`,
              ),
            )
          }
          allowedUnixSocketPaths.push(canonicalCandidate)
        }
        if (!path.isAbsolute(platformConfinement.executablePath)) {
          return Effect.fail(
            runtimeError(
              "invalid_platform_config",
              "Runtime confinement executable path must be absolute.",
            ),
          )
        }
        const executableDirectories =
          confinement.kind === "darwin_profile" &&
          Option.isSome(restrictedFileSystem)
            ? Effect.forEach(
                confinement.allowedExecutablePaths ?? [],
                (candidate) =>
                  restrictedFileSystem.value.stat(candidate).pipe(
                    Effect.map((info) =>
                      info.type === "Directory" ? [candidate] : [],
                    ),
                    Effect.catch(() => Effect.succeed([])),
                  ),
              ).pipe(Effect.map((directories) => directories.flat()))
            : Effect.succeed([])
        return Effect.all([executableDirectories, gatewayPlacesFolders]).pipe(
          Effect.map(([directories, deniedSocketFolders]) => ({
            ...spec,
            command: platformConfinement.executablePath,
            args: [
              "-p",
              seatbeltProfile(
                confinement.kind === "read_only_no_network"
                  ? closedSeatbeltGrants({
                      reads: allowedReadPaths,
                      executableMaps: [
                        ...platformConfinement.runtimeReadPaths,
                        path.dirname(spec.command),
                      ],
                      executables: [spec.command],
                      writes: [],
                      network: "deny",
                    })
                  : closedSeatbeltGrants({
                      reads: allowedReadPaths,
                      executableMaps: [
                        ...platformConfinement.runtimeReadPaths,
                        path.dirname(spec.command),
                        ...(confinement.allowedExecutablePaths ?? []),
                      ],
                      executables: [
                        spec.command,
                        ...(confinement.allowedExecutablePaths ?? []),
                      ],
                      executableFolders: directories,
                      writes: allowedWritePaths,
                      network: confinement.network,
                      outboundEndpoints:
                        confinement.allowedOutboundEndpoints ?? [],
                      loopback: confinement.loopbackNetwork === "allow",
                      modelEndpointPort: confinement.modelEndpointPort,
                      localHttpPorts: confinement.localHttpPorts ?? [],
                      childProcesses: confinement.childProcesses === "allow",
                      unixSockets: allowedUnixSocketPaths,
                      deniedSocketFolders,
                    }),
              ),
              closedSeatbeltPath(spec.command),
              ...spec.args,
            ],
          })),
        )
      }

      const environmentProjection: RuntimeExecutableApi["environmentProjection"] =
        (projectionClass, environment = {}) =>
          makeRuntimeExecutableEnvironmentProjection({
            projectionClass,
            managedPlatform: config.environment,
            launchDeclaration: environment,
          })

      const commandSpec = (
        args: ReadonlyArray<string>,
        options: RuntimeExecutableSpawnOptions,
        executablePath: string = config.executablePath,
      ) =>
        projectRuntimeExecutableEnvironment({
          projection: options.environmentProjection,
        }).pipe(
          Effect.map((env) => ({
            command: executablePath,
            args: [...prefix, ...args],
            ...(options.cwd ? { cwd: options.cwd } : {}),
            env,
          })),
        )

      const publicCommand: RuntimeExecutableApi["publicCommand"] = (
        mode,
        args,
        options,
      ) => commandSpec([mode, ...args], options)
      const administratorCommand: RuntimeExecutableApi["administratorCommand"] =
        (mode, args) =>
          config.kind === "compiled"
            ? {
                kind: "copied",
                source: config.executableCopyPath ?? config.executablePath,
                sha256: `sha256:${config.identity.sha256.slice("sha256:".length)}`,
                args: [mode, ...args],
              }
            : {
                kind: "direct",
                command: config.executablePath,
                args: [...prefix, mode, ...args],
              }
      const internalCommand: RuntimeExecutableApi["internalCommand"] = (
        mode,
        options,
      ) =>
        commandSpec(
          ["internal", mode, "--control-fd", String(CONTROL_DESCRIPTOR)],
          options,
          config.internalExecutablePaths?.[mode] ?? config.executablePath,
        )
      const internalLaunchPlan: RuntimeExecutableApi["internalLaunchPlan"] = (
        mode,
        artifactContentAddress,
        options,
      ) =>
        internalCommand(mode, options).pipe(
          Effect.flatMap((spec) =>
            confineCommandSpec(spec, options.confinement),
          ),
          Effect.map((spec) => ({
            schemaVersion: RUNTIME_EXECUTABLE_LAUNCH_PLAN_SCHEMA_VERSION,
            mode,
            parentExecutable: config.identity,
            artifactContentAddress,
            controlDescriptor: CONTROL_DESCRIPTOR,
            command: spec.command,
            args: [...spec.args],
            ...(spec.cwd ? { cwd: spec.cwd } : {}),
            environmentProjection: options.environmentProjection,
          })),
        )

      return RuntimeExecutable.of({
        identity: config.identity,
        confinementReadPaths:
          config.readOnlyNoNetworkConfinement?.runtimeReadPaths ??
          config.preparationConfinement?.runtimeReadPaths ??
          [],
        readOnlyNoNetworkConfinementAvailable:
          config.identity.platform === "darwin" &&
          config.readOnlyNoNetworkConfinement?.kind === "darwin_sandbox",
        kernelConfinementAvailable:
          config.identity.platform === "darwin" &&
          config.readOnlyNoNetworkConfinement?.kind === "darwin_sandbox",
        folderPreparationConfinementAvailable:
          (config.identity.platform === "darwin" &&
            config.readOnlyNoNetworkConfinement?.kind === "darwin_sandbox") ||
          (config.identity.platform === "linux" &&
            config.preparationConfinement?.kind === "linux_bubblewrap"),
        environmentProjection,
        publicCommand,
        administratorCommand,
        internalCommand,
        internalLaunchPlan,
        internalSpawnSpec: (mode, options) =>
          withEnvironmentProjection(options, (snapshot) =>
            Effect.gen(function* () {
              const spec = yield* internalCommand(mode, snapshot)
              const args = yield* admittedRuntimeExecutableArguments(
                mode,
                snapshot,
                spec.args,
              )
              const admission = yield* validateRuntimeExecutableAdmission({
                admission: snapshot.admission,
                mode,
              })
              const confined = yield* confineCommandSpec(
                { ...spec, args },
                snapshot.confinement,
              )
              if (confined.preparationSeccomp !== undefined)
                return yield* Effect.fail(
                  runtimeError(
                    "invalid_admission",
                    "Preparation cannot reuse an internal runtime admission descriptor.",
                  ),
                )
              return {
                command: confined.command,
                args: confined.args,
                ...(confined.cwd === undefined ? {} : { cwd: confined.cwd }),
                env: confined.env,
                admission: encodeAdmission(admission),
              }
            }),
          ),
      })
    }),
  )
}

export function makeRuntimeExecutableEnvironmentProjection(
  input: Parameters<typeof makeSharedEnvironmentProjection>[0],
) {
  return makeSharedEnvironmentProjection(input).pipe(
    Effect.mapError((error) => runtimeError(error.code, error.message)),
  )
}
export function projectRuntimeExecutableEnvironment(
  input: Parameters<typeof projectSharedEnvironment>[0],
) {
  return projectSharedEnvironment(input).pipe(
    Effect.mapError((error) => runtimeError(error.code, error.message)),
  )
}
function decodeEnvironmentProjection(
  input: Parameters<typeof decodeSharedEnvironmentProjection>[0],
) {
  return decodeSharedEnvironmentProjection(input).pipe(
    Effect.mapError((error) => runtimeError(error.code, error.message)),
  )
}
