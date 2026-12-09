import type { EnvironmentDriverExtensions } from "@outer/environment-driver/extensions"
type RuntimeExecutableBoundaries = OuterGatewayBoundaries & {
  readonly environmentDriver?: EnvironmentDriverExtensions
}
import * as BunRuntime from "@effect/platform-bun/BunRuntime"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Runtime from "effect/Runtime"
import { endDescendantsBeforeExit } from "@outer/process-environment/process-tree"
import { initializeRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import {
  internalModuleOwnsProcess,
  runInternalRuntimeExecutable,
} from "#outer/runtime-executable/internal-mode"
import type { OuterGatewayBoundaries } from "#outer/gateway/gateway"

const CONFIGURATION_EXIT_STATUS = 78

const hostPlatformLayer = Layer.unwrap(
  Effect.promise(() => import("#outer/crypto/platform/bun-services")).pipe(
    Effect.map((platform) => platform.layer),
  ),
)

const runServe = (boundaries: RuntimeExecutableBoundaries) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* endDescendantsBeforeExit
      const logPath = process.env.OUTER_LOG_STREAM_REF?.trim()
      if (logPath) {
        const { capGatewayLog } = yield* Effect.promise(
          () => import("#outer/runtime-executable/gateway-log-cap"),
        )
        yield* Effect.forkScoped(
          capGatewayLog(logPath).pipe(Effect.provide(hostPlatformLayer)),
        )
      }
      const distro = yield* Effect.promise(() => import("#outer/index"))
      return yield* distro.runOuterGatewayCli({ boundaries })
    }),
  )

const ownFilesUnshared = Effect.sync(() => {
  if (process.platform !== "win32") process.umask(process.umask() | 0o022)
})

export function runtimeExecutableLoadsProduct(
  argv: ReadonlyArray<string> = process.argv.slice(2),
) {
  return argv[0] !== "internal" || argv[1] === "local-computer"
}

function runtimeExecutableMainEffect(
  argv: ReadonlyArray<string> = process.argv.slice(2),
  boundaries: RuntimeExecutableBoundaries = {},
) {
  return ownFilesUnshared.pipe(
    Effect.andThen(
      Effect.suspend(() => runtimeExecutableMainCommand(argv, boundaries)),
    ),
  )
}

function runtimeExecutableMainCommand(
  argv: ReadonlyArray<string>,
  boundaries: RuntimeExecutableBoundaries,
) {
  if (argv[0] === "provision")
    return Effect.promise(
      () => import("#outer/runtime-executable/plugin-administrator"),
    ).pipe(
      Effect.flatMap((administrator) =>
        administrator
          .runPluginAdministrator(argv.slice(1))
          .pipe(Effect.provide(hostPlatformLayer)),
      ),
    )
  if (argv[0] === "env" && argv[1] === "tailnet-helper")
    return Effect.promise(
      () => import("@outer/environment-driver/tailnet-helper"),
    ).pipe(
      Effect.flatMap((standIn) =>
        standIn.runTailnetHelperStandIn(argv.slice(2)),
      ),
    )
  if (argv[0] === "env" && argv[1] === "gateway") {
    return Effect.promise(
      () => import("#outer/runtime-executable/environment-gateway"),
    ).pipe(
      Effect.flatMap((driver) =>
        driver.runEnvironmentGateway(
          (selected) =>
            runtimeExecutableCommandEffect(["run-gateway"], selected),
          boundaries,
        ),
      ),
    )
  }
  return runtimeExecutableCommandEffect(argv, boundaries)
}

function dispatchCli(
  argv: ReadonlyArray<string>,
  boundaries: RuntimeExecutableBoundaries,
) {
  return Effect.promise(() => import("#outer/runtime-executable/cli")).pipe(
    Effect.flatMap((cli) =>
      Effect.scoped(
        cli.dispatchRuntimeExecutableCli(
          argv,
          runServe(boundaries),
          boundaries.environmentDriver,
        ),
      ),
    ),
  )
}

function runtimeExecutableCommandEffect(
  argv: ReadonlyArray<string>,
  boundaries: RuntimeExecutableBoundaries,
) {
  return Effect.promise(() =>
    initializeRuntimeExecutableIdentity(() =>
      import("#outer/runtime-executable/platform").then((platform) =>
        platform.readCurrentRuntimeExecutableSha256(),
      ),
    ),
  ).pipe(
    Effect.flatMap((runtimeIdentity) => {
      const command = argv[0]
      if (command === "internal")
        return Effect.scoped(
          runInternalRuntimeExecutable(argv, runServe(boundaries)),
        )
      if (command !== "run-gateway" && command !== "verify-release") {
        return dispatchCli(argv, boundaries)
      }
      return Effect.promise(
        () => import("#outer/fleet/gateway-release-admission"),
      ).pipe(
        Effect.flatMap((releaseAdmission) => {
          const admission = releaseAdmission
            .admitFleetGatewayReleaseFromEnvironment({
              environment: process.env,
              runtimeIdentity,
            })
            .pipe(Effect.provide(hostPlatformLayer))
          if (command === "verify-release") {
            return admission.pipe(
              Effect.flatMap((target) =>
                target
                  ? Effect.sync(() => {
                      process.stdout.write(
                        `${JSON.stringify({
                          schemaVersion:
                            "outer.gateway-release-verification.v1",
                          target: target.target,
                          releaseVersion: target.releaseVersion,
                          sourceRevision: target.sourceRevision,
                          executableSha256: target.executableSha256,
                          releaseManifestSha256: target.releaseManifestSha256,
                        })}\n`,
                      )
                    })
                  : Effect.fail(
                      new releaseAdmission.FleetGatewayReleaseAdmissionError({
                        code: "deployment_identity_incomplete",
                        message:
                          "Compiled Gateway release verification requires one complete deployment identity.",
                      }),
                    ),
              ),
            )
          }
          return admission.pipe(
            Effect.tap((target) =>
              target
                ? Effect.sync(() =>
                    releaseAdmission.installVerifiedFleetGatewayReleaseTarget(
                      target,
                    ),
                  )
                : Effect.void,
            ),
            Effect.andThen(dispatchCli(argv, boundaries)),
          )
        }),
      )
    }),
  )
}

export function runRuntimeExecutableMain(
  argv: ReadonlyArray<string> = process.argv.slice(2),
  boundaries: RuntimeExecutableBoundaries = {},
): void {
  BunRuntime.runMain(
    runtimeExecutableMainEffect(argv, boundaries).pipe(
      Effect.tapCause((cause) =>
        Effect.promise(() =>
          Promise.all([
            import("#outer/database/disk-full"),
            import("#outer/runtime-executable/gateway-start-failure"),
          ]),
        ).pipe(
          Effect.flatMap(
            ([
              { DISK_FULL_AT_START, diskIsFull },
              { gatewayStartFailureMessage, recordGatewayStartFailure },
            ]) => {
              const found = Cause.findErrorOption(cause)
              if (
                Option.exists(
                  found,
                  (error) => !Runtime.getErrorReported(error),
                )
              )
                return Effect.void
              const diskFull = diskIsFull(Cause.squash(cause))
              const reported = found.pipe(
                Option.filter(Predicate.isError),
                Option.filter(
                  (error) =>
                    Predicate.isTagged(error, "OuterGatewayBootEnvError") ||
                    Predicate.isTagged(
                      error,
                      "RuntimeExecutablePublicLifecycleError",
                    ),
                ),
              )
              const text = Option.match(reported, {
                onNone: () =>
                  diskFull ? DISK_FULL_AT_START : Cause.pretty(cause),
                onSome: (error) =>
                  Predicate.isTagged(
                    error,
                    "RuntimeExecutablePublicLifecycleError",
                  )
                    ? error.message
                    : `${error._tag}: ${error.message}`,
              })
              return Effect.sync(() =>
                process.stderr.write(`[runtime-executable] ${text}\n`),
              ).pipe(
                Effect.andThen(
                  recordGatewayStartFailure({
                    error: Option.getOrUndefined(found),
                    message: diskFull
                      ? DISK_FULL_AT_START
                      : found.pipe(
                          Option.flatMap(gatewayStartFailureMessage),
                          Option.getOrElse(() => Cause.pretty(cause)),
                        ),
                  }),
                ),
                Effect.provide(hostPlatformLayer),
              )
            },
          ),
        ),
      ),
    ),
    {
      disableErrorReporting: true,
      teardown: (exit) =>
        Runtime.defaultTeardown(exit, (code) => {
          // An admitted internal module owns the process after its import:
          // its listeners and servers decide when the process ends, so a
          // successful launch lets the event loop drain instead of exiting
          // under the module (the main fiber's keep-alive is already
          // released). Failures and every other mode exit immediately.
          if (code === 0 && internalModuleOwnsProcess()) return
          process.exit(
            code === 0
              ? Number(process.exitCode ?? 0)
              : Option.exists(Exit.findErrorOption(exit), (error) =>
                    Predicate.isTagged(error, "OuterGatewayBootEnvError"),
                  )
                ? CONFIGURATION_EXIT_STATUS
                : code,
          )
        }),
    },
  )
}

if (import.meta.main) {
  runRuntimeExecutableMain()
}
