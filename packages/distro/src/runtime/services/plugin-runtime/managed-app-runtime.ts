import type { GatewayRecord } from "@outer/gate/contracts/common"
import { personRef } from "@outer/gate/contracts/context-identity"
import { sha256Hex } from "#outer/crypto/hash"
import { ManagedAppAddresses } from "#outer/runtime/services/plugin-runtime/managed-app-addresses"
import { ManagedAppCredentialAuthority } from "#outer/fleet/managed-workload-credential"
import { AppManagedConnectionService } from "#outer/apps/services/app-connection-service"
import type { PluginManagedAppResolvedConfig } from "@outer/authoring"
import { type AppManagedConnectionResult } from "@outer/gate"
import {
  RuntimeExecutable,
  spawnRuntimeExecutableInternalLaunchPlan,
} from "@outer/services/runtime-executable"
import {
  Clock,
  Data,
  Effect,
  Exit,
  Option,
  Predicate,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner"
import { providerCapabilities } from "#outer/plugins/runtime-source-schema"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { managedProcessParentEnv } from "#outer/shared/managed-process"
import {
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { buildArtifactServiceContext } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import {
  PluginRuntimeLogger,
  type PluginRuntimeLoggerApi,
} from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"

const DEFAULT_GATEWAY_URL = "http://127.0.0.1:4040"
const DEVELOPMENT_NODE_CONDITION = "--conditions=development"
const PROCESS_STOP_TIMEOUT = "5 seconds"
const MANAGED_APP_INHERITED_ENV = [
  "OUTER_RUNTIME_ROOT",
  "OUTER_SHARED_DATA_DIR",
  "OUTER_SHARED_STORE_DIR",
  "OUTER_SHARED_WORKSPACES_DIR",
  "HOME",
  "LANG",
  "PATH",
  "TEMP",
  "TMP",
  "TMPDIR",
] as const
const MANAGED_APP_INHERITED_ENV_PREFIXES = ["LC_", "NODE_"] as const
const MANAGED_APP_DESCRIPTOR_OMITTED_ENV = new Set([
  "OUTER_PROCESS_PARENT_PID",
  "OUTER_RUNTIME_EXECUTABLE",
  "BUN_BE_BUN",
  "BUN_INSTALL",
  "NODE",
  "NODE_OPTIONS",
  "PATH",
])

export type ManagedAppSpaceSettings = {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly spaceName: string
  readonly spaceDescription: string | null
  readonly settings: GatewayRecord
  readonly account?: {
    readonly accountId: string
    readonly identity: string
  } | null
  readonly main?: boolean
}

export type ActivePluginManagedApp = {
  readonly key: string
  readonly pluginId: string
  readonly appId: string
  readonly runtimeInstanceId: string
  readonly scope: Scope.Closeable
  readonly handle: ChildProcessHandle
}

export type ManagedAppMetadata = {
  readonly serviceId: string
  readonly appId: string
  readonly name: string
  readonly version: string | null
  readonly deviceName: string | null
  readonly lifecycleScope: "gateway" | "user" | "space" | "run"
  readonly scopes: ReadonlyArray<string>
  readonly spaceSlugs: ReadonlyArray<string>
  readonly tokenEnv: string
  readonly gatewayEnv: string
  readonly connectionIdEnv: string
  readonly compiledEntry: string
}

type ManagedAppLogContext = {
  readonly pluginKey?: string
  readonly pluginId: string
  readonly appId: string
  readonly scopeKey: string
  readonly target: string
  readonly artifactRoot: string
  readonly entrypoint: string
  readonly processTitle: string
}

function stringField(
  value: GatewayPluginRuntimeSource["providers"][number],
  field: string,
): string | null {
  const next = value[field]
  return Predicate.isString(next) && next.trim() ? next.trim() : null
}

function stringArrayField(
  value: GatewayPluginRuntimeSource["providers"][number],
  field: string,
): ReadonlyArray<string> {
  const next = value[field]
  return Array.isArray(next) ? next.filter(Predicate.isString) : []
}

function lifecycleScopeField(
  value: GatewayPluginRuntimeSource["providers"][number],
): ManagedAppMetadata["lifecycleScope"] {
  const next = stringField(value, "lifecycleScope")
  return next === "gateway" ||
    next === "user" ||
    next === "space" ||
    next === "run"
    ? next
    : "space"
}

function parseManagedAppMetadata(
  source: GatewayPluginRuntimeSource,
): ReadonlyMap<string, ManagedAppMetadata> {
  const managedAppRecords = providerCapabilities(
    source.providers,
    "managed_app_server",
  )
  return new Map(
    managedAppRecords.flatMap((record) => {
      const appId = (
        stringField(record, "appId") ?? stringField(record, "serverId")
      )?.toLowerCase()
      const name =
        stringField(record, "name") ??
        stringField(record, "displayName") ??
        appId
      const compiledEntry = stringField(record, "compiledEntry")
      if (!appId || !name || !compiledEntry) return []
      return [
        [
          appId,
          {
            serviceId:
              stringField(record, "serviceId") ??
              stringField(record, "providerId") ??
              appId,
            appId,
            name,
            version: stringField(record, "version"),
            deviceName: stringField(record, "deviceName"),
            lifecycleScope: lifecycleScopeField(record),
            scopes: stringArrayField(record, "scopes"),
            spaceSlugs: stringArrayField(record, "spaceSlugs"),
            tokenEnv: stringField(record, "tokenEnv") ?? "OUTER_APP_TOKEN",
            gatewayEnv:
              stringField(record, "gatewayEnv") ?? "OUTER_GATEWAY_URL",
            connectionIdEnv:
              stringField(record, "connectionIdEnv") ??
              "OUTER_APP_CONNECTION_ID",
            compiledEntry,
          },
        ] as const,
      ]
    }),
  )
}

function attenuateStringList(
  allowed: ReadonlyArray<string>,
  requested: ReadonlyArray<string> | undefined,
) {
  const normalizedAllowed = [
    ...new Set(allowed.map((item) => item.trim()).filter(Boolean)),
  ].sort()
  if (requested === undefined) return normalizedAllowed
  const allowedSet = new Set(normalizedAllowed)
  return [
    ...new Set(
      requested
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && allowedSet.has(item)),
    ),
  ].sort()
}

function resolveGatewayUrl(hostEnv: NodeJS.ProcessEnv = process.env) {
  const explicit =
    hostEnv.OUTER_GATEWAY_URL?.trim() || hostEnv.OUTER_GATEWAY?.trim()
  if (explicit) return explicit
  const host = hostEnv.OUTER_GATEWAY_HOST?.trim()
  const port = hostEnv.OUTER_GATEWAY_PORT?.trim()
  if (!host && !port) return DEFAULT_GATEWAY_URL
  const url = new URL(DEFAULT_GATEWAY_URL)
  url.hostname =
    host === "0.0.0.0"
      ? "127.0.0.1"
      : host === "::"
        ? "::1"
        : (host ?? url.hostname)
  url.port = port ?? url.port
  return url.origin
}

function stripManagedAppNodeOption(
  existing: string | undefined,
  value: string,
): string | undefined {
  if (!existing) return undefined
  const next = existing
    .split(/\s+/)
    .filter(Boolean)
    .filter((part) => part !== value)
  return next.length > 0 ? next.join(" ") : undefined
}

export function normalizeManagedAppProcessTitle(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return "Outer Managed App"
  return /^outer\b/i.test(trimmed) ? trimmed : `Outer ${trimmed}`
}

function shouldInheritManagedAppEnvName(name: string) {
  return (
    MANAGED_APP_INHERITED_ENV.some((allowed) => allowed === name) ||
    MANAGED_APP_INHERITED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
  )
}

const MANAGED_APP_STARTUP_ENV = ["NODE_EXTRA_CA_CERTS"] as const

function managedAppStartupEnvironment(
  env: NonNullable<PluginManagedAppResolvedConfig["env"]>,
) {
  return Object.fromEntries(
    MANAGED_APP_STARTUP_ENV.flatMap((name) => {
      const value = env[name]
      return value === undefined || value.length === 0 ? [] : [[name, value]]
    }),
  )
}

function inheritedManagedAppHostEnv(hostEnv: NodeJS.ProcessEnv) {
  return Object.fromEntries(
    Object.entries(hostEnv).flatMap(([name, value]) =>
      value !== undefined && shouldInheritManagedAppEnvName(name)
        ? [[name, value]]
        : [],
    ),
  )
}

function droppedManagedAppHostEnvNames(hostEnv: NodeJS.ProcessEnv) {
  return Object.entries(hostEnv)
    .filter(
      ([name, value]) =>
        value !== undefined && !shouldInheritManagedAppEnvName(name),
    )
    .map(([name]) => name)
    .sort()
}

export function normalizeManagedAppEnv(input: {
  readonly appId: string
  readonly connection: Pick<AppManagedConnectionResult, "token"> & {
    readonly connection: Pick<AppManagedConnectionResult["connection"], "id">
  }
  readonly hostEnv?: NodeJS.ProcessEnv
  readonly metadata: ManagedAppMetadata
  readonly processTitle: string
  readonly resolved: PluginManagedAppResolvedConfig
}) {
  const hostEnv = input.hostEnv ?? process.env
  const baseEnv = {
    ...inheritedManagedAppHostEnv(hostEnv),
    ...input.resolved.env,
  }
  const nodeOptions = stripManagedAppNodeOption(
    baseEnv.NODE_OPTIONS,
    DEVELOPMENT_NODE_CONDITION,
  )
  const env: NonNullable<PluginManagedAppResolvedConfig["env"]> = {
    ...baseEnv,
    NODE_OPTIONS: nodeOptions ?? "",
    OUTER_APP_ID: input.appId,
    OUTER_MANAGED_APP: "1",
    OUTER_MANAGED_APP_PROCESS_TITLE: input.processTitle,
    OUTER_PROCESS_TITLE: input.processTitle,
    ...managedProcessParentEnv(),
    [input.metadata.tokenEnv]: input.connection.token,
    [input.metadata.gatewayEnv]: resolveGatewayUrl(hostEnv),
    [input.metadata.connectionIdEnv]: input.connection.connection.id,
  }
  return {
    droppedHostEnvNames: droppedManagedAppHostEnvNames(hostEnv),
    env,
  }
}

function sha256ContentAddress(value: string | Uint8Array) {
  return sha256Hex([value]).pipe(
    Effect.map((hash): `sha256:${string}` => `sha256:${hash}`),
  )
}

function artifactContentAddress(fingerprint: string) {
  const normalized = fingerprint.trim().toLowerCase()
  if (/^sha256:[a-f0-9]{64}$/u.test(normalized)) {
    return Effect.succeed<`sha256:${string}`>(`sha256:${normalized.slice(7)}`)
  }
  if (/^[a-f0-9]{64}$/u.test(normalized)) {
    return Effect.succeed<`sha256:${string}`>(`sha256:${normalized}`)
  }
  return sha256ContentAddress(fingerprint)
}

export function managedAppDescriptorEnvironment(env: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !MANAGED_APP_DESCRIPTOR_OMITTED_ENV.has(name),
    ),
  )
}

export function forbiddenManagedAppResolvedEnvNames(
  env: Readonly<Record<string, string>> | undefined,
) {
  return Object.keys(env ?? {}).filter((name) =>
    MANAGED_APP_DESCRIPTOR_OMITTED_ENV.has(name),
  )
}

const ManagedAppResolvedConfigSchema = Schema.NullishOr(
  Schema.Struct({
    env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    status: Schema.optional(Schema.Literals(["active", "disabled"])),
    scopes: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
    spaceSlugs: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  }),
)

function managedAppResolveConfigInput(input: {
  readonly appId: string
  readonly context: Effect.Success<
    ReturnType<typeof buildArtifactServiceContext>
  >
}) {
  return {
    ...input.context,
    appId: input.appId,
  }
}

function managedAppLogContext(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly metadata: ManagedAppMetadata
  readonly artifactRoot: string
  readonly entrypoint: string
  readonly processTitle: string
}): ManagedAppLogContext {
  return {
    pluginKey: input.source.pluginKey,
    pluginId: input.source.pluginId,
    appId: input.metadata.appId,
    scopeKey: pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    }),
    target: `managedApp:${input.metadata.appId}`,
    artifactRoot: input.artifactRoot,
    entrypoint: input.entrypoint,
    processTitle: input.processTitle,
  }
}

function managedAppLogFields(context: ManagedAppLogContext) {
  return {
    pluginKey: context.pluginKey,
    pluginId: context.pluginId,
    scopeKey: context.scopeKey,
    target: context.target,
    artifactRoot: context.artifactRoot,
    entrypoint: context.entrypoint,
    processTitle: context.processTitle,
  }
}

function pumpManagedAppLines(input: {
  readonly output: ChildProcessHandle["stdout"]
  readonly context: ManagedAppLogContext
  readonly operation: "stdout" | "stderr"
  readonly phase: "plugin.stdout" | "plugin.stderr"
  readonly write: PluginRuntimeLoggerApi["info"]
}) {
  return Effect.gen(function* () {
    const buffer = yield* Ref.make("")
    const decoder = new TextDecoder()
    yield* input.output
      .pipe(
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            const MAX_MANAGED_APP_LINE_BUFFER = 64 * 1024
            const combined = `${yield* Ref.get(buffer)}${decoder.decode(chunk, {
              stream: true,
            })}`
            const next =
              combined.length > MAX_MANAGED_APP_LINE_BUFFER
                ? `${combined.slice(0, MAX_MANAGED_APP_LINE_BUFFER)}\n`
                : combined
            const lines = next.split(/\r?\n/)
            yield* Ref.set(buffer, lines.pop() ?? "")
            for (const line of lines) {
              const preview = line.trim()
              if (!preview) continue
              yield* input.write({
                ...managedAppLogFields(input.context),
                operation: input.operation,
                linePreview: preview.slice(0, 500),
                message: preview,
                phase: input.phase,
              })
            }
          }),
        ),
      )
      .pipe(Effect.forkScoped)
  })
}

function startManagedAppOutputPump(input: {
  readonly handle: ChildProcessHandle
  readonly context: ManagedAppLogContext
  readonly runtimeLogger: PluginRuntimeLoggerApi
}) {
  return Effect.gen(function* () {
    yield* pumpManagedAppLines({
      output: input.handle.stdout,
      context: input.context,
      operation: "stdout",
      phase: "plugin.stdout",
      write: input.runtimeLogger.info,
    })
    yield* pumpManagedAppLines({
      output: input.handle.stderr,
      context: input.context,
      operation: "stderr",
      phase: "plugin.stderr",
      write: input.runtimeLogger.warn,
    })
  })
}

function startManagedAppExitWatcher(input: {
  readonly handle: ChildProcessHandle
  readonly context: ManagedAppLogContext
  readonly runtimeLogger: PluginRuntimeLoggerApi
  readonly startedAt: number
}) {
  return Effect.gen(function* () {
    yield* input.handle.exitCode.pipe(
      Effect.flatMap((code) =>
        Effect.gen(function* () {
          const durationMs = (yield* Clock.currentTimeMillis) - input.startedAt
          const fields = {
            ...managedAppLogFields(input.context),
            phase: "host.exit" as const,
            pid: Number(input.handle.pid),
            durationMs,
            message: `Managed app exited with code ${code}.`,
          }
          if (code === 0) {
            yield* input.runtimeLogger.info(fields)
          } else {
            yield* input.runtimeLogger.error(fields)
          }
        }),
      ),
      Effect.forkScoped,
    )
  })
}

export class ManagedAppCannotStart extends Data.TaggedError(
  "ManagedAppCannotStart",
)<{
  readonly message: string
}> {}

export function startPluginManagedApp(input: {
  readonly personId: string
  readonly source: GatewayPluginRuntimeSource
  readonly spaces?: ReadonlyArray<ManagedAppSpaceSettings>
  readonly metadata: ManagedAppMetadata
  readonly onSpawned?: (app: ActivePluginManagedApp) => Effect.Effect<void>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const fileSystem = yield* FileSystem
    const apps = yield* AppManagedConnectionService
    const runtimeExecutable = yield* RuntimeExecutable
    const runtimeLogger = yield* PluginRuntimeLogger
    const managedPackageRoot = input.source.artifactRoot
    if (!managedPackageRoot) return null
    const host = yield* PluginArtifactHost
    const context = yield* buildArtifactServiceContext({
      source: input.source,
      personId: input.personId,
      extra: { executionHostControlPlane: true, spaces: input.spaces ?? [] },
    })
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.personId,
    })
    const resolveStartedAt = yield* Clock.currentTimeMillis
    yield* runtimeLogger.info({
      phase: "service.call.start",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: `managedApp:${input.metadata.appId}`,
      operation: "resolveConfig",
      message: "Managed app resolveConfig starting.",
    })
    const resolvedConfig = yield* host
      .callProviderOperation({
        source: input.source,
        scopeKey,
        target: { kind: "managedApp", providerId: input.metadata.appId },
        operation: "resolveConfig",
        serviceInput: managedAppResolveConfigInput({
          appId: input.metadata.appId,
          context,
        }),
        context,
      })
      .pipe(
        Effect.flatMap((response) =>
          response.ok
            ? Effect.succeed(response.result)
            : Effect.fail(new Error(response.error.message)),
        ),
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(ManagedAppResolvedConfigSchema)(
            value,
          ).pipe(Effect.orDie),
        ),
      )
    const resolveDurationMs =
      (yield* Clock.currentTimeMillis) - resolveStartedAt
    if (!resolvedConfig) {
      yield* runtimeLogger.warn({
        phase: "service.call.ok",
        pluginKey: input.source.pluginKey,
        pluginId: input.source.pluginId,
        artifactFingerprint: input.source.artifactFingerprint,
        scopeKey,
        target: `managedApp:${input.metadata.appId}`,
        operation: "resolveConfig",
        durationMs: resolveDurationMs,
        message: "Managed app resolveConfig returned no config.",
      })
      return null
    }
    const resolved = resolvedConfig
    if (resolved.status === "disabled") {
      yield* runtimeLogger.info({
        phase: "service.call.ok",
        pluginKey: input.source.pluginKey,
        pluginId: input.source.pluginId,
        artifactFingerprint: input.source.artifactFingerprint,
        scopeKey,
        target: `managedApp:${input.metadata.appId}`,
        operation: "resolveConfig",
        durationMs: resolveDurationMs,
        message: "Managed app disabled by resolveConfig.",
      })
      return null
    }
    yield* runtimeLogger.info({
      phase: "service.call.ok",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: `managedApp:${input.metadata.appId}`,
      operation: "resolveConfig",
      durationMs: resolveDurationMs,
      message: "Managed app resolveConfig completed.",
    })
    const addressRefusal = (yield* ManagedAppAddresses).refusedApp({
      pluginId: input.source.pluginId,
      env: resolved.env ?? {},
    })
    if (Option.isSome(addressRefusal)) {
      yield* runtimeLogger.warn({
        phase: "host.spawn",
        pluginKey: input.source.pluginKey,
        pluginId: input.source.pluginId,
        artifactFingerprint: input.source.artifactFingerprint,
        scopeKey,
        target: `managedApp:${input.metadata.appId}`,
        operation: "start",
        message: addressRefusal.value,
      })
      return yield* new ManagedAppCannotStart({
        message: addressRefusal.value,
      })
    }
    const connectionStartedAt = yield* Clock.currentTimeMillis
    yield* runtimeLogger.info({
      phase: "service.call.start",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: `managedApp:${input.metadata.appId}`,
      operation: "createManagedConnection",
      message: "Managed app connection creation starting.",
    })
    const enabledSpaceSlugs = [
      ...new Set(
        (input.spaces ?? [])
          .map((space) => space.spaceSlug.trim())
          .filter(Boolean),
      ),
    ].sort()
    const allowedSpaceSlugs =
      input.metadata.spaceSlugs.length > 0
        ? attenuateStringList(enabledSpaceSlugs, input.metadata.spaceSlugs)
        : enabledSpaceSlugs
    const connection = yield* apps.createManagedConnection({
      personId: input.personId,
      tenantId: null,
      appId: input.metadata.appId,
      name: input.metadata.name,
      appVersion: input.metadata.version,
      deviceName: input.metadata.deviceName,
      scopes: attenuateStringList(input.metadata.scopes, resolved.scopes),
      spaceSlugs: attenuateStringList(allowedSpaceSlugs, resolved.spaceSlugs),
    })
    yield* runtimeLogger.info({
      phase: "service.call.ok",
      pluginKey: input.source.pluginKey,
      pluginId: input.source.pluginId,
      artifactFingerprint: input.source.artifactFingerprint,
      scopeKey,
      target: `managedApp:${input.metadata.appId}`,
      operation: "createManagedConnection",
      durationMs: (yield* Clock.currentTimeMillis) - connectionStartedAt,
      message: "Managed app connection creation completed.",
    })
    const compiledEntryPath = path.join(
      managedPackageRoot,
      input.metadata.compiledEntry,
    )
    const forbiddenResolvedEnvNames = forbiddenManagedAppResolvedEnvNames(
      resolved.env,
    )
    if (forbiddenResolvedEnvNames.length > 0) {
      return yield* new ManagedAppCannotStart({
        message: `Managed app configuration attempted runtime substitution through ${forbiddenResolvedEnvNames.join(", ")}.`,
      })
    }
    const processTitle = normalizeManagedAppProcessTitle(input.metadata.name)
    const logContext = managedAppLogContext({
      personId: input.personId,
      source: input.source,
      metadata: input.metadata,
      artifactRoot: managedPackageRoot,
      entrypoint: compiledEntryPath,
      processTitle,
    })
    const entrypointExists = yield* fileSystem
      .exists(compiledEntryPath)
      .pipe(Effect.catch(() => Effect.succeed(false)))
    if (!entrypointExists) {
      yield* runtimeLogger.error({
        ...managedAppLogFields(logContext),
        phase: "host.spawn",
        message: "Managed app entrypoint does not exist.",
      })
      return yield* new ManagedAppCannotStart({
        message: "Managed app entrypoint does not exist.",
      })
    }
    const moduleContentAddress = yield* sha256ContentAddress(
      yield* fileSystem.readFile(compiledEntryPath),
    )
    if (!input.source.artifactFingerprint) {
      return yield* new ManagedAppCannotStart({
        message:
          "Managed app runtime source is missing its prepared artifact fingerprint.",
      })
    }
    const appArtifactContentAddress = yield* artifactContentAddress(
      input.source.artifactFingerprint,
    )
    const ownerPrincipal = personRef(input.personId)
    const { app, handle, processScope, startedAt } =
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const processScope = yield* Scope.make()
          const credentials = yield* ManagedAppCredentialAuthority
          const issuedCredential = yield* Scope.provide(processScope)(
            Effect.acquireRelease(
              credentials.issue({
                personId: input.personId,
                appConnectionId: connection.connection.id,
                now: new Date().toISOString(),
              }),
              ({ credential }) => credentials.dispose(credential),
            ),
          ).pipe(Effect.onError(() => Scope.close(processScope, Exit.void)))
          const startedAt = yield* Clock.currentTimeMillis
          yield* runtimeLogger.info({
            ...managedAppLogFields(logContext),
            phase: "host.spawn",
            operation: "spawn",
            message: "Managed app process spawn starting.",
          })
          const managedEnv = normalizeManagedAppEnv({
            appId: input.metadata.appId,
            connection: { ...connection, token: issuedCredential.token },
            metadata: input.metadata,
            processTitle,
            resolved,
          })
          if (managedEnv.droppedHostEnvNames.length > 0) {
            yield* runtimeLogger.debug({
              ...managedAppLogFields(logContext),
              phase: "host.spawn",
              operation: "env.allowlist",
              message: `Managed app env allowlist dropped host env names: ${managedEnv.droppedHostEnvNames.join(", ")}`,
            })
          }
          const handle = yield* Scope.provide(processScope)(
            Effect.gen(function* () {
              const environmentProjection =
                yield* runtimeExecutable.environmentProjection(
                  "managed_app",
                  managedAppStartupEnvironment(managedEnv.env),
                )
              const plan = yield* runtimeExecutable.internalLaunchPlan(
                "managed-app",
                appArtifactContentAddress,
                { cwd: managedPackageRoot, environmentProjection },
              )
              return yield* spawnRuntimeExecutableInternalLaunchPlan({
                plan,
                authority: {
                  kind: "owner",
                  ownerPrincipal,
                },
                grant: {
                  grantId: `managed-app:${input.metadata.appId}`,
                  permissions: ["managed-app.execute"],
                  reaches: [
                    {
                      kind: "artifact",
                      contentAddress: appArtifactContentAddress,
                    },
                    {
                      kind: "artifact",
                      contentAddress: moduleContentAddress,
                    },
                  ],
                },
                cancellation: {
                  cancellationId: `managed-app:${input.metadata.appId}`,
                  deadlineEpochMs: null,
                },
                execution: {
                  kind: "module",
                  modulePath: compiledEntryPath,
                  moduleContentAddress,
                  args: [],
                  environment: managedAppDescriptorEnvironment(managedEnv.env),
                },
                stdin: "ignore",
                stdout: "pipe",
                stderr: "pipe",
                forceKillAfter: PROCESS_STOP_TIMEOUT,
              })
            }),
          ).pipe(Effect.onError(() => Scope.close(processScope, Exit.void)))
          const app = {
            key: `${input.personId}\u0000${input.source.pluginId}\u0000${input.metadata.appId}`,
            pluginId: input.source.pluginId,
            appId: input.metadata.appId,
            runtimeInstanceId:
              issuedCredential.credential.payload.runtimeInstanceId,
            scope: processScope,
            handle,
          } satisfies ActivePluginManagedApp
          yield* runtimeLogger.info({
            ...managedAppLogFields(logContext),
            phase: "host.spawn",
            pid: Number(handle.pid),
            durationMs: (yield* Clock.currentTimeMillis) - startedAt,
            message: "Managed app process spawned.",
          })
          if (input.onSpawned) {
            yield* input
              .onSpawned(app)
              .pipe(
                Effect.catch((error) =>
                  stopPluginManagedApp(app).pipe(
                    Effect.andThen(Effect.fail(error)),
                  ),
                ),
              )
          }
          return { app, handle, processScope, startedAt }
        }),
      )
    yield* startManagedAppOutputPump({
      handle,
      context: logContext,
      runtimeLogger,
    }).pipe(Scope.provide(processScope))
    yield* startManagedAppExitWatcher({
      handle,
      context: logContext,
      runtimeLogger,
      startedAt,
    }).pipe(Scope.provide(processScope))
    return app
  })
}

export function stopPluginManagedApp(app: ActivePluginManagedApp) {
  return app.handle
    .kill({
      killSignal: "SIGTERM",
      forceKillAfter: PROCESS_STOP_TIMEOUT,
    })
    .pipe(
      Effect.andThen(Scope.close(app.scope, Exit.void)),
      Effect.catch(() => Scope.close(app.scope, Exit.void)),
      Effect.ignore,
    )
}

export function managedAppMetadataForSource(
  source: GatewayPluginRuntimeSource,
) {
  return parseManagedAppMetadata(source)
}
