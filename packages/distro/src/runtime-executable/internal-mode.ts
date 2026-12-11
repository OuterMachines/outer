import {
  type RuntimeExecutableAdmissionExpectation,
  RuntimeExecutableAdmissionError,
  RuntimeExecutableAdmissionGuard,
  runtimeExecutableAdmissionGuardLayer,
} from "@outer/services/runtime-executable/admission"
import {
  type RuntimeExecutableAdmissionEnvelope,
  type RuntimeExecutableInternalMode,
  RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES,
  runtimeExecutableInternalModePermission,
} from "@outer/services/runtime-executable/types"
import { CryptoHasher } from "bun"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { readRuntimeExecutableControlDescriptor } from "#outer/runtime-executable/control-descriptor"
import {
  endDescendants,
  endDescendantsBeforeExit,
} from "@outer/process-environment/process-tree"
import { holdHostLifeline } from "#outer/runtime-executable/host-lifeline"
import {
  currentRuntimeExecutableIdentity,
  isCompiledRuntimeExecutable,
} from "#outer/runtime-executable/identity"

export class RuntimeExecutableCliError extends Data.TaggedError(
  "RuntimeExecutableCliError",
)<{
  readonly code:
    | "unknown_mode"
    | "malformed_internal_mode"
    | "unsupported_public_mode"
  readonly message: string
}> {}

type InternalRuntimeExecutableCommand = {
  readonly mode: RuntimeExecutableInternalMode
  readonly controlDescriptor: number
}

const isInternalMode = Schema.is(
  Schema.Literals([
    "invocation-runtime",
    "managed-app",
    "local-computer",
    "sandbox-bridge",
    "plugin-host",
  ]),
)
const isInternalModuleMode = Schema.is(Schema.Literal("managed-app"))
const INTERNAL_MODE_PROCESS_TITLE = {
  "invocation-runtime": "Outer Worker",
  "managed-app": "Outer Managed App",
  "local-computer": "Outer Local Computer",
  "sandbox-bridge": "Outer Sandbox Bridge",
  "plugin-host": "Outer Plugin",
} satisfies Readonly<Record<RuntimeExecutableInternalMode, string>>

const hostPlatformLayer = Layer.unwrap(
  Effect.promise(() => import("#outer/crypto/platform/bun-services")).pipe(
    Effect.map((platform) => platform.layer),
  ),
)

const moduleFileSystemLayer = Layer.unwrap(
  Effect.promise(() =>
    Promise.all([
      import("@effect/platform-bun/BunFileSystem"),
      import("@effect/platform-bun/BunPath"),
    ]),
  ).pipe(
    Effect.map(([BunFileSystem, BunPath]) =>
      Layer.mergeAll(BunFileSystem.layer, BunPath.layer),
    ),
  ),
)

function internalRuntimeExecutableProcessTitle(
  mode: RuntimeExecutableInternalMode,
  environment: Readonly<Record<string, string>> = {},
) {
  return (
    environment.OUTER_PROCESS_TITLE?.trim() ||
    environment.OUTER_PROCESS_NAME?.trim() ||
    INTERNAL_MODE_PROCESS_TITLE[mode]
  )
}

export function parseInternalRuntimeExecutableCli(
  argv: ReadonlyArray<string>,
): Effect.Effect<InternalRuntimeExecutableCommand, RuntimeExecutableCliError> {
  const mode = argv[1]
  const descriptor = Number(argv[3] ?? "")
  if (
    argv.length !== 4 ||
    !isInternalMode(mode) ||
    argv[2] !== "--control-fd" ||
    !Number.isInteger(descriptor) ||
    argv[3] !== String(descriptor) ||
    descriptor < 3
  ) {
    return Effect.fail(
      new RuntimeExecutableCliError({
        code: "malformed_internal_mode",
        message:
          "Internal runtime commands require one known mode and --control-fd <descriptor>.",
      }),
    )
  }
  return Effect.succeed({
    mode,
    controlDescriptor: descriptor,
  })
}

function admitInternalMode(command: InternalRuntimeExecutableCommand) {
  return Effect.gen(function* () {
    const channel = yield* readRuntimeExecutableControlDescriptor(
      command.controlDescriptor,
    )
    const guard = yield* RuntimeExecutableAdmissionGuard
    const builtinArtifactAddress =
      command.mode === "invocation-runtime" ||
      command.mode === "local-computer" ||
      command.mode === "sandbox-bridge" ||
      command.mode === "plugin-host"
        ? RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES[command.mode]
        : undefined
    const expectation: RuntimeExecutableAdmissionExpectation = {
      mode: command.mode,
      controlDescriptor: command.controlDescriptor,
      parentExecutable: currentRuntimeExecutableIdentity(),
      artifactContentAddress: builtinArtifactAddress,
      acceptedArtifactContentAddresses:
        command.mode === "invocation-runtime" && isCompiledRuntimeExecutable()
          ? new Set([currentRuntimeExecutableIdentity().sha256])
          : undefined,
      requiredPermissions: new Set([
        runtimeExecutableInternalModePermission(command.mode),
      ]),
      acceptedRuntimeRootAddresses: new Set<string>(),
    }
    const admission = yield* guard
      .admit(channel.input, expectation)
      .pipe(Effect.onError(() => channel.release))
    yield* admission.transport.controlDescriptorHeld === true
      ? holdHostLifeline(
          channel,
          isInternalModuleMode(command.mode)
            ? "ends-on-its-own"
            : "serves-until-stopped",
        )
      : channel.release
    return admission
  })
}

export function runInternalMode<ServeError>(
  command: InternalRuntimeExecutableCommand,
  runServe: Effect.Effect<void, ServeError>,
) {
  return Effect.gen(function* () {
    const admission = yield* admitInternalMode(command)
    process.title = internalRuntimeExecutableProcessTitle(
      command.mode,
      admission.execution.environment,
    )
    switch (command.mode) {
      case "invocation-runtime":
        applyExecutionEnvironment(admission)
        yield* Effect.promise(() => import("@outer/invocation-runtime"))
        if (process.exitCode !== undefined && Number(process.exitCode) !== 0) {
          return yield* Effect.fail(
            new RuntimeExecutableCliError({
              code: "malformed_internal_mode",
              message: `Invocation runtime completed with exit status ${String(process.exitCode)}.`,
            }),
          )
        }
        return yield* Effect.void
      case "local-computer": {
        applyExecutionEnvironment(admission)
        return yield* runServe.pipe(Effect.provide(hostPlatformLayer))
      }
      case "sandbox-bridge":
        return yield* Effect.promise(
          () => import("@outer/services/host-process"),
        ).pipe(
          Effect.flatMap((hostProcess) =>
            hostProcess.runSandboxBridgeRelay(
              admission.execution.environment[
                hostProcess.SANDBOX_BRIDGE_PLAN_ENVIRONMENT_NAME
              ],
            ),
          ),
        )
      case "plugin-host":
        applyExecutionEnvironment(admission)
        return yield* Effect.promise(
          () =>
            import("#outer/runtime/services/plugin-runtime/plugin-host-process"),
        ).pipe(Effect.flatMap((pluginHost) => pluginHost.runPluginHost))
      case "managed-app":
        return yield* runInternalModule(admission).pipe(
          Effect.provide(moduleFileSystemLayer),
        )
      default:
        return yield* Effect.fail(
          new RuntimeExecutableCliError({
            code: "unknown_mode",
            message: `Internal runtime mode ${String(command.mode)} has no admitted handler.`,
          }),
        )
    }
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) && internalModuleOwnsProcess()
        ? Effect.void
        : endDescendants,
    ),
    Effect.mapError((error) =>
      error instanceof RuntimeExecutableCliError ||
      error instanceof RuntimeExecutableAdmissionError
        ? error
        : new RuntimeExecutableCliError({
            code: "malformed_internal_mode",
            message: String(error),
          }),
    ),
    Effect.provide(NodeCrypto.layer),
  )
}

function applyExecutionEnvironment(
  admission: RuntimeExecutableAdmissionEnvelope,
) {
  for (const [name, value] of Object.entries(admission.execution.environment)) {
    process.env[name] = value
  }
}

let internalModuleImported = false

export function internalModuleOwnsProcess() {
  return internalModuleImported
}

function runInternalModule(admission: RuntimeExecutableAdmissionEnvelope) {
  return Effect.gen(function* () {
    if (admission.execution.kind !== "module") {
      return yield* Effect.fail(
        new RuntimeExecutableCliError({
          code: "malformed_internal_mode",
          message: `Internal runtime mode ${admission.mode} requires an admitted module descriptor.`,
        }),
      )
    }
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (!path.isAbsolute(admission.execution.modulePath)) {
      return yield* Effect.fail(
        new RuntimeExecutableCliError({
          code: "malformed_internal_mode",
          message: "Internal runtime module path must be absolute.",
        }),
      )
    }
    const MAX_INTERNAL_MODULE_BYTES = 64 * 1024 * 1024
    const canonicalModulePath = yield* fileSystem.realPath(
      admission.execution.modulePath,
    )
    const moduleStat = yield* fileSystem.stat(canonicalModulePath)
    if (
      moduleStat.type !== "File" ||
      Number(moduleStat.size) > MAX_INTERNAL_MODULE_BYTES
    ) {
      return yield* Effect.fail(
        new RuntimeExecutableCliError({
          code: "malformed_internal_mode",
          message:
            "Internal runtime module must be a regular file within the size limit.",
        }),
      )
    }
    const moduleBytes = yield* fileSystem.readFile(canonicalModulePath)
    if (moduleBytes.byteLength > MAX_INTERNAL_MODULE_BYTES) {
      return yield* Effect.fail(
        new RuntimeExecutableCliError({
          code: "malformed_internal_mode",
          message: "Internal runtime module exceeds the size limit.",
        }),
      )
    }
    const contentAddress = `sha256:${new CryptoHasher("sha256")
      .update(moduleBytes)
      .digest("hex")}`
    if (contentAddress !== admission.execution.moduleContentAddress) {
      return yield* Effect.fail(
        new RuntimeExecutableCliError({
          code: "malformed_internal_mode",
          message:
            "Internal runtime module bytes do not match the admitted content address.",
        }),
      )
    }
    applyExecutionEnvironment(admission)
    process.argv = [
      process.argv[0] ?? "outer",
      canonicalModulePath,
      ...admission.execution.args,
    ]
    const moduleUrl = yield* path.toFileUrl(canonicalModulePath)
    moduleUrl.hash = admission.execution.moduleContentAddress
    yield* endDescendantsBeforeExit
    yield* Effect.promise(() => import(moduleUrl.href))
    internalModuleImported = true
    return yield* Effect.void
  }).pipe(
    Effect.mapError((error) =>
      error instanceof RuntimeExecutableCliError
        ? error
        : new RuntimeExecutableCliError({
            code: "malformed_internal_mode",
            message: `Internal runtime module launch failed: ${String(error)}`,
          }),
    ),
  )
}

export function runInternalRuntimeExecutable<ServeError>(
  argv: ReadonlyArray<string>,
  runServe: Effect.Effect<void, ServeError>,
) {
  return parseInternalRuntimeExecutableCli(argv).pipe(
    Effect.flatMap((command) => runInternalMode(command, runServe)),
    Effect.provide(runtimeExecutableAdmissionGuardLayer),
  )
}
