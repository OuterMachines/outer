import { PLACE_RUNTIME_ENVIRONMENT } from "@outer/gate/contracts/vm-setup"
import { execRuntimeGuestLaunch } from "#exec-server/runtime-launch"
import type { ExecFolderDisks } from "#exec-server/place-copies"
import {
  placeErrorFromVisor,
  type PlaceDriverPrepared,
  type PlaceError,
  type PlaceExecEgress,
  type PlaceHostPreparation,
  type PlaceResourceSample,
} from "@outer/services/place"
import { Effect, Exit, Scope, type Types } from "effect"
import type {
  ExecEndpointAnswer,
  ExecEndpointDialer,
} from "@outermachines/visor/agent/endpoint"
import { makeExecPortRelay } from "@outermachines/visor/agent/ports"
import type { ExecServerFrame } from "@outermachines/visor/agent/socket-client"
import {
  type ExecServerAnswerWithin,
  type ExecServerAttachOptions,
  EXEC_SERVER_QUIET_HOLD_MS,
  EXEC_SERVER_QUIET_MS,
} from "@outermachines/visor/agent/socket-client"
import type { ExecProcessKeep } from "#exec-server/kept-process"
import {
  localExecEndpointQuietForMs,
  makeLocalExecEndpoint,
} from "#exec-server/local-endpoints"
import { placePortDial } from "#exec-server/place-ports"
import {
  execPlaceEgress,
  execSampleResources,
  makeExecTaskPlace,
  type ExecGuestLaunch,
  type ExecTaskPlaceCopying,
  type ExecTaskPlaceInput,
  type ExecTaskPlaceShare,
} from "#exec-server/task-place"

const ENDPOINT_GONE_RETRY_MS = 5_000

const endpointAttachOptions = (
  alive: Effect.Effect<boolean> | undefined,
  quietForMs: Effect.Effect<number> | undefined,
): ExecServerAttachOptions<PlaceError> | undefined => {
  const options: Types.Mutable<ExecServerAttachOptions<PlaceError>> = {}
  if (alive !== undefined)
    options.resumeWhileGone = { forMs: ENDPOINT_GONE_RETRY_MS, alive }
  if (quietForMs !== undefined)
    options.holdWhileQuiet = {
      forMs: EXEC_SERVER_QUIET_HOLD_MS,
      quiet: quietForMs.pipe(
        Effect.map((quietMs) => quietMs >= EXEC_SERVER_QUIET_MS),
      ),
    }
  return Object.keys(options).length === 0 ? undefined : options
}

export type EndpointTaskPlaceShared = {
  readonly shareId: string
  readonly workspacePathBindings?: ReadonlyArray<{
    readonly from: string
    readonly to: string
  }>
}

export type EndpointTaskPlaceInput = Pick<
  PlaceHostPreparation,
  | "preparation"
  | "place"
  | "artifact"
  | "runtimeAdmission"
  | "workspace"
  | "content"
> & {
  readonly preparationEgress?: PlaceExecEgress | undefined
  readonly prepared: PlaceDriverPrepared
  readonly reask: Effect.Effect<ExecEndpointAnswer, PlaceError>
  readonly gone: string
  readonly dialer?: ExecEndpointDialer<PlaceError> | undefined
  readonly close: Effect.Effect<void>
  readonly share?:
    | ((
        joining: Parameters<ExecTaskPlaceShare>[0],
      ) => Effect.Effect<EndpointTaskPlaceShared, PlaceError>)
    | undefined
  readonly unshare?: ((shareId: string) => Effect.Effect<void>) | undefined
  readonly sample?:
    | Effect.Effect<PlaceResourceSample | null, PlaceError>
    | undefined
  readonly copying?: ExecTaskPlaceCopying | undefined
  readonly initialFiles?: ExecTaskPlaceCopying | undefined
  readonly leaving?: Effect.Effect<void> | undefined
  readonly runtimeUpload?: true | undefined
  readonly alive?: Effect.Effect<boolean> | undefined
  readonly egressPortsHeld?: Set<number> | undefined
  readonly beforeTaskFiles?: Effect.Effect<void, PlaceError> | undefined
  readonly guestLaunch?: ExecGuestLaunch | undefined
  readonly readOnlyProcesses?: "none" | undefined
  readonly jobEnvironment?: true | undefined
  readonly workspaceSession?: string | undefined
  readonly reopensTaskFolders?: true | undefined
  readonly takesOverTaskFolders?: true | undefined
  readonly keepsTaskFolders?: true | undefined
  readonly workspaceTaskId?: string | undefined
  readonly keptToolServer?: ExecTaskPlaceInput["keptToolServer"]
  readonly beforeProcess?: ExecTaskPlaceInput["beforeProcess"]
  readonly instanceId?: string | undefined
  readonly answerWithin?: ExecServerAnswerWithin | undefined
  readonly keep?: ExecProcessKeep | undefined
  readonly folderDisks?: ExecFolderDisks | undefined
}

export const makeEndpointTaskPlace = (input: EndpointTaskPlaceInput) =>
  Effect.gen(function* () {
    const prepared = input.prepared
    const target = prepared.target
    const fence = target.fence
    const baseLaunch = execRuntimeGuestLaunch(target.guestPlatform)
    const runtimeEnvPrefix = `${PLACE_RUNTIME_ENVIRONMENT}=`
    const currentLaunch = input.guestLaunch ?? baseLaunch
    const guestLaunch: ExecGuestLaunch | undefined =
      target.runtimeRoot === undefined ||
      currentLaunch.environment.some((entry) =>
        entry.startsWith(runtimeEnvPrefix),
      )
        ? input.guestLaunch
        : {
            ...currentLaunch,
            environment: [
              ...currentLaunch.environment,
              `${runtimeEnvPrefix}${target.runtimeRoot.replace(/\/+$/u, "")}/${input.artifact.manifest.identity.sha256.slice("sha256:".length)}`,
            ],
          }
    const endpoint = yield* makeLocalExecEndpoint({
      endpoint: target.endpoint,
      reask: input.reask,
      gone: input.gone,
      dialer: input.dialer,
      answerWithin: input.answerWithin,
    })
    const exchange = (frame: ExecServerFrame) =>
      endpoint.exchange(frame).pipe(Effect.mapError(placeErrorFromVisor))
    const exchangeWorkspaceBatch = (frames: ReadonlyArray<ExecServerFrame>) =>
      endpoint.exchangeBatch(frames).pipe(Effect.mapError(placeErrorFromVisor))
    const egressScope = yield* Scope.make()
    const endEgress = Scope.close(egressScope, Exit.void)
    let portCommands = 0
    const ports = yield* makeExecPortRelay({
      fence,
      commandId: () =>
        Effect.sync(
          () => `${prepared.processId}:port:${String(++portCommands)}`,
        ),
      exchange,
    }).pipe(Scope.provide(egressScope))
    const runtimeHandOff = target.runtimeHandOff
    const runtimeProcessId = runtimeHandOff?.processId ?? prepared.processId
    const execSample = execSampleResources({
      processId: runtimeProcessId,
      fence,
      exchange,
    })
    const sample = input.sample
    const sampleResources =
      sample === undefined
        ? execSample
        : sample.pipe(
            Effect.flatMap((sampled) =>
              sampled === null ? execSample : Effect.succeed(sampled),
            ),
          )
    const shareId = prepared.shareId
    const unshare = input.unshare ?? (() => Effect.void)
    const driverShare = input.share
    const share: ExecTaskPlaceShare | undefined =
      driverShare === undefined
        ? undefined
        : (joining) =>
            driverShare(joining).pipe(
              Effect.map((attached) => ({
                workspacePathBindings: attached.workspacePathBindings ?? [],
                unshare: unshare(attached.shareId),
              })),
            )
    const preparationEgress = input.preparationEgress
    const alive = input.alive
    const physical: Types.Mutable<ExecTaskPlaceInput["physical"]> = {
      value: prepared.value,
      recoveryHandle: prepared.recoveryHandle,
      environmentDigest: prepared.environmentDigest,
      sampleResources,
      connectPort: placePortDial(ports.connect),
      startEgress: execPlaceEgress({ fence, scope: egressScope, exchange }),
    }
    if (prepared.placeStart !== undefined)
      physical.placeStart = prepared.placeStart
    if (input.instanceId !== undefined) physical.instanceId = input.instanceId
    const quietForMs = localExecEndpointQuietForMs(target.endpoint.path)
    if (quietForMs !== undefined) physical.quietForMs = quietForMs
    return yield* makeExecTaskPlace({
      preparation: input.preparation,
      place: input.place,
      artifact: input.artifact,
      runtimeAdmission: input.runtimeAdmission,
      workspace: input.workspace,
      content: input.content,
      fence,
      processId: prepared.processId,
      workspaceBase: target.workspaceBase,
      maxFrameBytes: target.maxFrameBytes,
      exchange,
      exchangeWorkspaceBatch,
      dial: endpoint.dial,
      guestPlatform: target.guestPlatform,
      spare: { runtime: runtimeHandOff },
      physical,
      close: endEgress.pipe(Effect.andThen(input.close)),
      beforeTaskFiles: input.beforeTaskFiles,
      runtimeUpload: input.runtimeUpload,
      egressWithRuntime:
        preparationEgress === undefined || shareId !== undefined
          ? undefined
          : { egress: preparationEgress, exchange },
      sharedHostFolder: prepared.sharedHostFolder,
      hostPathsShared:
        prepared.sharedHostFolder === undefined ? undefined : true,
      share,
      joined:
        shareId === undefined
          ? undefined
          : {
              execEgressPorts:
                input.egressPortsHeld ??
                new Set(prepared.execEgressPorts ?? []),
              unshare: endEgress.pipe(Effect.andThen(unshare(shareId))),
            },
      copying: input.copying,
      initialFiles: input.initialFiles,
      folderDisks: input.folderDisks,
      attachOptions: endpointAttachOptions(alive, quietForMs),
      leaving: input.leaving,
      guestLaunch,
      readOnlyProcesses: input.readOnlyProcesses,
      jobEnvironment: input.jobEnvironment,
      workspaceSession: input.workspaceSession,
      reopensTaskFolders: input.reopensTaskFolders,
      takesOverTaskFolders: input.takesOverTaskFolders,
      keepsTaskFolders: input.keepsTaskFolders,
      workspaceTaskId: input.workspaceTaskId,
      keptToolServer: input.keptToolServer,
      beforeProcess: input.beforeProcess,
      keep: input.keep,
    })
  })
