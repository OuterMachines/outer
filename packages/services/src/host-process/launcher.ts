import {
  hostProcessFingerprint,
  terminateObservedLocalProcess,
  type LocalProcessBirthObserver,
  type LocalProcessRecoveryHandle,
  LocalProcessRecoveryHandle as LocalProcessRecoveryHandleSchema,
  type signalLocalProcess,
  HOST_PROCESS_KIND,
} from "#services/host-process/process-identity"
import type {
  HostExecCommandRules,
  HostExecLaunch,
  HostExecOutput,
  HostExecRelay,
  HostExecServer,
  HostExecServers,
} from "#services/host-process/exec-server"
import {
  hostKeptToolServer,
  hostProcess,
  hostReadOnlyProcess,
  withProcessToolsEnvironment,
} from "#services/host-process/read-only"
import type {
  HostSandboxRules,
  HostSandboxUnavailable,
  OwnMcpServerGrants,
  SandboxPrefix,
} from "#services/host-process/sandbox"
import type { ExecutionHostProviderRef } from "@outer/gate/contracts/execution-host"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { EnvironmentDigest } from "@outer/gate/contracts/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  PlaceError,
  type PlaceFrame,
  type PlacePoolPreparationInput,
  type PlacePreparationInput,
  type PlaceProfile,
  type PlaceProviderApi,
  type PlaceReach,
  type PlaceResource,
  environmentDigestOf,
  placeError,
} from "#services/place/service"
import type {
  RuntimeExecutableApi,
  RuntimeExecutableInternalSpawnOptions,
} from "#services/runtime-executable/service"
import type { RuntimeExecutableInternalMode } from "#services/runtime-executable/types"
import {
  Effect,
  Exit,
  Predicate,
  Queue,
  Ref,
  Schema,
  Scope,
  type Types,
} from "effect"
import {
  heldByLocalPlaces,
  unlessStoppingSilently,
} from "#services/host-process/local-places"

export type HostProcessFolderSandbox = {
  readonly jobRenderMinor?: number
  readonly taskFolder: string
  readonly laidOutFolders?: ReadonlyArray<string>
  readonly laidOutBelow?: HostSandboxRules["laidOutBelow"]
  readonly readViews: ReadonlyArray<string>
  readonly unwritableNamesBelow?: HostSandboxRules["unwritableNamesBelow"]
  readonly sharedWritePaths: ReadonlyArray<string>
  readonly readOnly?: HostSandboxRules["readOnly"]
  readonly unlistedFolders?: ReadonlyArray<string>
}

export type HostProcessLaunchConfinement = {
  readonly readPaths: ReadonlyArray<string>
  readonly mcpServerReadPaths: ReadonlyArray<string>
  readonly writePaths: ReadonlyArray<string>
  readonly executablePaths: ReadonlyArray<string>
  readonly modelEndpointPort: number | null
  readonly localHttpPorts?: ReadonlyArray<number>
  readonly outboundEndpoints: ReadonlyArray<{
    readonly address: string
    readonly port: number
  }>
  readonly socketPaths: ReadonlyArray<string>
  readonly networkDenied: boolean
}

export type HostProcessLaunchWrapper = (input: {
  readonly profile: PlaceProfile
  readonly sandbox: HostProcessFolderSandbox
  readonly confinement: HostProcessLaunchConfinement
  readonly execServer: HostExecServer
}) => Effect.Effect<
  | (SandboxPrefix & {
      readonly commandRules?: HostExecCommandRules
      readonly mcpServer: {
        readonly command: string
        readonly args: ReadonlyArray<string>
      }
      readonly ownMcpServer?: (
        grants: OwnMcpServerGrants,
      ) => Effect.Effect<SandboxPrefix, HostSandboxUnavailable>
      readonly readOnly?: SandboxPrefix
      readonly hostsCommands?: boolean
      readonly leavesSandbox?: boolean
      readonly reach?: PlaceReach
    })
  | null,
  PlaceError,
  Scope.Scope
>

export type HostProcessPlacePayload = {
  readonly kind: "runtime_executable_internal"
  readonly mode: RuntimeExecutableInternalMode
  readonly options: RuntimeExecutableInternalSpawnOptions
  readonly allowedReadPaths: ReadonlyArray<string>
  readonly allowedWritePaths: ReadonlyArray<string>
  readonly allowedExecutablePaths: ReadonlyArray<string>
  readonly mcpServerReadPaths?: ReadonlyArray<string>
  readonly allowLoopbackNetwork?: boolean
  readonly modelEndpointPort?: number
  readonly localHttpPorts?: ReadonlyArray<number>
  readonly allowedOutboundEndpoints?: ReadonlyArray<{
    readonly address: string
    readonly port: number
  }>
  readonly folderSandbox?: HostProcessFolderSandbox
  readonly runtimePackStore: string
  readonly relays?: ReadonlyArray<HostExecRelay>
}

export type HostProcessPlaceValue = {
  readonly processId: number
  readonly execServerProcessId: number
  readonly scope: Scope.Closeable
  readonly payload: HostProcessPlacePayload
}

export const HostProcessPlacePayloadSchema =
  Schema.declare<HostProcessPlacePayload>(
    (payload): payload is HostProcessPlacePayload =>
      Predicate.hasProperty(payload, "kind") &&
      payload.kind === "runtime_executable_internal" &&
      Predicate.hasProperty(payload, "runtimePackStore") &&
      Predicate.isString(payload.runtimePackStore) &&
      payload.runtimePackStore.startsWith("/"),
    { identifier: "HostProcessPlacePayload" },
  )

const decodeHostProcessPlacePayload = Schema.decodeUnknownEffect(
  HostProcessPlacePayloadSchema,
)

export const HostProcessExitSchema = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Number),
  exitSignal: Schema.optional(Schema.String),
})
export type HostProcessExit = typeof HostProcessExitSchema.Type

export function hostProcessProviderRef(input: {
  readonly providerId: string
  readonly pluginDigest: string
  readonly runtimeExecutable: Pick<RuntimeExecutableApi, "identity">
  readonly computer: ComputerIdentityRef
}) {
  return hostProcessFingerprint({
    providerId: input.providerId,
    pluginDigest: input.pluginDigest,
    runtimeIdentity: input.runtimeExecutable.identity,
  }).pipe(
    Effect.map(
      (providerFingerprint): ExecutionHostProviderRef => ({
        providerId: input.providerId,
        providerFingerprint,
        locus: { computer: input.computer },
      }),
    ),
  )
}

export function hostProcessEnvironmentDigest(input: {
  readonly provider: ExecutionHostProviderRef
  readonly profile: Pick<PlaceProfile, "profileFingerprint">
}) {
  return environmentDigestOf({
    provider: input.provider.providerFingerprint,
    profile: input.profile.profileFingerprint,
  })
}

function hostProcessValidatorFingerprint(provider: ExecutionHostProviderRef) {
  return hostProcessFingerprint({
    provider: provider.providerFingerprint,
    validator: "outer.host-process.validator.v1",
  })
}

export function recoverPreparedHostProcess(input: {
  readonly provider: ExecutionHostProviderRef
  readonly preparation: PlacePreparationInput
  readonly recoveryHandle: unknown
  readonly observeProcessBirth?: LocalProcessBirthObserver
  readonly signalProcess?: typeof signalLocalProcess
}) {
  return Effect.gen(function* () {
    const handle = yield* Schema.decodeUnknownEffect(
      LocalProcessRecoveryHandleSchema,
    )(input.recoveryHandle)
    if (
      input.preparation.provider.providerId !== input.provider.providerId ||
      canonicalJson(input.preparation.provider.locus) !==
        canonicalJson(input.provider.locus) ||
      handle.launchFingerprint !==
        (yield* hostProcessFingerprint(input.preparation))
    )
      return yield* placeError({
        code: "validation_failed",
        message:
          "Prepared host-process recovery refused another place's identity.",
      })
    const held = yield* heldByLocalPlaces({
      processId: handle.processId,
      birthIdentity: handle.birthIdentity,
    })
    if (!held)
      yield* terminateObservedLocalProcess({
        processId: handle.processId,
        birthIdentity: handle.birthIdentity,
        observeBirth: input.observeProcessBirth,
        signal: input.signalProcess,
      })
    return yield* Effect.void
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PlaceError
        ? cause
        : placeError({
            code: "validation_failed",
            message: "Prepared host-process recovery evidence is invalid.",
            cause,
          }),
    ),
  )
}

export function prepareHostProcess(input: {
  readonly preparation: PlacePreparationInput | PlacePoolPreparationInput
  readonly payload: HostProcessPlacePayload
  readonly profile: PlaceProfile
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "internalSpawnSpec" | "confinementReadPaths"
  >
  readonly execServers: HostExecServers["Service"]
  readonly wrapLaunch?: HostProcessLaunchWrapper
  readonly now: () => string
}) {
  return Effect.gen(function* () {
    const authority = input.payload.options.admission.authority
    const preparation = input.preparation
    if (
      (authority.kind !== "processor-session" &&
        authority.kind !== "processor-pool-slot") ||
      ("slotId" in preparation
        ? authority.kind !== "processor-pool-slot" ||
          authority.slotId !== preparation.slotId ||
          authority.identity !== preparation.identity ||
          (input.payload.allowedOutboundEndpoints ?? []).length > 1
        : authority.kind !== "processor-session" ||
          authority.taskId !== preparation.taskId) ||
      authority.spaceId !== input.preparation.spaceId ||
      JSON.stringify(authority.ownerPrincipal) !==
        JSON.stringify(input.preparation.ownerPrincipal) ||
      input.profile.profileId !== input.preparation.profileId ||
      input.profile.profileFingerprint !==
        input.preparation.profileFingerprint ||
      !["unconfined", "kernel_confined"].includes(
        input.profile.confinementClass,
      ) ||
      (input.profile.confinementClass === "kernel_confined" &&
        (input.payload.options.environmentProjection.projectionClass !==
          "isolated_cell" ||
          input.payload.allowedWritePaths.length === 0)) ||
      input.preparation.expiresAtEpochMs <= Date.parse(input.now())
    )
      return yield* placeError({
        code: "policy_refused",
        message:
          "Host-process preparation does not match its selected Task place.",
      })
    return yield* openHostProcessTransport({
      ...input,
      environmentDigest: yield* hostProcessEnvironmentDigest({
        provider: preparation.provider,
        profile: input.profile,
      }),
      launchFingerprint: yield* hostProcessFingerprint(input.preparation),
    })
  })
}

function processToolsOf(server: HostExecServer) {
  return server.processTools === undefined
    ? []
    : [server.processTools, server.executablePath]
}

function hostProcessConfinement(input: {
  readonly payload: HostProcessPlacePayload
  readonly profile: PlaceProfile
  readonly runtimeExecutable: Pick<RuntimeExecutableApi, "confinementReadPaths">
  readonly wrapLaunch?: HostProcessLaunchWrapper
  readonly execServer: HostExecServer
}) {
  return Effect.gen(function* () {
    const payload = input.payload
    const wrapped = yield* wrappedLaunch({
      wrapLaunch: input.wrapLaunch,
      profile: input.profile,
      sandbox: payload.folderSandbox,
      execServer: input.execServer,
      confinement: {
        readPaths: [
          ...payload.allowedReadPaths,
          ...(input.runtimeExecutable.confinementReadPaths ?? []),
        ],
        mcpServerReadPaths: [
          ...(payload.mcpServerReadPaths ?? []),
          ...(input.runtimeExecutable.confinementReadPaths ?? []),
          ...processToolsOf(input.execServer),
        ],
        writePaths: payload.allowedWritePaths,
        executablePaths: [
          ...(payload.allowedExecutablePaths ?? []),
          input.execServer.executablePath,
          ...processToolsOf(input.execServer),
        ],
        modelEndpointPort: payload.modelEndpointPort ?? null,
        localHttpPorts: payload.localHttpPorts,
        outboundEndpoints: payload.allowedOutboundEndpoints ?? [],
        socketPaths: [],
        networkDenied: input.profile.claims.network.direct === "denied",
      },
    })
    if (wrapped !== undefined) return wrapped
    if (input.profile.confinementClass !== "kernel_confined") return undefined
    return {
      kind: "darwin_profile" as const,
      allowedReadPaths: payload.allowedReadPaths,
      allowedWritePaths: payload.allowedWritePaths,
      allowedExecutablePaths: payload.allowedExecutablePaths ?? [],
      network:
        input.profile.claims.network.direct === "denied"
          ? ("deny" as const)
          : ("allow" as const),
      allowedOutboundEndpoints: payload.allowedOutboundEndpoints ?? [],
      loopbackNetwork: payload.allowLoopbackNetwork
        ? ("allow" as const)
        : ("deny" as const),
      modelEndpointPort: payload.modelEndpointPort,
      localHttpPorts: payload.localHttpPorts,
      childProcesses:
        (payload.allowedExecutablePaths?.length ?? 0) > 0
          ? ("allow" as const)
          : ("deny" as const),
      allowedUnixSocketPaths: [],
    }
  })
}

function openHostProcessTransport(input: {
  readonly preparation: PlacePreparationInput | PlacePoolPreparationInput
  readonly payload: HostProcessPlacePayload
  readonly profile: PlaceProfile
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "internalSpawnSpec" | "confinementReadPaths"
  >
  readonly execServers: HostExecServers["Service"]
  readonly wrapLaunch?: HostProcessLaunchWrapper
  readonly now: () => string
  readonly environmentDigest: EnvironmentDigest
  readonly launchFingerprint: `sha256:${string}`
}) {
  return Effect.gen(function* () {
    const processScope = yield* Scope.make()
    const opened = yield* Effect.gen(function* () {
      const server = yield* "slotId" in input.preparation
        ? input.execServers.openFor({ key: input.preparation.slotId })
        : input.execServers.open
      for (const relay of input.payload.relays ?? []) {
        if (server.relay === undefined)
          return yield* placeError({
            code: "launch_failed",
            message:
              "This place's exec server cannot listen for its commands' network.",
          })
        yield* server.relay(relay)
      }
      const confined = yield* hostProcessConfinement({
        ...input,
        execServer: server,
      })
      const commandRules =
        confined?.kind === "wrapped" ? confined.commandRules : undefined
      const packStore = input.payload.runtimePackStore
      const mcpServers =
        input.profile.confinementClass === "unconfined"
          ? { boundary: [], packStore }
          : confined?.kind === "wrapped"
            ? {
                boundary: [
                  confined.mcpServer.command,
                  ...confined.mcpServer.args,
                ],
                packStore,
              }
            : undefined
      const confinement =
        confined?.kind === "wrapped"
          ? {
              kind: confined.kind,
              command: confined.command,
              args: confined.args,
            }
          : confined
      const options =
        confinement === undefined
          ? input.payload.options
          : { ...input.payload.options, confinement }
      const launch = yield* input.runtimeExecutable
        .internalSpawnSpec(input.payload.mode, options)
        .pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "launch_failed",
              message: `The runner's launch could not be prepared: ${cause.message}`,
              cause,
            }),
          ),
        )
      if (launch.cwd === undefined)
        return yield* placeError({
          code: "launch_failed",
          message: "The runner's launch names no working folder.",
        })
      const runnerLaunch: Types.Mutable<HostExecLaunch> = {
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        env:
          confined?.kind === "wrapped"
            ? withProcessToolsEnvironment(server.processTools, launch.env)
            : launch.env,
        admission: launch.admission,
        role: "runner",
      }
      if (commandRules !== undefined) runnerLaunch.commandRules = commandRules
      if (mcpServers !== undefined) runnerLaunch.mcpServers = mcpServers
      const runner = yield* server.spawn(runnerLaunch)
      const ownMcpServer =
        input.profile.confinementClass === "unconfined"
          ? () => Effect.succeed<ReadonlyArray<string>>([])
          : confined?.kind === "wrapped"
            ? (grants: OwnMcpServerGrants) =>
                (confined.ownMcpServer === undefined
                  ? Effect.succeed(confined.mcpServer)
                  : confined.ownMcpServer(grants)
                ).pipe(
                  Effect.map((prefix) => [prefix.command, ...prefix.args]),
                  Effect.mapError((cause) =>
                    placeError({
                      code: "launch_failed",
                      message: cause.message,
                      cause,
                    }),
                  ),
                )
            : undefined
      return {
        options,
        server,
        runner,
        mcpServers:
          ownMcpServer === undefined
            ? undefined
            : { boundary: ownMcpServer, packStore },
        readOnly: confined?.kind === "wrapped" ? confined.readOnly : undefined,
        reach: confined?.kind === "wrapped" ? confined.reach : undefined,
        processPrefix:
          confined?.kind === "wrapped"
            ? confined
            : confined === undefined &&
                input.profile.confinementClass === "unconfined"
              ? null
              : undefined,
      }
    }).pipe(
      Scope.provide(processScope),
      Effect.onError(() => Scope.close(processScope, Exit.void)),
    )
    const { server, runner } = opened
    const status = yield* Ref.make<"ready" | "stopping" | "stopped" | "failed">(
      "ready",
    )
    const outbound = yield* Queue.unbounded<PlaceFrame, PlaceError>()
    let sequence = 0
    const endChannel = (exit: HostProcessExit) =>
      Effect.gen(function* () {
        yield* Queue.offer(outbound, {
          streamId: "lifecycle",
          sequence: sequence++,
          kind: "end" as const,
          payload: new TextEncoder().encode(JSON.stringify(exit)),
        })
        yield* Queue.fail(
          outbound,
          placeError({
            code: "transport_failed",
            message:
              exit.exitSignal === undefined
                ? `Local execution-cell process exited with code ${exit.exitCode}.`
                : `Local execution-cell process was stopped by ${exit.exitSignal}.`,
          }),
        )
        yield* Ref.set(status, "stopped")
      })
    const relay = (output: HostExecOutput): Effect.Effect<boolean> =>
      output.kind === "exit"
        ? endChannel(
            output.exitSignal === undefined
              ? { exitCode: output.exitCode }
              : { exitCode: output.exitCode, exitSignal: output.exitSignal },
          ).pipe(Effect.as(false))
        : Queue.offer(outbound, {
            streamId: output.kind,
            sequence: sequence++,
            kind: "data" as const,
            payload: output.payload,
          }).pipe(Effect.as(true))
    yield* Effect.gen(function* () {
      while (yield* runner.output.pipe(Effect.flatMap(relay))) {
        continue
      }
    }).pipe(
      Effect.catch((error) =>
        Ref.get(status).pipe(
          Effect.flatMap((current) =>
            current === "ready"
              ? Queue.fail(outbound, error).pipe(
                  Effect.andThen(Ref.set(status, "failed")),
                )
              : Effect.void,
          ),
        ),
      ),
      Effect.forkIn(processScope),
    )
    const recoveryHandle = {
      kind: HOST_PROCESS_KIND,
      processId: server.processId,
      birthIdentity: server.birthIdentity,
      launchFingerprint: input.launchFingerprint,
    } satisfies LocalProcessRecoveryHandle
    const shutdown = (reason: PlaceError) =>
      Effect.gen(function* () {
        yield* Ref.set(status, "stopping")
        yield* unlessStoppingSilently(
          runner.stop.pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () => Effect.void,
            }),
            Effect.ignore,
          ),
        )
        yield* Scope.close(processScope, Exit.fail(reason))
        yield* Ref.set(status, "stopped")
      })
    const processes =
      opened.processPrefix === undefined
        ? undefined
        : hostProcess(
            server,
            opened.processPrefix,
            opened.mcpServers,
            opened.processPrefix?.hostsCommands === true
              ? processScope
              : undefined,
            leavesSandbox(opened.processPrefix),
          )
    const resource: Types.Mutable<
      Omit<PlaceResource, "request"> & {
        readonly value: HostProcessPlaceValue
      }
    > = {
      recoveryHandle,
      channel: {
        send: (frame) =>
          frame.streamId === "stdin" && frame.kind === "data" && frame.payload
            ? runner.write(frame.payload)
            : Effect.fail(
                placeError({
                  code: "transport_failed",
                  message:
                    "Local execution-cell channel accepts only stdin data frames.",
                }),
              ),
        receive: Queue.take(outbound),
        close: shutdown,
      },
      receipt: null,
      environmentDigest: input.environmentDigest,
      value: {
        processId: runner.processId,
        execServerProcessId: server.processId,
        scope: processScope,
        payload: { ...input.payload, options: opened.options },
      } satisfies HostProcessPlaceValue,
      observe: Ref.get(status).pipe(
        Effect.map((current) => ({
          status: current,
          activeStreams: 0,
          lastHeartbeatAt: null,
        })),
      ),
      startReadOnlyProcess:
        opened.readOnly === undefined
          ? undefined
          : hostReadOnlyProcess(server, opened.readOnly),
      startProcess: processes?.start,
      keptToolServer:
        opened.processPrefix === undefined
          ? undefined
          : hostKeptToolServer(server),
      instanceId: server.instanceId,
      quietForMs: server.quietForMs,
      connectPort: server.connectPort,
      processRoot: server.processId,
      reach: opened.reach,
      processMounts: opened.processPrefix?.currentArgs?.pipe(
        Effect.map((args) => args.join("\u0000")),
      ),
      processTools:
        opened.processPrefix === undefined || opened.processPrefix === null
          ? undefined
          : server.processTools,
      sampleResources: runner.sample.pipe(
        Effect.map((sample) => ({
          processId: server.processId,
          rssBytes: sample.rssBytes,
          cpuTimeMs: sample.cpuTimeMs,
          processCount: null,
          openFileCount: null,
          sampledAt: input.now(),
        })),
      ),
      shutdown,
    }
    if (opened.processPrefix?.hostsCommands === true)
      resource.confinesCommands = true
    if (processes?.lookup) resource.lookupExecutable = processes.lookup
    if (processes?.render) resource.verifyJobRenderNode = processes.render
    if (processes?.prepare) resource.prepareCommands = processes.prepare
    if (
      opened.processPrefix !== undefined &&
      leavesSandbox(opened.processPrefix)
    )
      resource.leavesSandbox = true
    return resource
  })
}

function leavesSandbox(prefix: { readonly leavesSandbox?: boolean } | null) {
  return prefix === null || prefix.leavesSandbox === true
}

function wrappedLaunch(input: {
  readonly wrapLaunch: HostProcessLaunchWrapper | undefined
  readonly profile: PlaceProfile
  readonly sandbox: HostProcessFolderSandbox | undefined
  readonly confinement: HostProcessLaunchConfinement
  readonly execServer: HostExecServer
}) {
  return Effect.gen(function* () {
    if (input.wrapLaunch === undefined || input.sandbox === undefined)
      return undefined
    const wrapper = yield* input.wrapLaunch({
      profile: input.profile,
      sandbox: input.sandbox,
      confinement: input.confinement,
      execServer: input.execServer,
    })
    return wrapper === null
      ? undefined
      : { kind: "wrapped" as const, ...wrapper }
  })
}

export function hostProcessEnvironmentProvider(input: {
  readonly providerId: string
  readonly pluginDigest: string
  readonly trust: "built_in" | "verified_host_extension"
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "identity" | "internalSpawnSpec" | "confinementReadPaths"
  >
  readonly execServers: HostExecServers["Service"]
  readonly wrapLaunch?: HostProcessLaunchWrapper
  readonly computer: ComputerIdentityRef
  readonly profiles: Effect.Effect<ReadonlyArray<PlaceProfile>, PlaceError>
  readonly now?: () => string
}) {
  return Effect.gen(function* () {
    const provider = yield* hostProcessProviderRef(input)
    const validatorFingerprint =
      yield* hostProcessValidatorFingerprint(provider)
    const profiles = yield* input.profiles
    const now = input.now ?? (() => new Date().toISOString())
    return {
      capabilities: Effect.succeed({
        provider,
        trust: input.trust,
        validatorFingerprint,
        supportedCustodies: ["validator_constructed" as const],
        profiles,
        reportedAt: now(),
      }),
      releasePrepared: ({ preparation, recoveryHandle }) =>
        recoverPreparedHostProcess({ provider, preparation, recoveryHandle }),
      prepare: ({ preparation, payload }) =>
        Effect.gen(function* () {
          const profile = profiles.find(
            (candidate) =>
              candidate.profileId === preparation.profileId &&
              candidate.profileFingerprint === preparation.profileFingerprint,
          )
          if (
            profile === undefined ||
            JSON.stringify(preparation.provider) !== JSON.stringify(provider)
          )
            return yield* placeError({
              code: "profile_unavailable",
              message:
                "Host-process preparation names an unavailable provider or profile.",
            })
          const decoded = yield* decodeHostProcessPlacePayload(payload).pipe(
            Effect.mapError((cause) =>
              placeError({
                code: "launch_failed",
                message:
                  "Host-process preparation requires an internal runtime payload.",
                cause,
              }),
            ),
          )
          return yield* prepareHostProcess({
            preparation,
            payload: decoded,
            profile,
            runtimeExecutable: input.runtimeExecutable,
            execServers: input.execServers,
            wrapLaunch: input.wrapLaunch,
            now,
          })
        }),
    } satisfies PlaceProviderApi
  })
}
