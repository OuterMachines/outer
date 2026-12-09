import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import {
  localPlacesStopSilently,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import {
  PlaceAttemptWorkspaceSchema,
  PlaceError,
  placeError,
  placeErrorFromVisor,
  type PlaceAttemptWorkspace,
  type PlaceExecEgress,
  type PlaceGuestPackCopy,
  type PlaceHostPreparation,
  type PlaceHostPrepared,
  type PlaceProcess,
  type PlaceProcessStart,
  type PlaceResource,
  type PlaceResourceSample,
} from "@outer/services/place"
import {
  Clock,
  Context,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Schema,
  Scope,
  type Types,
} from "effect"
import { VisorError } from "@outermachines/visor/shared/errors"
import { streamingHashLayer } from "@outermachines/visor/shared/streaming-hash"
import type { ExecServerGuestPlatform } from "#exec-server/guest-names"
import {
  type ExecProcessKeep,
  makeExecKeptProcess,
  makeExecPlaceProcess,
  makeExecPlaceReadOnlyProcess,
} from "#exec-server/kept-process"
import {
  execRuntimeGuestLaunch,
  execRuntimeSpawnAdmission,
} from "#exec-server/runtime-launch"
import {
  EXEC_PROCESS_MAX_INSTALL_CHUNK_BYTES,
  installExecArtifact,
  requireExecProcessResponse,
  type ExecProcessRequest,
} from "@outermachines/visor/agent/process"
import {
  requireExecWorkspaceResponse,
  type ExecWorkspaceRequest,
} from "@outermachines/visor/agent/workspace"
import { materializeExecWorkspaces } from "#exec-server/workspace-materialization"
import type { ExecWorkspaceExtractBatch } from "@outermachines/visor/agent/workspace"
import {
  retryAtExecCapacity,
  type ExecFenceMetadata,
} from "@outermachines/visor/agent/protocol"
import { makeTaskPlaceChannel } from "#exec-server/task-place-channel"
import {
  attachExecServerProcess,
  type ExecServerAttach,
  type ExecServerAttachOptions,
  type ExecServerDial,
} from "@outermachines/visor/agent/socket-client"
import {
  type ExecFolderDisks,
  makeExecPlaceCopies,
} from "#exec-server/place-copies"
import { makeExecWorkerLossReport } from "#exec-server/worker-loss"
import type { ExecSpareHandOff } from "#exec-server/spare"
import { adoptExecRuntime } from "@outermachines/visor/agent/spare"
import { makeExecWorkspaceTransfer } from "@outermachines/visor/agent/workspace-transfer"
import { makePlaceEgressStarter } from "#exec-server/egress-environment"
import {
  EXEC_EGRESS_PROXY_PORT,
  type ExecEgressRequest,
} from "@outermachines/visor/agent/egress"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outermachines/visor/agent/protocol"
import * as Crypto from "@outer/utils/crypto"

const refused = (message: string, cause?: unknown) =>
  placeError({ code: "validation_failed", message, cause })
const failed = (cause: unknown) =>
  cause instanceof PlaceError || cause instanceof VisorError
    ? placeErrorFromVisor(cause)
    : refused(cause instanceof Error ? cause.message : String(cause), cause)

type PathBinding = { readonly from: string; readonly to: string }

const PLACE_PROCESS_DEADLINE_MS = 86_400_000

export type ExecEgressExchange = (
  frame: ExecEgressRequest,
) => Effect.Effect<Schema.Json, PlaceError>

export type ExecTaskPlaceShare = (input: {
  readonly taskId: string
  readonly workspace: PlaceAttemptWorkspace
  readonly guestPackCopies?: ReadonlyArray<PlaceGuestPackCopy>
}) => Effect.Effect<
  {
    readonly workspacePathBindings?: ReadonlyArray<PathBinding>
    readonly unshare: Effect.Effect<void>
  },
  PlaceError
>

export type ExecTaskPlaceCopying = <A, E, R>(
  copy: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>

export type ExecTaskPlaceInput = Pick<
  PlaceHostPreparation,
  | "preparation"
  | "place"
  | "artifact"
  | "runtimeAdmission"
  | "workspace"
  | "content"
> & {
  readonly fence: ExecFenceMetadata
  readonly processId: string
  readonly workspaceBase: string
  readonly maxFrameBytes: number
  readonly exchange: (
    frame: ExecProcessRequest | ExecWorkspaceRequest,
  ) => Effect.Effect<Schema.Json, PlaceError>
  readonly exchangeWorkspaceBatch?: (
    frames: ReadonlyArray<ExecWorkspaceRequest>,
  ) => Effect.Effect<ReadonlyArray<Schema.Json>, PlaceError>
  readonly physical: Pick<
    PlaceResource,
    | "value"
    | "recoveryHandle"
    | "environmentDigest"
    | "placeStart"
    | "sampleResources"
    | "connectPort"
    | "instanceId"
    | "quietForMs"
    | "startEgress"
  >
  readonly close: Effect.Effect<void>
  readonly beforeTaskFiles?: Effect.Effect<void, PlaceError> | undefined
  readonly spare?: ExecSpareHandOff | undefined
  readonly dial: ExecServerDial<PlaceError>
  readonly guestPlatform?: ExecServerGuestPlatform | undefined
  readonly runtimeUpload?: true | undefined
  readonly egressWithRuntime?:
    | {
        readonly egress: PlaceExecEgress
        readonly exchange: ExecEgressExchange
      }
    | undefined
  readonly sharedHostFolder?: string | undefined
  readonly hostPathsShared?: true | undefined
  readonly share?: ExecTaskPlaceShare | undefined
  readonly joined?:
    | {
        readonly execEgressPorts: Set<number>
        readonly unshare: Effect.Effect<void>
      }
    | undefined
  readonly copying?: ExecTaskPlaceCopying | undefined
  readonly initialFiles?: ExecTaskPlaceCopying | undefined
  readonly folderDisks?: ExecFolderDisks | undefined
  readonly attachOptions?: ExecServerAttachOptions<PlaceError> | undefined
  readonly keep?: ExecProcessKeep | undefined
  readonly leaving?: Effect.Effect<void> | undefined
  readonly guestLaunch?: ExecGuestLaunch | undefined
  readonly readOnlyProcesses?: "none" | undefined
  readonly workspaceSession?: string | undefined
  readonly workspaceTaskId?: string | undefined
  readonly reopensTaskFolders?: true | undefined
  readonly takesOverTaskFolders?: true | undefined
  readonly keepsTaskFolders?: true | undefined
  readonly jobEnvironment?: true | undefined
  readonly keptToolServer?:
    | ((key: string) => Effect.Effect<Option.Option<string>>)
    | undefined
  readonly beforeProcess?:
    | ((start: PlaceProcessStart) => Effect.Effect<void, PlaceError>)
    | undefined
}

export type ExecGuestLaunch = {
  readonly environment: ReadonlyArray<string>
  readonly cwd: string
}

const withMounts = (
  workspace: PlaceAttemptWorkspace,
  mounts: PlaceAttemptWorkspace["hostBinding"]["mounts"],
): PlaceAttemptWorkspace => ({
  ...workspace,
  hostBinding: { ...workspace.hostBinding, mounts },
  initialWorkspaces: workspace.initialWorkspaces?.filter((pages) =>
    mounts.some((mount) => mount.targetPath === pages[0].logicalTarget),
  ),
  logicalWorkspaces: workspace.logicalWorkspaces.filter((logical) =>
    mounts.some(
      (mount) => mount.targetPath === logical.materializations[0].logicalTarget,
    ),
  ),
})

export const makeExecTaskPlace = (input: ExecTaskPlaceInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const services = (yield* Effect.context<
      FileSystem.FileSystem | Path.Path | Crypto.Crypto
    >()).pipe(Context.pick(FileSystem.FileSystem, Path.Path, Crypto.Crypto))
    const preparation = input.preparation
    const fence = input.fence
    const guestPlatform = input.guestPlatform ?? "linux"
    const preparedWorkspace = yield* Schema.decodeUnknownEffect(
      PlaceAttemptWorkspaceSchema,
    )(input.workspace)
    let stopped = false
    let leaveJoined: Effect.Effect<void> = input.joined?.unshare ?? Effect.void
    let letDisksGo: Effect.Effect<void> = Effect.void
    const close = yield* Effect.cached(
      Effect.suspend(() => {
        stopped = true
        return unlessStoppingSilently(letDisksGo).pipe(
          Effect.andThen(
            input.joined === undefined ? input.close : leaveJoined,
          ),
        )
      }),
    )
    yield* Effect.addFinalizer(() => close)
    const workspaceBatch = input.exchangeWorkspaceBatch
    const transfer = yield* makeExecWorkspaceTransfer({
      fence,
      workspaceBase: input.workspaceBase,
      maxFrameBytes: input.maxFrameBytes,
      spoolDirectory: yield* fs.makeTempDirectoryScoped({
        prefix: "outer-task-place-",
      }),
      exchange: (request) =>
        input
          .exchange(request)
          .pipe(
            Effect.flatMap((response) =>
              requireExecWorkspaceResponse(request, response),
            ),
          ),
      exchangeBatch:
        workspaceBatch === undefined
          ? undefined
          : (requests: ExecWorkspaceExtractBatch) =>
              Effect.gen(function* () {
                const responses = yield* workspaceBatch(requests)
                if (responses.length !== requests.length)
                  return yield* Effect.fail(
                    refused(
                      "The exec server answered a workspace batch with a different number of frames.",
                    ),
                  )
                return yield* Effect.forEach(requests, (request, index) =>
                  requireExecWorkspaceResponse(request, responses[index]),
                )
              }),
    }).pipe(Effect.provide(streamingHashLayer))
    const step = (name: string) =>
      Effect.withSpan(`task.invocation.native.place.${name}`, {
        attributes: { taskId: preparation.taskId },
      })
    const attach = (
      request: ExecServerAttach,
      options?: ExecServerAttachOptions<PlaceError>,
    ) =>
      attachExecServerProcess(input.dial, request, {
        stopsSilently: localPlacesStopSilently,
        ...input.attachOptions,
        ...options,
      })
    yield* input.beforeTaskFiles ?? Effect.void
    const processExchange = (request: ExecProcessRequest) =>
      retryAtExecCapacity(input.exchange(request)).pipe(
        Effect.flatMap((response) =>
          requireExecProcessResponse(request, response),
        ),
        Effect.mapError((cause) =>
          (cause instanceof PlaceError || cause instanceof VisorError) &&
          (cause.code === "shutdown" || cause.code === "resource_exhausted")
            ? placeErrorFromVisor(cause)
            : refused(
                `Exec server process ${request.action} failed for ${request.processId}: ${failed(cause).message}`,
                cause,
              ),
        ),
      )
    const artifactDigest = input.artifact.manifest.identity.sha256
    const handedOver = input.spare?.runtime
    const adopted =
      handedOver !== undefined &&
      handedOver.artifactDigest === artifactDigest &&
      (yield* adoptExecRuntime({
        fence,
        runtime: handedOver,
        exchange: processExchange,
      }).pipe(Effect.withSpan("task.invocation.native.place.runtime_adopt")))
    const runtimeProcessId = adopted ? handedOver.processId : input.processId
    const reopenable = new Set<string>()
    const joined = input.joined
    if (joined !== undefined)
      leaveJoined = processExchange({
        protocol: EXEC_PROCESS_PROTOCOL_VERSION,
        commandId: `${runtimeProcessId}:leave`,
        processId: runtimeProcessId,
        leaseId: fence.leaseId,
        epoch: fence.epoch,
        action: "stop",
        stdoutOffset: 0,
        stderrOffset: 0,
      }).pipe(
        Effect.andThen(Effect.suspend(() => transfer.discardAll(reopenable))),
        Effect.ignore,
        Effect.andThen(joined.unshare),
      )
    const withEgress = input.egressWithRuntime
    if (!adopted) {
      const spawn = Effect.gen(function* () {
        const runtimeSpawn = yield* execRuntimeSpawnAdmission({
          admission: input.runtimeAdmission,
          launchExpiresAt: new Date(preparation.expiresAtEpochMs).toISOString(),
        })
        if (runtimeSpawn === null)
          return yield* refused(
            "The VM's preparation lease ran out before its worker started.",
          )
        return yield* processExchange({
          protocol: EXEC_PROCESS_PROTOCOL_VERSION,
          commandId: `runtime-spawn:${input.processId}`,
          leaseId: fence.leaseId,
          epoch: fence.epoch,
          processId: input.processId,
          action: "spawn",
          artifactDigest,
          admission: runtimeSpawn.admission,
          timeoutMs: runtimeSpawn.timeoutMs,
          ...execRuntimeGuestLaunch(guestPlatform),
          ...input.guestLaunch,
        })
      })
      const upload = installExecArtifact({
        artifact: {
          executablePath: input.artifact.executablePath,
          byteCount: input.artifact.manifest.byteCount,
          sha256: artifactDigest,
        },
        fence,
        processId: input.processId,
        chunkBytes: EXEC_PROCESS_MAX_INSTALL_CHUNK_BYTES,
        exchange: input.exchange,
      }).pipe(Effect.provide(services), Effect.mapError(failed))
      const runtimeEgress = Effect.gen(function* () {
        if (withEgress === undefined) return
        const start = yield* makePlaceEgressStarter({
          egress: withEgress.egress,
          launchId: input.processId,
          fence,
          exchange: withEgress.exchange,
          scope: yield* Effect.scope,
          concurrent: true,
        })
        yield* start
      }).pipe(Effect.mapError(failed))
      const spawning = runtimeEgress.pipe(Effect.andThen(spawn))
      const spawned = yield* (
        input.runtimeUpload === true
          ? spawning.pipe(
              Effect.catch((cause) =>
                cause.code === "shutdown"
                  ? Effect.fail(cause)
                  : Effect.logInfo(
                      "The place's guest did not start the runtime it holds, so the Gateway uploads it.",
                      cause.message,
                    ).pipe(Effect.andThen(upload), Effect.andThen(spawn)),
              ),
            )
          : spawning
      ).pipe(Effect.scoped, step("runtime_spawn"))
      if (
        spawned.state !== "running" ||
        spawned.stdout !== "" ||
        spawned.stderr !== "" ||
        spawned.artifactDigest !== artifactDigest
      )
        return yield* refused(
          "Exec server runtime did not enter its authenticated waiting state.",
        )
    }
    const copyGate = yield* makePermitsInTurn(1)
    const copying: ExecTaskPlaceCopying = input.copying ?? ((copy) => copy)
    const gate = {
      withPermits:
        (permits: number) =>
        <A, E, R>(copy: Effect.Effect<A, E, R>) =>
          copyGate.withPermits(permits)(copying(copy)),
    }
    const materialize = (copied: {
      readonly workspace: PlaceAttemptWorkspace
      readonly taskId: string
      readonly session?: string
    }) => {
      const options: Types.Mutable<
        Parameters<typeof materializeExecWorkspaces>[0]
      > = {
        workspace: copied.workspace,
        taskId: copied.taskId,
        transfer,
        content: input.content,
        copiesEagerly: guestPlatform === "macos",
      }
      if (input.reopensTaskFolders === true) options.reopensTaskFolders = true
      if (input.takesOverTaskFolders === true)
        options.takesOverTaskFolders = true
      if (input.hostPathsShared === true) options.hostPathsShared = true
      if (copied.session !== undefined) options.session = copied.session
      return materializeExecWorkspaces(options)
    }
    const initialFiles = input.initialFiles ?? ((files) => files)
    const taskFiles = yield* initialFiles(
      materialize({
        workspace: preparedWorkspace,
        taskId: input.workspaceTaskId ?? preparation.taskId,
        ...(input.workspaceSession === undefined
          ? {}
          : { session: input.workspaceSession }),
      }),
    ).pipe(step("task_files"))
    const initial = { paths: taskFiles.paths }
    const taskFolders = new Map(taskFiles.taskFolders)
    if (input.keepsTaskFolders === true)
      for (const workspaceId of taskFolders.values())
        reopenable.add(workspaceId)
    const placeEnvironment =
      input.guestLaunch?.environment ??
      execRuntimeGuestLaunch(guestPlatform).environment
    const startReadOnlyProcess = makeExecPlaceReadOnlyProcess({
      processPrefix: input.processId,
      guestPlatform,
      environment: placeEnvironment,
      fence,
      exchange: processExchange,
      attach,
    })
    const startPlaceProcess = makeExecPlaceProcess({
      processPrefix: input.processId,
      kind: "place",
      timeoutMs: PLACE_PROCESS_DEADLINE_MS,
      environment: placeEnvironment,
      fence,
      exchange: processExchange,
      attach,
      keep: input.keep,
      jobEnvironment: input.jobEnvironment,
    })
    const beforeProcess = input.beforeProcess
    const startProcess: typeof startPlaceProcess =
      beforeProcess === undefined
        ? startPlaceProcess
        : (start) =>
            beforeProcess(start).pipe(Effect.andThen(startPlaceProcess(start)))
    const takeKept = makeExecKeptProcess({
      fence,
      exchange: processExchange,
      attach,
      keep: input.keep,
    })
    const keptToolServerOf =
      (taken: (key: string) => Effect.Effect<Option.Option<string>>) =>
      (key: string) =>
        taken(key).pipe(
          Effect.flatMap((processRef) =>
            Option.isNone(processRef)
              ? Effect.succeed(Option.none<PlaceProcess>())
              : takeKept(processRef.value),
          ),
        )
    const lossReport = makeExecWorkerLossReport({
      processId: runtimeProcessId,
      fence,
      exchange: processExchange,
      startReadOnlyProcess,
    })
    const rootChannel = yield* makeTaskPlaceChannel({
      target: input.dial,
      ...(input.attachOptions === undefined
        ? {}
        : { options: input.attachOptions }),
      attach: {
        protocol: EXEC_PROCESS_PROTOCOL_VERSION,
        commandId: `${runtimeProcessId}:attach`,
        leaseId: fence.leaseId,
        epoch: fence.epoch,
        processId: runtimeProcessId,
        action: "attach",
        stdoutOffset: 0,
        stderrOffset: 0,
      },
      close,
      lossReport,
    })
    const shared: Array<PathBinding> = []
    const workspacePaths = () => [
      ...new Map(
        [...initial.paths, ...shared].map((binding) => [binding.from, binding]),
      ).values(),
    ]
    const copyIn = (copied: {
      readonly taskId: string
      readonly session?: string
      readonly workspace: PlaceAttemptWorkspace
    }) =>
      Effect.gen(function* () {
        const bound = new Map(
          workspacePaths().map((binding) => [binding.from, binding]),
        )
        const materialized = yield* materialize({
          workspace: withMounts(
            copied.workspace,
            copied.workspace.hostBinding.mounts.filter(
              (mount) => !bound.has(mount.hostPath),
            ),
          ),
          taskId: copied.taskId,
          ...(copied.session === undefined ? {} : { session: copied.session }),
        })
        return {
          materialized,
          paths: [
            ...materialized.paths,
            ...copied.workspace.hostBinding.mounts.flatMap((mount) => {
              const binding = bound.get(mount.hostPath)
              return binding === undefined ? [] : [binding]
            }),
          ],
        }
      })
    const share: PlaceHostPrepared["share"] = (joining) =>
      Effect.gen(function* () {
        if (stopped)
          yield* Effect.fail(
            refused("The VM stopped before the Task joined it."),
          )
        const workspace = yield* Schema.decodeUnknownEffect(
          PlaceAttemptWorkspaceSchema,
        )(joining.workspace)
        const attached =
          input.share === undefined
            ? undefined
            : yield* input.share({
                taskId: joining.taskId,
                workspace,
                ...(joining.guestPackCopies === undefined
                  ? {}
                  : { guestPackCopies: joining.guestPackCopies }),
              })
        const unshare = attached?.unshare ?? Effect.void
        if (attached?.workspacePathBindings !== undefined)
          shared.push(...attached.workspacePathBindings)
        yield* copyIn({ taskId: joining.taskId, workspace }).pipe(
          Effect.tap((copied) =>
            Effect.sync(() => {
              shared.push(...copied.materialized.paths)
              for (const [root, workspaceId] of copied.materialized.taskFolders)
                taskFolders.set(root, workspaceId)
            }),
          ),
          gate.withPermits(1),
          Effect.onError(() => unshare),
        )
        return unshare
      }).pipe(Effect.provide(services), Effect.mapError(failed))
    const placeCopies = makeExecPlaceCopies({
      transfer,
      taskId: preparation.taskId,
      spaceId: preparation.spaceId,
      processId: input.processId,
      content: input.content,
      gate,
      services,
      taskFolderAt: (folder: string) => taskFolders.get(folder),
      folderDisks: input.folderDisks,
    })
    letDisksGo = placeCopies.letDisksGo
    const physical: Types.Mutable<Omit<PlaceResource, "request">> = {
      ...input.physical,
      placeCopies,
      get workspacePathBindings() {
        return workspacePaths()
      },
      receipt: null,
      channel: rootChannel,
      startProcess,
      ...(input.keptToolServer === undefined
        ? {}
        : { keptToolServer: keptToolServerOf(input.keptToolServer) }),
      observe: Clock.currentTimeMillis.pipe(
        Effect.map((time) => ({
          status: stopped ? ("stopped" as const) : ("ready" as const),
          activeStreams: stopped ? 0 : 1,
          lastHeartbeatAt: new Date(time).toISOString(),
        })),
      ),
      shutdown: () => close,
    }
    if (input.sharedHostFolder !== undefined)
      physical.sharedHostFolder = input.sharedHostFolder
    if (input.readOnlyProcesses !== "none")
      physical.startReadOnlyProcess = startReadOnlyProcess
    const prepared: PlaceHostPrepared = {
      physical,
      share,
      ...(input.leaving === undefined ? {} : { leaving: input.leaving }),
    }
    return joined === undefined
      ? prepared
      : { ...prepared, execEgressPorts: joined.execEgressPorts }
  }).pipe(Effect.mapError(failed))

export const execPlaceEgress =
  (input: {
    readonly fence: Pick<ExecFenceMetadata, "leaseId" | "epoch">
    readonly scope: Scope.Scope
    readonly exchange: ExecEgressExchange
  }): NonNullable<PlaceResource["startEgress"]> =>
  (execEgress, key) =>
    Effect.gen(function* () {
      const egressId =
        execEgress.port === EXEC_EGRESS_PROXY_PORT ? undefined : key
      const placeEgress = yield* Scope.fork(input.scope)
      yield* Effect.addFinalizer(() => Scope.close(placeEgress, Exit.void))
      const start = yield* makePlaceEgressStarter({
        egress: execEgress,
        launchId: key,
        fence: input.fence,
        exchange: (frame) =>
          input.exchange(
            egressId === undefined ? frame : { ...frame, egressId },
          ),
        scope: placeEgress,
        concurrent: true,
      })
      yield* start.pipe(Effect.withSpan("task.invocation.native.place.egress"))
    }).pipe(Effect.mapError(failed))

export const execSampleResources = (input: {
  readonly processId: string
  readonly fence: Pick<ExecFenceMetadata, "leaseId" | "epoch">
  readonly exchange: (
    request: ExecProcessRequest,
  ) => Effect.Effect<Schema.Json, PlaceError>
}): Effect.Effect<PlaceResourceSample, PlaceError> =>
  Effect.gen(function* () {
    const request: ExecProcessRequest = {
      protocol: EXEC_PROCESS_PROTOCOL_VERSION,
      commandId: `sample:${input.processId}:${String(yield* Clock.currentTimeMillis)}`,
      leaseId: input.fence.leaseId,
      epoch: input.fence.epoch,
      processId: input.processId,
      action: "sample",
    }
    const sampled = yield* input
      .exchange(request)
      .pipe(
        Effect.flatMap((response) =>
          requireExecProcessResponse(request, response),
        ),
      )
    return {
      processId: null,
      rssBytes: sampled.rssBytes ?? 0,
      cpuTimeMs: sampled.cpuTimeMs ?? 0,
      processCount: sampled.state === "running" ? 1 : 0,
      openFileCount: null,
      sampledAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
  }).pipe(Effect.mapError(failed))
