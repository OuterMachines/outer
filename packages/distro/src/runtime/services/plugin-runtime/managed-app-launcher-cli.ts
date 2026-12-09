import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { Effect, Schema } from "effect"
import { runtimeExecutablePlatformLayer } from "#outer/runtime-executable/platform"
import {
  type RemoteManagedAppLauncherInput,
  runRemoteManagedAppLauncher,
} from "./managed-app-launcher.js"

function flagValue(args: ReadonlyArray<string>, name: string) {
  const inline = args.find((arg) => arg.startsWith(`${name}=`))
  if (inline) return inline.slice(name.length + 1)
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

function flagValues(args: ReadonlyArray<string>, name: string) {
  const values: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg?.startsWith(`${name}=`)) {
      values.push(arg.slice(name.length + 1))
      continue
    }
    const next = args[index + 1]
    if (arg === name && next) {
      values.push(next)
      index += 1
    }
  }
  return values
}

function requiredFlag(args: ReadonlyArray<string>, name: string) {
  const value = flagValue(args, name)?.trim()
  if (value) return value
  throw new Error(`Missing required ${name} flag.`)
}

function parseEnvFlags(args: ReadonlyArray<string>) {
  return Object.fromEntries(
    flagValues(args, "--env").map((entry) => {
      const index = entry.indexOf("=")
      if (index <= 0) {
        throw new Error(`Invalid --env value "${entry}"; expected NAME=value.`)
      }
      return [entry.slice(0, index), entry.slice(index + 1)]
    }),
  )
}

function parseOwnerPrincipal(value: string) {
  return Schema.decodeUnknownSync(OwnerPrincipalRefSchema, {
    onExcessProperty: "error",
  })(JSON.parse(value))
}

export function parseRemoteManagedAppLauncherCliArgs(
  args: ReadonlyArray<string>,
): RemoteManagedAppLauncherInput {
  const appId = requiredFlag(args, "--app-id")
  const appName = flagValue(args, "--app-name")?.trim() || appId
  const compiledEntry = requiredFlag(args, "--entry")
  const credentialPath = flagValue(args, "--credential-path")?.trim()
  const connectionId = flagValue(args, "--connection-id")?.trim()
  const maxRestarts = flagValue(args, "--max-restarts")
  const restartDelayMs = flagValue(args, "--restart-delay-ms")
  const token = flagValue(args, "--token")?.trim()
  if (!credentialPath && (!connectionId || !token)) {
    throw new Error(
      "Missing launcher credential; pass --token with --connection-id, or --credential-path.",
    )
  }
  return {
    connectionId: connectionId || undefined,
    credentialPath: credentialPath || undefined,
    gatewayUrl: requiredFlag(args, "--gateway-url"),
    metadata: {
      serviceId: flagValue(args, "--service-id")?.trim() || appId,
      appId,
      name: appName,
      version: flagValue(args, "--app-version")?.trim() || null,
      deviceName: flagValue(args, "--device-name")?.trim() || null,
      lifecycleScope: "user",
      scopes: flagValues(args, "--scope"),
      spaceSlugs: flagValues(args, "--space"),
      tokenEnv: flagValue(args, "--token-env")?.trim() || "OUTER_APP_TOKEN",
      gatewayEnv:
        flagValue(args, "--gateway-env")?.trim() || "OUTER_GATEWAY_URL",
      connectionIdEnv:
        flagValue(args, "--connection-id-env")?.trim() ||
        "OUTER_APP_CONNECTION_ID",
      compiledEntry,
    },
    ownerPrincipal: parseOwnerPrincipal(
      requiredFlag(args, "--owner-principal"),
    ),
    packageRoot: requiredFlag(args, "--package-root"),
    resolved: {
      env: parseEnvFlags(args),
    },
    restart: {
      maxRestarts: maxRestarts ? Number(maxRestarts) : undefined,
      delayMs: restartDelayMs ? Number(restartDelayMs) : undefined,
    },
    token: token || undefined,
  }
}

const program = Effect.gen(function* () {
  const input = yield* Effect.try({
    try: () => parseRemoteManagedAppLauncherCliArgs(process.argv.slice(2)),
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
  })
  return yield* runRemoteManagedAppLauncher(input)
}).pipe(Effect.provide(runtimeExecutablePlatformLayer))

Effect.runPromise(program)
  .then((result) => {
    if (result.finalExitCode !== 0) {
      process.exitCode = result.finalExitCode
    }
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
