import { createHash } from "node:crypto"
import type { PluginManagedAppResolvedConfig } from "@outer/authoring"
import type { AppManagedConnectionResult } from "@outer/gate/contracts/apps"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  RuntimeExecutable,
  spawnRuntimeExecutableInternalLaunchPlan,
} from "@outer/services/runtime-executable"
import { Duration, Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  forbiddenManagedAppResolvedEnvNames,
  type ManagedAppMetadata,
  managedAppDescriptorEnvironment,
  normalizeManagedAppEnv,
  normalizeManagedAppProcessTitle,
} from "./managed-app-runtime.js"
import * as BunServices from "@outer/utils/bun-services"

const PROCESS_STOP_TIMEOUT = "5 seconds"

export type RemoteManagedAppLauncherInput = {
  readonly connectionId?: string
  readonly credentialPath?: string
  readonly gatewayUrl: string
  readonly hostEnv?: NodeJS.ProcessEnv
  readonly metadata: ManagedAppMetadata
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly onAttempt?: (
    attempt: RemoteManagedAppLauncherAttempt,
  ) => Effect.Effect<void, Error>
  readonly packageRoot: string
  readonly processTitle?: string
  readonly resolved?: PluginManagedAppResolvedConfig
  readonly restart?: {
    readonly delayMs?: number
    readonly maxRestarts?: number
  }
  readonly token?: string
}

export type RemoteManagedAppLauncherAttempt = {
  readonly args: ReadonlyArray<string>
  readonly attempt: number
  readonly command: string
  readonly env: Record<string, string>
  readonly pid: number
}

type RemoteManagedAppLauncherResult = {
  readonly attempts: number
  readonly finalExitCode: number
  readonly restarted: boolean
}

type RemoteManagedAppCredential = {
  readonly connectionId: string
  readonly token: string
}

const CredentialSchema = Schema.fromJsonString(
  Schema.Struct({
    connectionId: Schema.Trim.check(Schema.isMinLength(1)),
    token: Schema.Trim.check(Schema.isMinLength(1)),
  }),
)
const decodeCredential = Schema.decodeUnknownOption(CredentialSchema)
const decodeNonEmptyString = Schema.decodeUnknownOption(
  Schema.Trim.check(Schema.isMinLength(1)),
)

function parseStoredCredential(content: string): RemoteManagedAppCredential {
  const parsed = decodeCredential(content)
  if (Option.isNone(parsed)) {
    throw new Error(
      "Managed app credential file must contain connectionId and token.",
    )
  }
  return parsed.value
}

function managedConnectionFromLauncherInput(
  credential: RemoteManagedAppCredential,
) {
  return {
    token: credential.token,
    connection: {
      id: credential.connectionId,
    },
  } satisfies Pick<AppManagedConnectionResult, "token"> & {
    readonly connection: Pick<AppManagedConnectionResult["connection"], "id">
  }
}

function remoteLauncherHostEnv(input: RemoteManagedAppLauncherInput) {
  return {
    ...(input.hostEnv ?? process.env),
    OUTER_GATEWAY_URL: input.gatewayUrl,
  }
}

function normalizedResolvedConfig(
  resolved: PluginManagedAppResolvedConfig | undefined,
): PluginManagedAppResolvedConfig {
  return resolved ?? {}
}

function launcherCredentialFromInput(
  input: RemoteManagedAppLauncherInput,
): RemoteManagedAppCredential | null {
  const connectionId = Option.getOrNull(
    decodeNonEmptyString(input.connectionId),
  )
  const token = Option.getOrNull(decodeNonEmptyString(input.token))
  return connectionId && token ? { connectionId, token } : null
}

function readLauncherCredential(input: {
  readonly credentialPath: string
  readonly fileSystem: FileSystem
}) {
  return input.fileSystem.readFileString(input.credentialPath).pipe(
    Effect.flatMap((content) =>
      Effect.try({
        try: () => parseStoredCredential(content),
        catch: (error) =>
          error instanceof Error ? error : new Error(String(error)),
      }),
    ),
  )
}

function writeLauncherCredential(input: {
  readonly credential: RemoteManagedAppCredential
  readonly credentialPath: string
  readonly fileSystem: FileSystem
  readonly path: Path
}) {
  const content = `${JSON.stringify(input.credential, null, 2)}\n`
  return Effect.gen(function* () {
    yield* input.fileSystem.makeDirectory(
      input.path.dirname(input.credentialPath),
      {
        recursive: true,
      },
    )
    const tempPath = `${input.credentialPath}.${crypto.randomUUID()}.tmp`
    yield* Effect.gen(function* () {
      yield* input.fileSystem.writeFileString(tempPath, content, {
        mode: 0o600,
      })
      yield* input.fileSystem.chmod(tempPath, 0o600)
      yield* input.fileSystem.rename(tempPath, input.credentialPath)
    }).pipe(
      Effect.onError(() =>
        input.fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore),
      ),
    )
  })
}

function resolveLauncherCredential(input: {
  readonly fileSystem: FileSystem
  readonly launcher: RemoteManagedAppLauncherInput
  readonly path: Path
}) {
  return Effect.gen(function* () {
    const explicit = launcherCredentialFromInput(input.launcher)
    if (explicit) {
      if (input.launcher.credentialPath) {
        yield* writeLauncherCredential({
          credential: explicit,
          credentialPath: input.launcher.credentialPath,
          fileSystem: input.fileSystem,
          path: input.path,
        })
      }
      return explicit
    }
    if (input.launcher.credentialPath) {
      return yield* readLauncherCredential({
        credentialPath: input.launcher.credentialPath,
        fileSystem: input.fileSystem,
      })
    }
    return yield* Effect.fail(
      new Error(
        "Managed app launcher requires --token/--connection-id or --credential-path.",
      ),
    )
  })
}

export function runRemoteManagedAppLauncher(
  input: RemoteManagedAppLauncherInput,
): Effect.Effect<RemoteManagedAppLauncherResult, Error, RuntimeExecutable> {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const runtimeExecutable = yield* RuntimeExecutable
      const packageRoot = path.resolve(input.packageRoot)
      const resolved = normalizedResolvedConfig(input.resolved)
      const entrypoint = path.isAbsolute(input.metadata.compiledEntry)
        ? input.metadata.compiledEntry
        : path.join(packageRoot, input.metadata.compiledEntry)
      const entrypointExists = yield* fileSystem.exists(entrypoint)
      if (!entrypointExists) {
        return yield* Effect.fail(
          new Error(
            `Managed app launcher entrypoint does not exist: ${entrypoint}`,
          ),
        )
      }
      const forbiddenResolvedEnvNames = forbiddenManagedAppResolvedEnvNames(
        resolved.env,
      )
      if (forbiddenResolvedEnvNames.length > 0) {
        return yield* Effect.fail(
          new Error(
            `Managed app launcher configuration attempted runtime substitution through ${forbiddenResolvedEnvNames.join(", ")}.`,
          ),
        )
      }
      const moduleContentAddress = `sha256:${createHash("sha256")
        .update(yield* fileSystem.readFile(entrypoint))
        .digest("hex")}` as const
      const environmentProjection =
        yield* runtimeExecutable.environmentProjection("managed_app")
      const plan = yield* runtimeExecutable.internalLaunchPlan(
        "managed-app",
        moduleContentAddress,
        { cwd: packageRoot, environmentProjection },
      )

      const processTitle =
        input.processTitle ??
        normalizeManagedAppProcessTitle(input.metadata.name)
      const credential = yield* resolveLauncherCredential({
        fileSystem,
        launcher: input,
        path,
      })
      const connection = managedConnectionFromLauncherInput(credential)
      const maxRestarts = input.restart?.maxRestarts ?? Number.POSITIVE_INFINITY
      const restartDelayMs = input.restart?.delayMs ?? 1000
      let attempt = 0
      let restarts = 0

      while (true) {
        const managedEnv = normalizeManagedAppEnv({
          appId: input.metadata.appId,
          connection,
          hostEnv: remoteLauncherHostEnv(input),
          metadata: input.metadata,
          processTitle,
          resolved,
        })
        const exitCode = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawnRuntimeExecutableInternalLaunchPlan({
              plan,
              authority: {
                kind: "owner",
                ownerPrincipal: input.ownerPrincipal,
              },
              grant: {
                grantId: `managed-app-launcher:${input.metadata.appId}:${attempt}`,
                permissions: ["managed-app.execute"],
                reaches: [
                  {
                    kind: "artifact",
                    contentAddress: moduleContentAddress,
                  },
                ],
              },
              cancellation: {
                cancellationId: `managed-app-launcher:${input.metadata.appId}:${attempt}`,
                deadlineEpochMs: null,
              },
              execution: {
                kind: "module",
                modulePath: entrypoint,
                moduleContentAddress,
                args: [],
                environment: managedAppDescriptorEnvironment(managedEnv.env),
              },
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
              forceKillAfter: PROCESS_STOP_TIMEOUT,
            })
            if (input.onAttempt) {
              yield* input.onAttempt({
                args: plan.args,
                attempt,
                command: plan.command,
                env: Object.fromEntries(
                  plan.environmentProjection.entries.map((entry) => [
                    entry.name,
                    entry.value,
                  ]),
                ),
                pid: Number(handle.pid),
              })
            }
            return yield* handle.exitCode
          }),
        )
        if (exitCode === 0 || restarts >= maxRestarts) {
          return {
            attempts: attempt + 1,
            finalExitCode: exitCode,
            restarted: attempt > 0,
          }
        }
        restarts += 1
        attempt += 1
        if (restartDelayMs > 0) {
          yield* Effect.sleep(Duration.millis(restartDelayMs))
        }
      }
    }),
  ).pipe(
    Effect.mapError((error) =>
      error instanceof Error ? error : new Error(String(error)),
    ),
    Effect.provide(BunServices.layer),
  )
}
