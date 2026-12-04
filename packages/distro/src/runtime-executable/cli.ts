import type { EnvironmentDriverExtensions } from "@outer/environment-driver/extensions"
import { runtimeExecutableAdmissionGuardLayer } from "@outer/services/runtime-executable/admission"
import {
  type RuntimeExecutableInternalMode,
  type RuntimeExecutablePublicMode,
} from "@outer/services/runtime-executable/types"
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import * as BunPath from "@effect/platform-bun/BunPath"
import { Effect, Layer, Schema } from "effect"
import {
  currentRuntimeExecutableIdentity,
  isCompiledRuntimeExecutable,
} from "#outer/runtime-executable/identity"
import {
  parseInternalRuntimeExecutableCli,
  RuntimeExecutableCliError,
  runInternalMode,
} from "#outer/runtime-executable/internal-mode"
import { createCellTrustAuthority } from "#outer/egress/cell-trust-authority"
import { OUTER_CLI_COMMANDS } from "@outer/cli/commands"

export { RuntimeExecutableCliError }

export type RuntimeExecutableCliCommand =
  | {
      readonly kind: "open"
      readonly args: ReadonlyArray<string>
    }
  | {
      readonly kind: "person"
      readonly args: ReadonlyArray<string>
    }
  | {
      readonly kind: "public"
      readonly mode: RuntimeExecutablePublicMode
      readonly args: ReadonlyArray<string>
    }
  | {
      readonly kind: "internal"
      readonly mode: RuntimeExecutableInternalMode
      readonly controlDescriptor: number
    }

const isPublicMode = Schema.is(
  Schema.Literals([
    "api",
    "env",
    "model",
    "inspect",
    "wait",
    "verify",
    "scenario",
    "process",
    "socket",
    "serve",
    "run-gateway",
    "version",
    "install",
    "start",
    "status",
    "stop",
    "kill",
    "logs",
    "release-verify",
    "restore",
  ]),
)
const isPersonCommand = Schema.is(Schema.Literals(OUTER_CLI_COMMANDS))
const hostPlatformLayer = Layer.unwrap(
  Effect.promise(() => import("#outer/crypto/platform/bun-services")).pipe(
    Effect.map((platform) => platform.layer),
  ),
)

export function parseRuntimeExecutableCli(
  argv: ReadonlyArray<string>,
): Effect.Effect<RuntimeExecutableCliCommand, RuntimeExecutableCliError> {
  if (argv.length === 0 || argv[0] === "--no-open") {
    return Effect.succeed({ kind: "open", args: argv })
  }
  if (isPersonCommand(argv[0])) {
    return Effect.succeed({ kind: "person", args: argv })
  }
  if (argv.length >= 1 && isPublicMode(argv[0])) {
    const mode = argv[0]
    const args = argv.slice(1)
    if ((mode === "run-gateway" || mode === "version") && args.length > 0) {
      return Effect.fail(
        new RuntimeExecutableCliError({
          code: "unknown_mode",
          message: `Public runtime mode ${mode} does not accept arguments.`,
        }),
      )
    }
    return Effect.succeed({
      kind: "public",
      mode,
      args,
    })
  }
  if (argv[0] !== "internal" && /^[a-z][a-z0-9-]*$/u.test(argv[0] ?? "")) {
    return Effect.succeed({ kind: "person", args: argv })
  }
  if (argv[0] === "internal") {
    return parseInternalRuntimeExecutableCli(argv).pipe(
      Effect.map(
        (internal): RuntimeExecutableCliCommand => ({
          kind: "internal",
          ...internal,
        }),
      ),
    )
  }
  return Effect.fail(
    new RuntimeExecutableCliError({
      code: "unknown_mode",
      message:
        "Outer requires a named public command or a strictly admitted internal mode.",
    }),
  )
}

export function dispatchRuntimeExecutableCli<ServeError>(
  argv: ReadonlyArray<string>,
  runServe: Effect.Effect<void, ServeError>,
  driverExtensions: EnvironmentDriverExtensions = {},
) {
  return Effect.gen(function* () {
    const command = yield* parseRuntimeExecutableCli(argv)
    if (command.kind === "person") {
      const [cli, managedPolicyFile] = yield* Effect.promise(() =>
        Promise.all([
          import("@outer/cli"),
          import("@outer/gate/managed-policy-file"),
        ]),
      )
      const exitCode = yield* cli.runOuterCli(command.args, {
        version: currentRuntimeExecutableIdentity().releaseVersion,
        policyDevOverride: isCompiledRuntimeExecutable()
          ? undefined
          : process.env[managedPolicyFile.OUTER_DEV_MANAGED_POLICY_PATH],
      })
      return yield* Effect.sync(() => {
        process.exitCode = exitCode
      })
    }
    if (command.kind === "open") {
      const publicLifecycle = yield* Effect.promise(
        () => import("#outer/runtime-executable/public-lifecycle"),
      )
      return yield* publicLifecycle
        .openOuter(command.args, runServe)
        .pipe(Effect.provide(hostPlatformLayer))
    }
    if (command.kind === "internal")
      return yield* runInternalMode(command, runServe)
    const runDriver = Effect.gen(function* () {
      const driver = yield* Effect.promise(
        () => import("@outer/environment-driver"),
      )
      return yield* driver.runDriverCli(
        [command.mode, ...command.args],
        {
          executable: process.execPath,
          args: isCompiledRuntimeExecutable()
            ? []
            : ["--conditions=development", process.argv[1] ?? ""],
          cwd: process.cwd(),
        },
        {
          ...driverExtensions,
          scriptedModelAdapterPlugin: (input) =>
            Effect.promise(
              () => import("#outer/distribution/scripted-model-adapter-plugin"),
            ).pipe(
              Effect.flatMap((plugin) =>
                plugin.scriptedModelAdapterPluginRoot(input),
              ),
            ),
          secureRoute: () => {
            const trust = createCellTrustAuthority({
              launchId: "environment-driver-secure-route",
            })
            return {
              certificateAuthorityPem: trust.certificateAuthorityPem,
              secureContextFor: trust.secureContextFor,
            }
          },
        },
      )
    })
    switch (command.mode) {
      case "env":
      case "model":
      case "inspect":
      case "wait":
      case "verify":
      case "scenario":
      case "process":
      case "socket":
        return yield* runDriver
      case "api": {
        if (process.env.OUTER_ENV_HANDLE) return yield* runDriver
        const client = yield* Effect.promise(
          () => import("@outer/api-client/cli"),
        )
        return yield* client.runApiCli(command.args)
      }
      case "run-gateway":
        return yield* runServe
      case "provision":
        return yield* Effect.fail(
          new RuntimeExecutableCliError({
            code: "unsupported_public_mode",
            message: `This runtime executable provisions nothing called ${command.args[0] ?? "that"}.`,
          }),
        )
      case "release-verify": {
        const releaseVerify = yield* Effect.promise(
          () => import("#outer/runtime-executable/release-verify"),
        )
        return yield* releaseVerify
          .runReleaseVerify(command.args)
          .pipe(Effect.provide(hostPlatformLayer))
      }
      case "restore": {
        const restore = yield* Effect.promise(
          () => import("#outer/database/substrate-restore-command"),
        )
        return yield* restore.runSubstrateRestoreCommand(command.args)
      }
      case "version":
        return yield* Effect.sync(() => {
          process.stdout.write(
            `${JSON.stringify(currentRuntimeExecutableIdentity())}\n`,
          )
        })
      default:
        const publicLifecycle = yield* Effect.promise(
          () => import("#outer/runtime-executable/public-lifecycle"),
        )
        return yield* publicLifecycle
          .runRuntimeExecutablePublicLifecycle({
            mode: command.mode,
            args: command.args,
            runServe,
          })
          .pipe(Effect.provide(hostPlatformLayer))
    }
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        runtimeExecutableAdmissionGuardLayer,
        BunFileSystem.layer,
        BunPath.layer,
      ),
    ),
  )
}
