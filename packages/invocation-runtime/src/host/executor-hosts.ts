import type { ProcessorModelTransportRuntime } from "@outer/processor"
import {
  type ExecutorConfiguration,
  type ExecutorDefinition,
  type ExecutorHostConfiguration,
  type ExecutorHostDefinition,
  type ExecutorHostPorts,
  type ExecutorManySessionHost,
  type ExecutorOneSessionHost,
  type ExecutorPorts,
  ExecutorRefusal,
} from "@outer/processor/executor"
import type {
  ProcessorHarnessModelEndpointAdapterReference,
  ProcessorHarnessModelTransportRuntime,
  ProcessorHarnessRuntimePacks,
} from "@outer/processor/harness-runtime"
import type { SandboxRunInput } from "@outer/services/sandbox"
import { decodeRunnerRpcResponseResult } from "@outer/services/sandbox/runner"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, FileSystem, Layer, Path } from "effect"
import {
  attemptApiEnvironmentOf,
  makeHarnessRuntimePacks,
} from "@outer/invocation-runtime/host/harness-runtime-packs"
import {
  makeModelTransportEndpointScope,
  type ModelTransportEndpointScope,
} from "@outer/invocation-runtime/host/model-transport-endpoint"
import type { RunnerChannelApi } from "#runner-channel"
import { makeOuterMcp } from "#runner-host/outer-mcp"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

type HostEntry = {
  readonly executor: ExecutorDefinition
  readonly definition: ExecutorHostDefinition<unknown>
  readonly key: string
  readonly folder: string | undefined
  readonly started: Promise<unknown>
  readonly endpoints: ModelTransportEndpointScope
  readonly sessions: Set<string>
  readonly heldPorts: Set<number>
  readonly bind: ((ports: ExecutorPorts) => void) | undefined
  hostId: string | undefined
  spare: string | undefined
  stale: boolean
  ended: boolean
}

type ClaimedPorts = { ports: ExecutorPorts | undefined }

type HostLaunch = {
  readonly executor: ExecutorDefinition
  readonly key: string
  readonly sessionId: string
  readonly binding: SandboxRunInput["runtimePackBinding"]
  readonly managedEnvironment: SandboxRunInput["harnessEnvironment"]
  readonly instanceDir: string
  readonly spare: string | undefined
  readonly localHttpPorts: ReadonlyArray<number> | undefined
  readonly hostLocalHttpPorts: ReadonlyArray<number> | undefined
  readonly host:
    | {
        readonly holds: "many"
        readonly definition: ExecutorManySessionHost<unknown>
        readonly configuration: ExecutorHostConfiguration
      }
    | {
        readonly holds: "one"
        readonly definition: ExecutorOneSessionHost<unknown>
        readonly configuration: ExecutorConfiguration
        readonly claimed: ClaimedPorts
        readonly admitted: ReadonlyArray<ProcessorHarnessModelEndpointAdapterReference>
      }
}

const hostLayer = Layer.mergeAll(
  NodeCrypto.layer,
  BunFileSystem.layer,
  BunPath.layer,
)

function hostPlace(input: {
  readonly instanceDir: string
  readonly executorId: string
  readonly key: string
  readonly sessionFolder: string | undefined
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const hostId = `host:${yield* crypto.randomUUIDv4}`
    if (input.sessionFolder !== undefined)
      return { folder: input.sessionFolder, hostId }
    const path = yield* Path.Path
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(input.key),
    )
    const folder = path.join(
      input.instanceDir,
      "hosts",
      `${input.executorId}-${Hex.encode(digest).slice(0, 24)}`,
    )
    yield* (yield* FileSystem.FileSystem).makeDirectory(folder, {
      recursive: true,
      mode: 0o700,
    })
    return { folder, hostId }
  }).pipe(Effect.provide(hostLayer), Effect.runPromise)
}

function noHost(executor: ExecutorDefinition) {
  return new ExecutorRefusal({
    code: "no_host",
    message: `${executor.name} has no instance folder to keep its harness process in.`,
  })
}

function unclaimed(executor: ExecutorDefinition) {
  return new ExecutorRefusal({
    code: "host_unclaimed",
    message: `This ${executor.name} process belongs to no session yet, so it refuses every call until a session takes it.`,
  })
}

function portsBoundAtClaim(input: {
  readonly executor: ExecutorDefinition
  readonly host: ExecutorHostPorts
  readonly endpoints: ModelTransportEndpointScope
  readonly route: ExecutorConfiguration["route"]
  readonly tools: ExecutorConfiguration["tools"]
  readonly admitted: ReadonlyArray<ProcessorHarnessModelEndpointAdapterReference>
  readonly claimed: ClaimedPorts
}): ExecutorPorts {
  const session = () => {
    const ports = input.claimed.ports
    if (ports === undefined) throw unclaimed(input.executor)
    return ports
  }
  const model = (): ProcessorHarnessModelTransportRuntime => {
    const found = session().model
    if (found === undefined)
      throw new ExecutorRefusal({
        code: "no_model",
        message: `The session that took this ${input.executor.name} process has no model route.`,
      })
    return found
  }
  const route = input.route
  const transport: ProcessorModelTransportRuntime | undefined = route && {
    route,
    open: async (opened, onEvent, options) =>
      model().open(opened, onEvent, options),
    send: async (sent) => model().send(sent),
    halfClose: async (streamId) => model().halfClose(streamId),
    close: async (closed) => model().close(closed),
    beginModelTurn: () => model().beginModelTurn(),
    recordModelUsage: (usage) => model().recordModelUsage(usage),
  }
  const callTool: ExecutorPorts["callTool"] = async (call) =>
    session().callTool(call)
  return {
    log: input.host.log,
    runtimePacks: input.host.runtimePacks,
    serveLocalHttp: input.host.serveLocalHttp,
    outerMcp: makeOuterMcp({
      tools: input.tools,
      callTool,
      serveLocal: input.endpoints.serveLocal,
    }),
    callTool,
    shownToolResult: async (result) => session().shownToolResult(result),
    authorizeNativeTool: async (request) =>
      session().authorizeNativeTool(request),
    recordNativeToolResult: async (request) =>
      session().recordNativeToolResult(request),
    hookNativeToolResult: async (request) =>
      session().hookNativeToolResult(request),
    requestInput: async (request) => session().requestInput(request),
    requestTurn: async (request) =>
      (await session().requestTurn?.(request)) ?? false,
    places: {
      call: async (request, options) => {
        const places = session().places
        if (places === undefined)
          return {
            ok: false,
            code: "refused",
            message: `The session that took this ${input.executor.name} process reaches no other environment, so nothing ran.`,
          }
        return await places.call(request, options)
      },
    },
    ...(transport === undefined
      ? {}
      : {
          model: {
            ...transport,
            serveHttp: (endpoint) =>
              input.endpoints.serveHttp(
                transport,
                endpoint,
                input.executor.modelEndpointAdapters ?? [],
                input.admitted,
              ),
          },
        }),
  }
}

const withManagedEnvironment = (
  key: string,
  environment: SandboxRunInput["harnessEnvironment"],
) =>
  environment === undefined || environment.length === 0
    ? key
    : `${key}|${JSON.stringify(environment)}`

export function makeExecutorHosts(deps: {
  readonly callRuntimePack: RunnerChannelApi["callRuntimePack"]
  readonly log: (message: string) => void
  readonly spareEnded: (spare: string) => void
  readonly inTurn: (sessionId: string) => boolean
}) {
  const entries = new Set<HostEntry>()
  const heldHostPorts = new Set<number>()

  const stop = (entry: HostEntry) => {
    entries.delete(entry)
    entry.ended = true
    return entry.started
      .then((host) => entry.definition.stop(host))
      .catch((cause) =>
        deps.log(
          `Harness host ${entry.executor.id} did not stop cleanly: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      )
      .finally(entry.endpoints.close)
  }

  const releaseHostPort = (entry: HostEntry, port: number) => {
    if (!entry.heldPorts.delete(port)) return
    heldHostPorts.delete(port)
  }

  const releaseHostPorts = (entry: HostEntry) => {
    for (const port of entry.heldPorts) releaseHostPort(entry, port)
  }

  const replacedBetweenTurns = (
    claimer: HostEntry,
    offered: ReadonlyArray<number>,
  ) =>
    [...entries].find(
      (candidate) =>
        candidate !== claimer &&
        candidate.stale &&
        offered.some((port) => candidate.heldPorts.has(port)) &&
        ![...candidate.sessions].some(deps.inTurn),
    )

  const claimHostPort = async (
    claimer: HostEntry,
    offered: ReadonlyArray<number>,
  ): Promise<number> => {
    if (claimer.ended)
      throw new Error(
        `Harness host ${claimer.executor.id} ended before it claimed a loopback port.`,
      )
    const free = offered.find((candidate) => !heldHostPorts.has(candidate))
    if (free !== undefined) {
      heldHostPorts.add(free)
      claimer.heldPorts.add(free)
      return free
    }
    const yielding = replacedBetweenTurns(claimer, offered)
    if (yielding === undefined)
      throw new Error(
        "Every loopback port this runner keeps for its harness hosts is held by a host that is in use.",
      )
    deps.log(
      `Harness host ${yielding.executor.id} was replaced and is between turns, so it ends and its loopback port goes to the host a session asked for.`,
    )
    await stop(yielding)
    releaseHostPorts(yielding)
    return claimHostPort(claimer, offered)
  }

  const retireOthers = (kept: HostEntry) => {
    for (const entry of entries) {
      if (entry === kept || entry.executor.id !== kept.executor.id) continue
      entry.stale = true
      if (entry.sessions.size === 0) void stop(entry)
    }
  }

  const start = (input: HostLaunch) => {
    const endpoints = makeModelTransportEndpointScope(
      undefined,
      input.localHttpPorts,
      input.hostLocalHttpPorts?.[0],
    )
    const claimable = input.hostLocalHttpPorts?.slice(1) ?? []
    const launched = input.host
    const sessionFolder =
      launched.holds === "one"
        ? launched.configuration.workspace.processorDir
        : undefined
    const started = hostPlace({
      instanceDir: input.instanceDir,
      executorId: input.executor.id,
      key: input.key,
      sessionFolder,
    }).then(({ folder, hostId }) => {
      entry.hostId = hostId
      const ports: ExecutorHostPorts = {
        log: deps.log,
        folder,
        serveLocalHttp: endpoints.serveLocal,
        ...(claimable.length === 0
          ? {}
          : {
              claimLocalHttpPort: async () => {
                const port = await claimHostPort(entry, claimable)
                return { port, release: () => releaseHostPort(entry, port) }
              },
            }),
        runtimePacks: makeHarnessRuntimePacks({
          binding: input.binding,
          managedEnvironment: input.managedEnvironment,
          attemptApiEnvironment: attemptApiEnvironmentOf(undefined),
          callRuntimePack: async (payload) =>
            decodeRunnerRpcResponseResult({
              method: "host.runtime_pack.call",
              result: await deps.callRuntimePack({
                ...payload,
                sessionId: input.sessionId,
                host: hostId,
              }),
            }),
        }),
      }
      return launched.holds === "many"
        ? launched.definition.start(launched.configuration, ports)
        : launched.definition.start(
            launched.configuration,
            portsBoundAtClaim({
              executor: input.executor,
              host: ports,
              endpoints,
              route: launched.configuration.route,
              tools: launched.configuration.tools,
              admitted: launched.admitted,
              claimed: launched.claimed,
            }),
          )
    })
    const claimed = launched.holds === "one" ? launched.claimed : undefined
    const entry: HostEntry = {
      executor: input.executor,
      definition: launched.definition,
      key: input.key,
      folder: sessionFolder,
      started,
      endpoints,
      sessions: new Set(),
      heldPorts: new Set(),
      bind:
        claimed === undefined
          ? undefined
          : (ports) => {
              claimed.ports ??= ports
            },
      hostId: undefined,
      spare: input.spare,
      stale: false,
      ended: false,
    }
    entries.add(entry)
    void started
      .then(
        (host) =>
          launched.definition.ended(host).then(async (reason) => {
            deps.log(`Harness host ${input.executor.id} ended: ${reason}`)
            if (entry.ended) return
            entry.ended = true
            await launched.definition
              .stop(host)
              .catch((cause: unknown) =>
                deps.log(
                  `Harness host ${input.executor.id} ended on its own and did not let go of everything it held: ${cause instanceof Error ? cause.message : String(cause)}`,
                ),
              )
          }),
        (cause: unknown) =>
          deps.log(
            `Harness host ${input.executor.id} could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
      )
      .finally(() => {
        releaseHostPorts(entry)
        entry.ended = true
        entries.delete(entry)
        if (entry.spare !== undefined) deps.spareEnded(entry.spare)
        if (entry.hostId !== undefined)
          void deps
            .callRuntimePack({
              sessionId: input.sessionId,
              host: entry.hostId,
              requestId: `host-release:${entry.hostId}`,
              operation: "release",
              request: {},
            })
            .catch((cause: unknown) =>
              deps.log(
                `Harness host ${input.executor.id} could not release its runtime packs: ${cause instanceof Error ? cause.message : String(cause)}`,
              ),
            )
        return endpoints.close()
      })
    return entry
  }

  const join = async (input: {
    readonly executor: ExecutorDefinition
    readonly sessionId: string
    readonly configuration: ExecutorHostConfiguration
    readonly runtimePacks: ProcessorHarnessRuntimePacks
    readonly binding: SandboxRunInput["runtimePackBinding"]
    readonly managedEnvironment: SandboxRunInput["harnessEnvironment"]
    readonly instanceDir: string | undefined
    readonly hostLocalHttpPorts: ReadonlyArray<number> | undefined
  }) => {
    const definition = input.executor.host
    const instanceDir = input.instanceDir
    if (definition?.holds !== "many" || instanceDir === undefined)
      throw noHost(input.executor)
    const key = withManagedEnvironment(
      await definition.key(input.configuration, input.runtimePacks),
      input.managedEnvironment,
    )
    const entry =
      [...entries].find(
        (candidate) =>
          candidate.executor === input.executor &&
          candidate.key === key &&
          !candidate.ended,
      ) ??
      start({
        executor: input.executor,
        key,
        sessionId: input.sessionId,
        binding: input.binding,
        managedEnvironment: input.managedEnvironment,
        instanceDir,
        spare: undefined,
        localHttpPorts: undefined,
        hostLocalHttpPorts: input.hostLocalHttpPorts,
        host: {
          holds: "many",
          definition,
          configuration: input.configuration,
        },
      })
    entry.stale = false
    entry.sessions.add(input.sessionId)
    retireOthers(entry)
    return entry.started.catch((cause: unknown) => {
      entry.sessions.delete(input.sessionId)
      throw cause
    })
  }

  const take = async (input: {
    readonly executor: ExecutorDefinition
    readonly sessionId: string
    readonly configuration: ExecutorConfiguration
    readonly ports: ExecutorPorts
    readonly managedEnvironment: SandboxRunInput["harnessEnvironment"]
  }) => {
    const definition = input.executor.host
    if (definition?.holds !== "one") return undefined
    const key = withManagedEnvironment(
      await definition.key(input.configuration, input.ports.runtimePacks),
      input.managedEnvironment,
    )
    const parked = [...entries].filter(
      (entry) =>
        entry.executor === input.executor &&
        entry.spare !== undefined &&
        !entry.ended,
    )
    const taken = parked.find((entry) => entry.key === key)
    for (const entry of parked)
      if (
        entry !== taken &&
        entry.folder === input.configuration.workspace.processorDir
      )
        void stop(entry)
    if (taken === undefined) return undefined
    taken.spare = undefined
    taken.bind?.(input.ports)
    taken.sessions.add(input.sessionId)
    return taken.started.catch((cause: unknown) => {
      taken.sessions.delete(input.sessionId)
      void stop(taken)
      throw cause
    })
  }

  const park = async (input: {
    readonly executor: ExecutorDefinition
    readonly spare: string
    readonly sessionId: string
    readonly configuration: ExecutorConfiguration
    readonly runtimePacks: ProcessorHarnessRuntimePacks
    readonly binding: SandboxRunInput["runtimePackBinding"]
    readonly managedEnvironment: SandboxRunInput["harnessEnvironment"]
    readonly instanceDir: string | undefined
    readonly localHttpPorts: ReadonlyArray<number> | undefined
    readonly hostLocalHttpPorts: ReadonlyArray<number> | undefined
    readonly admitted: ReadonlyArray<ProcessorHarnessModelEndpointAdapterReference>
  }) => {
    const definition = input.executor.host
    const instanceDir = input.instanceDir
    if (definition?.holds !== "one" || instanceDir === undefined)
      throw noHost(input.executor)
    const key = withManagedEnvironment(
      await definition.key(input.configuration, input.runtimePacks),
      input.managedEnvironment,
    )
    const claimed: ClaimedPorts = { ports: undefined }
    const entry = start({
      executor: input.executor,
      key,
      sessionId: input.sessionId,
      binding: input.binding,
      managedEnvironment: input.managedEnvironment,
      instanceDir,
      spare: input.spare,
      localHttpPorts: input.localHttpPorts,
      hostLocalHttpPorts: input.hostLocalHttpPorts?.slice(0, 1),
      host: {
        holds: "one",
        definition,
        configuration: input.configuration,
        claimed,
        admitted: input.admitted,
      },
    })
    await entry.started.catch(async (cause: unknown) => {
      await stop(entry)
      throw cause
    })
  }

  const drop = (spare: string) =>
    Promise.allSettled(
      [...entries]
        .filter((entry) => entry.spare === spare)
        .map((entry) => {
          entry.spare = undefined
          return stop(entry)
        }),
    )

  const leave = (sessionId: string) => {
    for (const entry of entries) {
      if (!entry.sessions.delete(sessionId)) continue
      if (
        entry.definition.holds === "one" ||
        (entry.sessions.size === 0 && entry.stale)
      )
        void stop(entry)
    }
  }

  const unhost = (hostId: string) =>
    Promise.allSettled(
      [...entries].filter((entry) => entry.hostId === hostId).map(stop),
    )

  return {
    join,
    take,
    park,
    drop,
    leave,
    unhost,
    close: () => Promise.allSettled([...entries].map(stop)),
  }
}

export type ExecutorHosts = ReturnType<typeof makeExecutorHosts>
