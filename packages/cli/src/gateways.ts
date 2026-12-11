import { canonicalGatewayOrigin } from "@outer/api-client/configuration"
import { readGatewayPointer } from "@outer/gate/substrate"
import { Effect, Option, Path } from "effect"

type CliEnvironment = Readonly<Record<string, string | undefined>>

export type LocalGateway = {
  readonly runtimeRoot: string
  readonly url: string
  readonly computerId: string
}

export type OuterAppFolders = {
  readonly runtimeRoot: string
  readonly stateDir: string
  readonly logDir: string
}

function homeOf(environment: CliEnvironment, path: Path.Path) {
  const home = environment.HOME?.trim()
  return home && path.isAbsolute(home) ? home : undefined
}

function configured(environment: CliEnvironment, name: string) {
  const value = environment[name]?.trim()
  return value ? value : undefined
}

export function outerAppFolders(environment: CliEnvironment) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const home = homeOf(environment, path)
    const dataBase =
      configured(environment, "XDG_DATA_HOME") ??
      (home === undefined ? undefined : path.join(home, ".local", "share"))
    const stateBase =
      configured(environment, "XDG_STATE_HOME") ??
      (home === undefined ? undefined : path.join(home, ".local", "state"))
    if (dataBase === undefined || stateBase === undefined) return undefined
    const dataRoot = path.join(dataBase, "outer")
    return {
      runtimeRoot: path.join(dataRoot, "runtime"),
      stateDir: path.join(stateBase, "outer", "gateway"),
      logDir: path.join(dataRoot, "log"),
    } satisfies OuterAppFolders
  })
}

export function outerRuntimeRoots(environment: CliEnvironment) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const home = homeOf(environment, path)
    const app = yield* outerAppFolders(environment)
    const installRoot =
      configured(environment, "OUTER_INSTALL_ROOT") ??
      (home === undefined ? undefined : path.join(home, ".outer"))
    const roots = [
      configured(environment, "OUTER_RUNTIME_ROOT"),
      app?.runtimeRoot,
      app === undefined ? undefined : `${app.runtimeRoot}-dev`,
      installRoot === undefined ? undefined : path.join(installRoot, "runtime"),
    ].flatMap((root) => (root === undefined ? [] : [path.resolve(root)]))
    return [...new Set(roots)]
  })
}

export function gatewayAnswers(url: string) {
  return Effect.gen(function* () {
    const parsed = yield* canonicalGatewayOrigin(url).pipe(Effect.option)
    if (Option.isNone(parsed) || !parsed.value.local) return false
    return yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(`${parsed.value.origin}/gateway/ready`, {
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(1_500),
        })
        try {
          return response.ok
        } finally {
          await response.body?.cancel().catch(() => undefined)
        }
      },
      catch: () => false,
    })
  }).pipe(Effect.orElseSucceed(() => false))
}

export function localGateways(environment: CliEnvironment) {
  return Effect.gen(function* () {
    const found: Array<LocalGateway> = []
    for (const runtimeRoot of yield* outerRuntimeRoots(environment)) {
      const pointer = yield* readGatewayPointer({
        substrateRoot: runtimeRoot,
      }).pipe(Effect.orElseSucceed(() => undefined))
      if (pointer === undefined || pointer.readiness !== "ready") continue
      const parsed = yield* canonicalGatewayOrigin(pointer.url).pipe(
        Effect.option,
      )
      if (
        Option.isNone(parsed) ||
        !parsed.value.local ||
        found.some((gateway) => gateway.url === parsed.value.origin) ||
        !(yield* gatewayAnswers(parsed.value.origin))
      )
        continue
      found.push({
        runtimeRoot,
        url: parsed.value.origin,
        computerId: pointer.computerId,
      })
    }
    return found
  })
}
