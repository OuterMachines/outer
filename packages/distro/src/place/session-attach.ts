import { randomBytes } from "node:crypto"
import {
  type TaskPlaceBinding,
  TaskPlaceBindingSchema,
} from "@outer/gate/contracts/place"
import type {
  ExecutionCellLaunchRequest,
  PhysicalExecutionReceipt,
} from "@outer/gate/contracts/execution-host"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import type { RuntimePackAttemptBinding } from "@outer/gate/contracts/runtime-packs"
import type { SettlementDiagnostic } from "@outer/gate/contracts/task"
import type {
  RunnerAttemptApi,
  RunnerAttemptApiClient,
  RunnerEgress,
} from "@outer/invocation-runtime-protocol"
import {
  placeError,
  placeErrorFromVisor,
  PlaceError,
  type PlacePreparationInput,
  type PlaceHostPrepared,
  type PlaceProfile,
  validateExecutionHostReceiptBinding,
  validateExecutionWorkspacePaths,
} from "@outer/services/place"
import { VisorError } from "@outermachines/visor/shared/errors"
import type {
  HostProcessPlacePayload,
  LocalPlaceExecLaunchRestorer,
  LocalPlaceInstance,
  LocalPlaceRelayRestorer,
} from "@outer/services/host-process"
import type { PlaceEgress, PreparedTaskExecution } from "#outer/place/runtime"
import type { ModelEndpointListener } from "@outer/invocation-runtime/host/model-transport-endpoint"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  type RuntimeExecutableApi,
  type RuntimeExecutableResolvedTargetArtifact,
  runtimeExecutableInternalModePermission,
} from "@outer/services/runtime-executable"
import {
  type PreparedWorkspaceRun,
  RUNNER_PUBLIC_HTTP_EGRESS_POLICY_ID,
} from "@outer/services/sandbox"
import type { FolderLogicalMaterializationSet } from "@outer/gate/contracts/space-folders"
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Schema,
  Scope,
  type Types,
} from "effect"
import { AttemptApiEgressAuthority } from "#outer/egress/attempt-api-egress"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"
import { ComputerServices } from "#outer/private-network/computer-services"
import { serviceVariables } from "#outer/private-network/service-forwarders"
import {
  closeExecEgress,
  EXEC_EGRESS_PROXY_PORT,
  type ExecEgressRequest,
} from "@outermachines/visor/agent/egress"
import { exchangeExecServer } from "@outermachines/visor/agent/socket-client"
import { makePlaceEgressStarter } from "@outer/exec-server"
import {
  CellEgressBroker,
  type CellEgressNetworkPosture,
  type RelayedCellEgressListener,
  type SharedCellEgressListener,
} from "#outer/egress/cell-egress-broker"
import {
  RepositoryRouteGrantRepository,
  type RepositoryRouteLaunchBinding,
} from "#outer/egress/repository-route-grant"
import { projectAttemptApiClient } from "#outer/execution-host/attempt-api-client"
import { attemptRequirement } from "#outer/execution-host/capability-placement"
import { cellEgressExecEgress } from "#outer/execution-host/cell-egress-exec-bridge"
import {
  attemptApiClientDocuments,
  type CellEgressLaunchAttachment,
  listenCellEgressLaunch,
} from "#outer/execution-host/cell-egress-launch"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import {
  fingerprint,
  validateLocalPhysicalExecution,
} from "#outer/execution-host/local-physical-validator"
import type { ResolvedPlace } from "#outer/execution-host/registry"
import {
  bindCellEgressLaunch,
  cellEgressEnforcement,
  cellEgressLaunchEligibility,
  cellEgressLaunchPosture,
  decodeHostProcessPhysicalValue,
} from "#outer/execution-host/runner-host"
import {
  launchNetworkPosture,
  spaceDirectNetworkRequested,
} from "#outer/execution-host/space-network-posture"
import {
  OfflinePlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import {
  RepositoryRouteGrantLaunchMinter,
  repositoryRouteSkipDiagnostics,
} from "#outer/folders/repository-route-grant-launch"
import type { UnavailableMcpServer } from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import type { PlaceCopyReturned } from "#outer/folders/copy-on-edit/place-copies"
import { EXECUTION_HOST_CONTRACT_SCHEMA_VERSION } from "@outer/gate/contracts/execution-host"
import { PROCESSOR_API_CONTEXT_SCHEMA_VERSION } from "@outer/api-client/configuration"
import * as Crypto from "@outer/utils/crypto"

const SESSION_LAUNCH_LIFETIME_MS = 30 * 60 * 1_000
const REPOSITORY_ROUTE_GRANT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000

type SessionRuntimePacks = Pick<RuntimePackPluginCellBrokerApi, "handle">

const decodeValidatorFingerprint = Schema.decodeUnknownEffect(
  Schema.TemplateLiteral(["sha256:", Schema.String]).check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
)

export type TaskPlaceSessionInstance = {
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly computerId: string
  readonly placeComputerId?: string
  readonly binding: TaskPlaceBinding
  readonly preparation: PlacePreparationInput
  readonly resolved: ResolvedPlace
  readonly profile: PlaceProfile
  readonly attemptSize: {
    readonly cpuMillis: number
    readonly memoryBytes: number
    readonly storageBytes: number
  }
  readonly launchPayload: HostProcessPlacePayload
  readonly execution: PreparedTaskExecution | null
  readonly launch?: (input: {
    readonly open: TaskPlaceSessionOpen
    readonly egress: Effect.Success<
      ReturnType<typeof bindCellEgressLaunch>
    > | null
    readonly mcpServerNetwork: McpServerNetwork
    readonly apiClientCommand?: string
  }) => Effect.Effect<
    {
      readonly execution: PreparedTaskExecution
      readonly packs: SessionRuntimePacks
      readonly sessionEnvironment?: Readonly<Record<string, string>>
      readonly endpoints?: TaskPlaceSessionEndpoints
    },
    PlaceError,
    Scope.Scope | Crypto.Crypto
  >
  readonly nativeArtifact: RuntimeExecutableResolvedTargetArtifact | null
  readonly apiContextPath: string
  readonly apiClientPath: string
  readonly packs: {
    readonly binding: RuntimePackAttemptBinding
    readonly broker: RuntimePackPluginCellBrokerApi
  }
}

export type McpServerNetwork = {
  readonly networkPosture: CellEgressNetworkPosture
  readonly resolveNetworkPosture?: Effect.Effect<
    Option.Option<CellEgressNetworkPosture>
  >
  readonly enforcement: "cooperative" | "enforced"
}

function liveCellEgressPosture(input: {
  readonly places: TaskPlaceSessionServices["places"]
  readonly spaceId: string
  readonly placeId: string
  readonly computerId: string
  readonly prewarm?: boolean
  readonly isolated: boolean
  readonly hostNetwork: boolean
}): Effect.Effect<Option.Option<CellEgressNetworkPosture>> {
  return input.places
    .liveNetwork({
      spaceId: input.spaceId,
      placeId: input.placeId,
      computerId: input.computerId,
      prewarm: input.prewarm,
    })
    .pipe(
      Effect.map((live) =>
        Option.some(
          cellEgressLaunchPosture({
            commandNetwork: live.commandNetwork,
            isolated: input.isolated,
            hostNetwork: input.hostNetwork,
            spaceNetworkPosture: live.network,
          }),
        ),
      ),
      Effect.catch(() => Effect.succeed(Option.none())),
    )
}

export type TaskPlaceSessionOpen = {
  readonly sessionKey: string
  readonly spaceSlug: string
  readonly protocolVersion: number
  readonly workspace: PreparedWorkspaceRun
  readonly localHttpPortCount?: number
  readonly egress?: CellEgressLaunchAttachment
}

export type TaskPlaceSessionEndpoints = {
  readonly modelEndpoint: ModelEndpointListener | undefined
  readonly localHttpPorts: ReadonlyArray<number>
  readonly hostLocalHttpPorts?: ReadonlyArray<number>
}

export type TaskPlaceSessionAttachment = {
  readonly receipt: PhysicalExecutionReceipt
  readonly execution: PreparedTaskExecution
  readonly packs: SessionRuntimePacks
  readonly attemptApi?: RunnerAttemptApi
  readonly attemptApiClient?: RunnerAttemptApiClient
  readonly runnerEgress?: RunnerEgress
  readonly diagnostics: ReadonlyArray<SettlementDiagnostic>
  readonly sessionEnvironment?: Readonly<Record<string, string>>
  readonly endpoints?: TaskPlaceSessionEndpoints
  readonly unavailableMcpServers?: ReadonlyArray<UnavailableMcpServer>
}

export type PlaceCopyCaptured = {
  readonly folderId: string
  readonly given: FolderLogicalMaterializationSet
  readonly cursor: string | null | undefined
  readonly returned: PlaceCopyReturned
}

export type TaskPlaceSessionServices = {
  readonly places: Context.Service.Shape<typeof TaskPlaceAuthority>
  readonly runtimeExecutable: RuntimeExecutableApi
  readonly fileSystem: FileSystem.FileSystem
  readonly path: Path.Path
  readonly contents: Option.Option<FolderContentStore>
  readonly hostBroker: Option.Option<
    Context.Service.Shape<typeof PlaceHostBroker>
  >
  readonly egressBroker: Option.Option<
    Context.Service.Shape<typeof CellEgressBroker>
  >
  readonly routes: Option.Option<
    Context.Service.Shape<typeof RepositoryRouteGrantRepository>
  >
  readonly routeMinter: Option.Option<
    Context.Service.Shape<typeof RepositoryRouteGrantLaunchMinter>
  >
  readonly apiAuthority: Option.Option<
    Context.Service.Shape<typeof AttemptApiEgressAuthority>
  >
  readonly computerServices: Option.Option<
    Context.Service.Shape<typeof ComputerServices>
  >
  readonly personPath: Effect.Effect<ReadonlyArray<string>>
}

export const captureTaskPlaceSessionServices = Effect.gen(function* () {
  const services: Omit<
    TaskPlaceSessionServices,
    | "places"
    | "runtimeExecutable"
    | "fileSystem"
    | "path"
    | "contents"
    | "hostBroker"
    | "personPath"
  > = {
    egressBroker: yield* Effect.serviceOption(CellEgressBroker),
    routes: yield* Effect.serviceOption(RepositoryRouteGrantRepository),
    routeMinter: yield* Effect.serviceOption(RepositoryRouteGrantLaunchMinter),
    apiAuthority: yield* Effect.serviceOption(AttemptApiEgressAuthority),
    computerServices: yield* Effect.serviceOption(ComputerServices),
  }
  return services
})

const EXEC_EGRESS_LAST_PORT = 65_535

function takeExecEgressPort(held: Set<number>, kept: number | undefined) {
  return Effect.acquireRelease(
    Effect.suspend(() => {
      if (kept !== undefined) {
        held.add(kept)
        return Effect.succeed(kept)
      }
      let port = EXEC_EGRESS_PROXY_PORT
      while (held.has(port) && port < EXEC_EGRESS_LAST_PORT) port += 1
      if (held.has(port))
        return placeError({
          code: "launch_failed",
          message:
            "This VM's other sessions hold every port its exec server can serve egress on, so another session cannot join it now.",
        })
      held.add(port)
      return Effect.succeed(port)
    }),
    (port) =>
      Effect.sync(() => {
        held.delete(port)
      }),
  )
}

function sessionFailure(message: string) {
  return (cause: unknown) =>
    placeError({
      code: "launch_failed",
      message: `${message} ${Schema.is(Schema.instanceOf(Error))(cause) ? cause.message : String(cause)}`,
      retryable: false,
      cause,
    })
}

function mintPlaceRoutes(
  services: TaskPlaceSessionServices,
  instance: Pick<
    TaskPlaceSessionInstance,
    "ownerPrincipal" | "personId" | "spaceId"
  >,
  place: {
    readonly taskId: string
    readonly binding: RepositoryRouteLaunchBinding
  },
): Effect.Effect<void, PlaceError, Scope.Scope> {
  return Effect.gen(function* () {
    if (Option.isNone(services.routeMinter)) return
    const now = yield* Clock.currentTimeMillis
    const minted = yield* services.routeMinter.value
      .mintForLaunch({
        binding: place.binding,
        ownerPrincipal: instance.ownerPrincipal,
        personId: instance.personId,
        spaceId: instance.spaceId,
        taskId: place.taskId,
        expiresAt: new Date(
          now + REPOSITORY_ROUTE_GRANT_LIFETIME_MS,
        ).toISOString(),
      })
      .pipe(Effect.mapError(sessionFailure("The repository routes")))
    yield* Effect.addFinalizer(() => minted.release)
  })
}

export function attachTaskPlaceEgress(
  services: TaskPlaceSessionServices,
  instance: TaskPlaceSessionInstance,
  place: {
    readonly taskId: string
    readonly key: string
    readonly listened?: TaskPlaceSessionOpen["egress"]
    readonly port?: number | undefined
    readonly vm: {
      readonly native?: PlaceHostPrepared | undefined
      readonly execEgressHeld?: Set<number> | undefined
    }
  },
): Effect.Effect<
  PlaceEgress | undefined,
  PlaceError,
  Scope.Scope | Crypto.Crypto
> {
  return Effect.gen(function* () {
    const profile = instance.profile
    const check = yield* services.places
      .checkTask(place.taskId, {
        placeId: instance.preparation.placeId,
        host: { computerId: instance.computerId },
        source: "chosen",
      })
      .pipe(Effect.mapError(sessionFailure("The place's place")))
    if (check === null || check.refusal !== null)
      return yield* placeError({
        code: "validation_failed",
        message:
          check?.refusal?.message ??
          `${instance.preparation.placeId} is not open to Task ${place.taskId}.`,
      })
    const hostProcess = instance.resolved.registration.hostProcess === true
    const nativeBinding = {
      provider: instance.resolved.candidate.capabilities.provider,
      profileId: profile.profileId,
      profileFingerprint: profile.profileFingerprint,
      validatorFingerprint:
        instance.resolved.candidate.capabilities.validatorFingerprint,
      requirement: profile.validatorRequirement,
    }
    const eligibility = yield* cellEgressLaunchEligibility({
      hostProcess,
      ownPlace: false,
      profile,
      apiAuthority: Option.isSome(services.apiAuthority),
      runtimeArtifact: instance.nativeArtifact !== null,
      nativeHostBroker: Option.isSome(services.hostBroker),
      cellEgressServices:
        Option.isSome(services.egressBroker) && Option.isSome(services.routes),
      supportsExecEgress: Option.isSome(services.hostBroker)
        ? services.hostBroker.value.supportsExecEgress(nativeBinding)
        : Effect.succeed(false),
    })
    if (
      !eligibility.execEgress ||
      Option.isNone(services.egressBroker) ||
      Option.isNone(services.routes)
    )
      return undefined
    const startEgress = place.vm.native?.physical.startEgress
    if (startEgress === undefined) return undefined
    const networkPosture = launchNetworkPosture({
      ownPlace: false,
      spaceNetworkPosture: check.network,
      execEgressEligible: eligibility.execEgress,
    })
    const listened = place.listened
    if (listened !== undefined)
      yield* Effect.addFinalizer(() => listened.release)
    const binding = {
      cellId: instance.binding.placeId,
      egressAttemptId: place.key,
      attemptId: place.key,
    }
    yield* mintPlaceRoutes(services, instance, {
      taskId: place.taskId,
      binding,
    })
    const cellEgress = yield* bindCellEgressLaunch({
      ...(listened === undefined ? {} : { listened }),
      broker: services.egressBroker.value,
      apiRoute: undefined,
      networkPosture: cellEgressLaunchPosture({
        commandNetwork: check.commandNetwork,
        isolated: true,
        hostNetwork: false,
        spaceNetworkPosture: check.network,
      }),
      resolveNetworkPosture: liveCellEgressPosture({
        places: services.places,
        spaceId: instance.spaceId,
        placeId: instance.preparation.placeId,
        computerId: instance.computerId,
        prewarm: check.prewarm,
        isolated: true,
        hostNetwork: false,
      }),
      enforcement: cellEgressEnforcement({
        ownPlace: false,
        networkPosture,
        directNetwork: profile.claims.network.direct === "ambient",
      }),
      binding,
      taskId: place.taskId,
      spaceId: instance.spaceId,
      personId: instance.personId,
      fileSystem: services.fileSystem,
    })
    yield* Effect.addFinalizer(() => cellEgress.release)
    const namedServices = Option.isSome(services.computerServices)
      ? yield* services.computerServices.value.named(instance.spaceId)
      : []
    const held = place.vm.execEgressHeld
    const execEgress = yield* cellEgressExecEgress({
      attachment: cellEgress.attachment,
      services: namedServices,
      ...(held === undefined
        ? {}
        : { port: yield* takeExecEgressPort(held, place.port) }),
    })
    yield* startEgress(execEgress, place.key)
    const keptLaunch = place.vm.native?.keptLaunch
    const material = listened?.launch.relayed
    if (keptLaunch !== undefined && material !== undefined)
      yield* keptLaunch.keep({
        launchId: material.launchId,
        taskId: place.taskId,
        key: place.key,
        secret: encodeVmPlaceEgressSecret({
          launch: material,
          port: execEgress.port,
        }),
        restore: encodeVmPlaceEgressRestore({
          identity: {
            placeId: instance.preparation.placeId,
            computerId: instance.computerId,
            binding: instance.binding,
            spaceId: instance.spaceId,
            personId: instance.personId,
            ownerPrincipal: instance.ownerPrincipal,
            ownPlace: false,
            directNetwork: profile.claims.network.direct === "ambient",
          },
          taskId: place.taskId,
          key: place.key,
          port: execEgress.port,
        }),
      })
    return {
      environment: {
        ...Object.fromEntries(
          execEgress.environment.map((entry) => [entry.name, entry.value]),
        ),
        ...serviceVariables(execEgress.services ?? []),
      },
      authority: execEgress.certificateAuthorityPem,
    }
  })
}

const KEPT_API_ROUTE_RETRY = Duration.millis(250)
const KEPT_API_ROUTE_WAIT_TRIES = 20

function placeApiRoute(
  services: TaskPlaceSessionServices,
  instance: Pick<
    TaskPlaceSessionInstance,
    "spaceId" | "computerId" | "binding"
  >,
  place: {
    readonly taskId: string
    readonly key: string
    readonly handle?: HostPlaceApiHandle | null
  },
) {
  if (Option.isNone(services.apiAuthority)) return undefined
  const open = services.apiAuthority.value.openForTask({
    sessionKey: place.key,
    taskId: place.taskId,
    spaceId: instance.spaceId,
    computerId: instance.computerId,
    place: instance.binding,
    ...(place.handle === undefined || place.handle === null
      ? {}
      : { handle: place.handle }),
  })
  if (place.handle === undefined || place.handle === null) return open
  return Effect.gen(function* () {
    let route = yield* open
    for (
      let waited = 0;
      route === undefined &&
      waited < KEPT_API_ROUTE_WAIT_TRIES &&
      !(yield* gatewayIsStopping);
      waited += 1
    ) {
      yield* Effect.sleep(KEPT_API_ROUTE_RETRY)
      route = yield* open
    }
    return route
  })
}

const HostPlaceApiHandleSchema = Schema.Struct({
  digest: Schema.String,
  expiresAt: Schema.String,
})
type HostPlaceApiHandle = typeof HostPlaceApiHandleSchema.Type

const HostPlaceEgressIdentitySchema = Schema.Struct({
  placeId: Schema.String,
  computerId: Schema.String,
  binding: TaskPlaceBindingSchema,
  spaceId: Schema.String,
  personId: Schema.String,
  ownerPrincipal: OwnerPrincipalRefSchema,
  ownPlace: Schema.Boolean,
  directNetwork: Schema.Boolean,
})
type HostPlaceEgressIdentity = typeof HostPlaceEgressIdentitySchema.Type

const HostPlaceEgressRestoreSchema = Schema.Struct({
  identity: HostPlaceEgressIdentitySchema,
  taskId: Schema.String,
  key: Schema.String,
  apiClient: Schema.Boolean,
  trustDirectory: Schema.String,
})

const HostPlaceEgressSecretSchema = Schema.Struct({
  launch: Schema.Struct({
    launchId: Schema.String,
    launchSecret: Schema.String,
    authority: Schema.Struct({
      launchId: Schema.String,
      privateKeyPem: Schema.String,
      certificateAuthorityPem: Schema.String,
      certificateAuthorityFingerprint: Schema.String,
      notBefore: Schema.String,
      notAfter: Schema.String,
    }),
  }),
  apiHandle: Schema.NullOr(HostPlaceApiHandleSchema),
})

const VmPlaceEgressRestoreSchema = Schema.Struct({
  identity: HostPlaceEgressIdentitySchema,
  taskId: Schema.String,
  key: Schema.String,
  port: Schema.Number,
})

const VmPlaceEgressSecretSchema = Schema.Struct({
  launch: HostPlaceEgressSecretSchema.fields.launch,
  port: Schema.Number,
})

const decodeVmPlaceEgressRestore = Schema.decodeUnknownOption(
  Schema.fromJsonString(VmPlaceEgressRestoreSchema),
)
const decodeVmPlaceEgressSecret = Schema.decodeUnknownOption(
  Schema.fromJsonString(VmPlaceEgressSecretSchema),
)
const encodeVmPlaceEgressRestore = Schema.encodeSync(
  Schema.fromJsonString(VmPlaceEgressRestoreSchema),
)
const encodeVmPlaceEgressSecret = Schema.encodeSync(
  Schema.fromJsonString(VmPlaceEgressSecretSchema),
)

export const keptVmPlaceLaunch = (
  shared: SharedCellEgressListener,
  native: PlaceHostPrepared | undefined,
  chosen: { readonly taskId: string; readonly key: string },
): Effect.Effect<{
  readonly shared: SharedCellEgressListener
  readonly port?: number
}> =>
  Effect.gen(function* () {
    const taken =
      native?.keptLaunch === undefined
        ? Option.none<{ readonly secret: string }>()
        : yield* native.keptLaunch.take(chosen)
    const kept = Option.flatMap(taken, (launch) =>
      decodeVmPlaceEgressSecret(launch.secret),
    )
    if (Option.isSome(kept))
      return {
        shared: { ...shared, listen: shared.restore(kept.value.launch) },
        port: kept.value.port,
      }
    return native?.keptLaunch === undefined
      ? { shared }
      : {
          shared: {
            ...shared,
            listen: shared.listenWithSecret(randomBytes(24).toString("hex")),
          },
        }
  })

const vmPlaceExecServer = (
  instance: Pick<LocalPlaceInstance, "instanceId" | "openStream">,
  egressId: string | undefined,
) => {
  const target = {
    path: `local:${instance.instanceId}`,
    dial: instance.openStream,
  }
  return (frame: ExecEgressRequest) =>
    exchangeExecServer(
      target,
      egressId === undefined ? frame : { ...frame, egressId },
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)))
}

const endVmPlaceExecLaunch: LocalPlaceExecLaunchRestorer["end"] = ({
  instance,
  restore,
  othersKept,
  egressPortsHeld,
}) =>
  Effect.gen(function* () {
    const decoded = decodeVmPlaceEgressRestore(restore)
    if (Option.isNone(decoded)) return
    const { key, port } = decoded.value
    const egressId = port === EXEC_EGRESS_PROXY_PORT ? undefined : key
    const sharedInUse =
      egressId === undefined &&
      (egressPortsHeld.has(port) ||
        othersKept.some((other) =>
          Option.exists(
            decodeVmPlaceEgressRestore(other),
            (kept) => kept.port === port,
          ),
        ))
    if (sharedInUse) return
    yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        if (egressId === undefined) egressPortsHeld.add(port)
      }),
      () =>
        closeExecEgress({
          fence: instance.fence,
          commandId: `egress:${key}:ended`,
          exchange: vmPlaceExecServer(instance, egressId),
        }),
      () =>
        Effect.sync(() => {
          if (egressId === undefined) egressPortsHeld.delete(port)
        }),
    )
  }).pipe(Effect.mapError(sessionFailure("The VM's kept network")))

export function vmPlaceExecLaunchRestorer(
  services: TaskPlaceSessionServices,
): LocalPlaceExecLaunchRestorer {
  return {
    end: endVmPlaceExecLaunch,
    restore: ({ instance, launch, holdPort }) =>
      Effect.gen(function* () {
        const restore = decodeVmPlaceEgressRestore(launch.restore)
        const secret = decodeVmPlaceEgressSecret(launch.secret)
        const egressBroker = services.egressBroker
        if (
          Option.isNone(restore) ||
          Option.isNone(secret) ||
          Option.isNone(egressBroker)
        )
          return yield* placeError({
            code: "validation_failed",
            message: "A VM's kept launch could not be read.",
          })
        const { identity, taskId, key, port } = restore.value
        holdPort(port)
        const check = yield* checkHostPlaceTask(
          services,
          identity,
          taskId,
          true,
        )
        const shared = yield* egressBroker.value.share.pipe(
          Effect.mapError(sessionFailure("The VM's kept network")),
        )
        const listened = yield* listenCellEgressLaunch({
          broker: egressBroker.value,
          shared: { ...shared, listen: shared.restore(secret.value.launch) },
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, services.fileSystem),
          Effect.provideService(Path.Path, services.path),
          Effect.mapError(sessionFailure("The VM's kept launch")),
        )
        yield* Effect.addFinalizer(() => listened.release)
        const binding = {
          cellId: identity.binding.placeId,
          egressAttemptId: key,
          attemptId: key,
        }
        yield* mintPlaceRoutes(services, identity, { taskId, binding })
        const cellEgress = yield* bindCellEgressLaunch({
          listened,
          broker: egressBroker.value,
          apiRoute: undefined,
          networkPosture: cellEgressLaunchPosture({
            commandNetwork: check.commandNetwork,
            isolated: true,
            hostNetwork: false,
            spaceNetworkPosture: check.network,
          }),
          resolveNetworkPosture: liveCellEgressPosture({
            places: services.places,
            spaceId: identity.spaceId,
            placeId: identity.placeId,
            computerId: identity.computerId,
            prewarm: check.prewarm,
            isolated: true,
            hostNetwork: false,
          }),
          enforcement: cellEgressEnforcement({
            ownPlace: false,
            networkPosture: launchNetworkPosture({
              ownPlace: false,
              spaceNetworkPosture: check.network,
              execEgressEligible: true,
            }),
            directNetwork: identity.directNetwork,
          }),
          binding,
          taskId,
          spaceId: identity.spaceId,
          personId: identity.personId,
          fileSystem: services.fileSystem,
        })
        yield* Effect.addFinalizer(() => cellEgress.release)
        const execEgress = yield* cellEgressExecEgress({
          attachment: cellEgress.attachment,
          services: Option.isSome(services.computerServices)
            ? yield* services.computerServices.value.named(identity.spaceId)
            : [],
          port,
        })
        const start = yield* makePlaceEgressStarter({
          egress: execEgress,
          launchId: key,
          fence: instance.fence,
          exchange: vmPlaceExecServer(
            instance,
            port === EXEC_EGRESS_PROXY_PORT ? undefined : key,
          ),
          scope: yield* Effect.scope,
          concurrent: true,
          keepsListener: true,
        })
        return yield* start.pipe(
          Effect.mapError(sessionFailure("The VM's kept network")),
        )
      }),
  }
}

const decodeHostPlaceEgressRestore = Schema.decodeUnknownOption(
  Schema.fromJsonString(HostPlaceEgressRestoreSchema),
)
const decodeHostPlaceEgressSecret = Schema.decodeUnknownOption(
  Schema.fromJsonString(HostPlaceEgressSecretSchema),
)
const encodeHostPlaceEgressRestore = Schema.encodeSync(
  Schema.fromJsonString(HostPlaceEgressRestoreSchema),
)
const encodeHostPlaceEgressSecret = Schema.encodeSync(
  Schema.fromJsonString(HostPlaceEgressSecretSchema),
)

type HostPlaceEgressKeep = (kept: {
  readonly launchId: string
  readonly taskId: string
  readonly secret: string
  readonly restore: string
}) => Effect.Effect<void, PlaceError, Scope.Scope>

type HostPlaceTaskCheck = NonNullable<
  Effect.Success<
    ReturnType<Context.Service.Shape<typeof TaskPlaceAuthority>["checkTask"]>
  >
>

const KEPT_LAUNCH_OFFER_RETRY = Duration.millis(250)
const KEPT_LAUNCH_OFFER_WAIT_TRIES = 120

function checkHostPlaceTask(
  services: TaskPlaceSessionServices,
  identity: Pick<HostPlaceEgressIdentity, "placeId" | "computerId">,
  taskId: string,
  waitForOffer = false,
) {
  return Effect.gen(function* () {
    const ask = services.places
      .checkTask(taskId, {
        placeId: identity.placeId,
        host: { computerId: identity.computerId },
        source: "chosen",
      })
      .pipe(Effect.mapError(sessionFailure("The place's place")))
    let check = yield* ask
    const tries = waitForOffer ? KEPT_LAUNCH_OFFER_WAIT_TRIES : 0
    for (
      let waited = 0;
      waited < tries && check?.refusal?.reason === "place_not_offered_yet";
      waited += 1
    ) {
      yield* Effect.sleep(KEPT_LAUNCH_OFFER_RETRY)
      check = yield* ask
    }
    if (check === null || check.refusal !== null)
      return yield* placeError({
        code: "validation_failed",
        message:
          check?.refusal?.message ??
          `${identity.placeId} is not open to Task ${taskId}.`,
      })
    return check
  })
}

function bindHostPlaceEgress(
  services: TaskPlaceSessionServices & {
    readonly egressBroker: Option.Some<
      Context.Service.Shape<typeof CellEgressBroker>
    >
  },
  identity: HostPlaceEgressIdentity,
  place: {
    readonly taskId: string
    readonly key: string
    readonly listened: NonNullable<TaskPlaceSessionOpen["egress"]>
    readonly apiClient: boolean
    readonly check: HostPlaceTaskCheck
    readonly handle: HostPlaceApiHandle | null
    readonly keep?: HostPlaceEgressKeep | undefined
  },
): Effect.Effect<PlaceEgress, PlaceError, Scope.Scope> {
  return Effect.gen(function* () {
    const granted = yield* OfflinePlace
    const offline = granted?.taskId === place.taskId
    if (
      offline &&
      (identity.ownPlace || identity.directNetwork || !(yield* granted.valid))
    )
      return yield* placeError({
        code: "policy_refused",
        message:
          "Offline execution requires an approved sandbox with enforced network isolation.",
      })
    const listened = place.listened
    const check = place.check
    const networkPosture = launchNetworkPosture({
      ownPlace: identity.ownPlace,
      spaceNetworkPosture: check.network,
      execEgressEligible: false,
    })
    const binding = {
      cellId: identity.binding.placeId,
      egressAttemptId: place.key,
      attemptId: place.key,
    }
    if (!offline)
      yield* mintPlaceRoutes(services, identity, {
        taskId: place.taskId,
        binding,
      })
    const cellEgress = yield* bindCellEgressLaunch({
      listened,
      broker: services.egressBroker.value,
      apiRoute:
        !offline && place.apiClient
          ? placeApiRoute(services, identity, { ...place })
          : undefined,
      networkPosture: cellEgressLaunchPosture({
        commandNetwork: !offline && check.commandNetwork,
        isolated: !identity.ownPlace,
        hostNetwork: identity.directNetwork,
        spaceNetworkPosture: check.network,
      }),
      resolveNetworkPosture: offline
        ? Effect.succeed(Option.some("off" as const))
        : liveCellEgressPosture({
            places: services.places,
            spaceId: identity.spaceId,
            placeId: identity.placeId,
            computerId: identity.computerId,
            prewarm: check.prewarm,
            isolated: !identity.ownPlace,
            hostNetwork: identity.directNetwork,
          }),
      enforcement: offline
        ? "enforced"
        : cellEgressEnforcement({
            ownPlace: identity.ownPlace,
            networkPosture,
            directNetwork: identity.directNetwork,
          }),
      binding,
      taskId: place.taskId,
      spaceId: identity.spaceId,
      personId: identity.personId,
      fileSystem: services.fileSystem,
    })
    yield* Effect.addFinalizer(() => cellEgress.release)
    const relayed = listened.launch.relayed
    if (!offline && place.keep !== undefined && relayed !== undefined) {
      const grant = cellEgress.attachment.launch.apiClient?.grant
      yield* place.keep({
        launchId: relayed.launchId,
        taskId: place.taskId,
        secret: encodeHostPlaceEgressSecret({
          launch: relayed,
          apiHandle:
            grant === undefined
              ? null
              : { digest: grant.digest, expiresAt: grant.expiresAt },
        }),
        restore: encodeHostPlaceEgressRestore({
          identity,
          taskId: place.taskId,
          key: place.key,
          apiClient: place.apiClient,
          trustDirectory: listened.trustDirectory,
        }),
      })
    }
    return {
      environment: cellEgress.attachment.environment,
      authority: cellEgress.attachment.launch.certificateAuthorityPem,
    }
  })
}

export function attachTaskHostPlaceEgress(
  services: TaskPlaceSessionServices,
  instance: Omit<TaskPlaceSessionInstance, "execution" | "launch">,
  place: {
    readonly taskId: string
    readonly key: string
    readonly listened: NonNullable<TaskPlaceSessionOpen["egress"]>
    readonly apiClient: boolean
    readonly keep?: HostPlaceEgressKeep | undefined
  },
): Effect.Effect<PlaceEgress | undefined, PlaceError, Scope.Scope> {
  return Effect.gen(function* () {
    const listened = place.listened
    yield* Effect.addFinalizer(() => listened.release)
    const profile = instance.profile
    const identity: HostPlaceEgressIdentity = {
      placeId: instance.preparation.placeId,
      computerId: instance.computerId,
      binding: instance.binding,
      spaceId: instance.spaceId,
      personId: instance.personId,
      ownerPrincipal: instance.ownerPrincipal,
      ownPlace: profile.confinementClass === "unconfined",
      directNetwork: profile.claims.network.direct === "ambient",
    }
    const check = yield* checkHostPlaceTask(services, identity, place.taskId)
    const eligibility = yield* cellEgressLaunchEligibility({
      hostProcess: instance.resolved.registration.hostProcess === true,
      ownPlace: identity.ownPlace,
      profile,
      apiAuthority: Option.isSome(services.apiAuthority),
      runtimeArtifact: instance.nativeArtifact !== null,
      nativeHostBroker: Option.isSome(services.hostBroker),
      cellEgressServices:
        Option.isSome(services.egressBroker) && Option.isSome(services.routes),
      supportsExecEgress: Effect.succeed(false),
    })
    const egressBroker = services.egressBroker
    if (
      !eligibility.local ||
      Option.isNone(egressBroker) ||
      Option.isNone(services.routes)
    )
      return undefined
    return yield* bindHostPlaceEgress({ ...services, egressBroker }, identity, {
      taskId: place.taskId,
      key: place.key,
      listened,
      apiClient: place.apiClient,
      check,
      handle: null,
      keep: place.keep,
    })
  })
}

function restoreHostPlaceEgress(
  services: TaskPlaceSessionServices,
  relayed: RelayedCellEgressListener,
  launches: ReadonlyArray<{
    readonly launchId: string
    readonly secret: string
    readonly restore: string
  }>,
): Effect.Effect<ReadonlyMap<string, Effect.Effect<void>>, never, Scope.Scope> {
  return Effect.gen(function* () {
    const restored = new Map<string, Effect.Effect<void>>()
    const egressBroker = services.egressBroker
    if (Option.isNone(egressBroker) || Option.isNone(services.routes))
      return restored
    const relayScope = yield* Effect.scope
    for (const launch of launches) {
      const restore = decodeHostPlaceEgressRestore(launch.restore)
      const secret = decodeHostPlaceEgressSecret(launch.secret)
      if (Option.isNone(restore) || Option.isNone(secret)) continue
      const launchScope = yield* Scope.fork(relayScope)
      const bound = yield* Effect.gen(function* () {
        const check = yield* checkHostPlaceTask(
          services,
          restore.value.identity,
          restore.value.taskId,
          true,
        )
        const listened = yield* listenCellEgressLaunch({
          broker: egressBroker.value,
          shared: {
            ...relayed,
            listen: relayed.restore(secret.value.launch),
          },
          trustDirectory: restore.value.trustDirectory,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, services.fileSystem),
          Effect.provideService(Path.Path, services.path),
          Effect.mapError(sessionFailure("The place's kept launch")),
        )
        yield* Effect.addFinalizer(() => listened.release)
        yield* bindHostPlaceEgress(
          { ...services, egressBroker },
          restore.value.identity,
          {
            taskId: restore.value.taskId,
            key: restore.value.key,
            listened,
            apiClient: restore.value.apiClient,
            check,
            handle: secret.value.apiHandle,
          },
        )
      }).pipe(
        Scope.provide(launchScope),
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logInfo(
            "A launch of a place's kept commands was not taken over; its commands' new connections are refused.",
            {
              launchId: launch.launchId,
              taskId: restore.value.taskId,
              cause: Cause.pretty(cause),
            },
          ).pipe(
            Effect.andThen(Scope.close(launchScope, Exit.void)),
            Effect.as(false),
          ),
        ),
      )
      if (bound)
        restored.set(launch.launchId, Scope.close(launchScope, Exit.void))
    }
    return restored
  })
}

export function attachTaskPlaceSession(
  services: TaskPlaceSessionServices,
  instance: TaskPlaceSessionInstance,
  open: TaskPlaceSessionOpen,
): Effect.Effect<
  TaskPlaceSessionAttachment,
  PlaceError,
  Scope.Scope | Crypto.Crypto
> {
  return Effect.gen(function* () {
    const profile = instance.profile
    const check = yield* services.places
      .checkAttempt({
        taskId: instance.taskId,
        attemptId: open.sessionKey,
        ranOn: {
          placeId: instance.preparation.placeId,
          computerId: instance.placeComputerId ?? instance.computerId,
        },
      })
      .pipe(Effect.mapError(sessionFailure("The session's place")))
    if (check === null || check.refusal !== null)
      return yield* placeError({
        code: "validation_failed",
        message:
          check?.refusal?.message ??
          `Task ${instance.taskId} has no pinned place.`,
      })
    const asOwner =
      profile.place !== undefined && profile.confinementClass === "unconfined"
    const owner = asOwner ? (check.declaration?.owner ?? null) : null
    if (asOwner && owner === null)
      return yield* placeError({
        code: "validation_failed",
        message: `The ${instance.preparation.placeId} place runs as the person it belongs to, and this host records no person it belongs to.`,
      })
    const ownPlace = owner !== null
    const ranIn: ExecutionCellLaunchRequest["ranIn"] = {
      placeId:
        profile.place === undefined ? null : instance.preparation.placeId,
      isolation:
        owner === null ? { kind: "isolated" } : { kind: "own", person: owner },
    }
    const directNetwork = spaceDirectNetworkRequested({
      networkPosture: check.network,
      ownPlace,
    })
    const requirement = yield* attemptRequirement({
      asOwner: ownPlace,
      directNetwork,
    }).pipe(Effect.mapError(sessionFailure("The session's confinement")))
    const crypto = yield* Crypto.Crypto
    const requestedAtMillis = yield* Clock.currentTimeMillis
    const requestedAt = new Date(requestedAtMillis).toISOString()
    const expiresAt = new Date(
      requestedAtMillis + SESSION_LAUNCH_LIFETIME_MS,
    ).toISOString()
    const admission = {
      nonce: yield* crypto.randomUUIDv4,
      oneTimeToken: yield* crypto.randomUUIDv4,
    }
    const imageFingerprint =
      instance.launchPayload.options.admission.artifactContentAddress
    const authority = {
      kind: "attempt" as const,
      taskId: instance.taskId,
      attemptId: open.sessionKey,
      spaceId: instance.spaceId,
      ownerPrincipal: instance.ownerPrincipal,
    }
    const grant = {
      grantId: `runtime:${open.sessionKey}`,
      permissions: [
        runtimeExecutableInternalModePermission("invocation-runtime"),
      ],
      reaches: [
        { kind: "artifact" as const, contentAddress: imageFingerprint },
        {
          kind: "workspace" as const,
          spaceSlug: open.spaceSlug,
          access: "read-write" as const,
        },
      ],
    }
    const hostProcess = instance.resolved.registration.hostProcess === true
    const nativeBinding = {
      provider: instance.resolved.candidate.capabilities.provider,
      profileId: profile.profileId,
      profileFingerprint: profile.profileFingerprint,
      validatorFingerprint:
        instance.resolved.candidate.capabilities.validatorFingerprint,
      requirement: profile.validatorRequirement,
    }
    const eligibility = yield* cellEgressLaunchEligibility({
      hostProcess,
      ownPlace,
      profile,
      apiAuthority: Option.isSome(services.apiAuthority),
      runtimeArtifact: instance.nativeArtifact !== null,
      nativeHostBroker: Option.isSome(services.hostBroker),
      cellEgressServices:
        Option.isSome(services.egressBroker) && Option.isSome(services.routes),
      supportsExecEgress: Option.isSome(services.hostBroker)
        ? services.hostBroker.value.supportsExecEgress(nativeBinding)
        : Effect.succeed(false),
    })
    const networkPosture = launchNetworkPosture({
      ownPlace,
      spaceNetworkPosture: check.network,
      execEgressEligible: eligibility.execEgress,
    })
    const apiSession = {
      sessionKey: open.sessionKey,
      taskId: instance.taskId,
      spaceId: instance.spaceId,
      computerId: instance.computerId,
      place: instance.binding,
    }
    const egressBinding = {
      cellId: instance.binding.placeId,
      egressAttemptId: open.sessionKey,
      attemptId: open.sessionKey,
    }
    const routeMinter =
      eligibility.local || eligibility.execEgress
        ? Option.getOrUndefined(services.routeMinter)
        : undefined
    const routeExpiresAt = new Date(
      requestedAtMillis + REPOSITORY_ROUTE_GRANT_LIFETIME_MS,
    ).toISOString()
    const minted =
      routeMinter === undefined
        ? undefined
        : yield* routeMinter
            .mintForLaunch({
              binding: egressBinding,
              ownerPrincipal: instance.ownerPrincipal,
              personId: instance.personId,
              spaceId: instance.spaceId,
              taskId: instance.taskId,
              expiresAt: routeExpiresAt,
            })
            .pipe(Effect.mapError(sessionFailure("The repository routes")))
    if (minted !== undefined) yield* Effect.addFinalizer(() => minted.release)
    const listened = open.egress
    if (listened !== undefined)
      yield* Effect.addFinalizer(() => listened.release)
    const cellEgress =
      (eligibility.local || eligibility.execEgress) &&
      Option.isSome(services.egressBroker) &&
      Option.isSome(services.routes)
        ? yield* bindCellEgressLaunch({
            ...(listened === undefined ? {} : { listened }),
            broker: services.egressBroker.value,
            apiRoute: Option.isSome(services.apiAuthority)
              ? services.apiAuthority.value.openForTask(apiSession)
              : undefined,
            networkPosture: cellEgressLaunchPosture({
              commandNetwork: check.commandNetwork,
              isolated: !ownPlace,
              hostNetwork:
                eligibility.local &&
                profile.claims.network.direct === "ambient",
              spaceNetworkPosture: check.network,
            }),
            resolveNetworkPosture: liveCellEgressPosture({
              places: services.places,
              spaceId: instance.spaceId,
              placeId: instance.preparation.placeId,
              computerId: instance.placeComputerId ?? instance.computerId,
              prewarm: check.prewarm,
              isolated: !ownPlace,
              hostNetwork:
                eligibility.local &&
                profile.claims.network.direct === "ambient",
            }),
            enforcement: cellEgressEnforcement({
              ownPlace,
              networkPosture,
              directNetwork: profile.claims.network.direct === "ambient",
            }),
            binding: egressBinding,
            taskId: instance.taskId,
            spaceId: instance.spaceId,
            personId: instance.personId,
            fileSystem: services.fileSystem,
          })
        : null
    if (cellEgress !== null)
      yield* Effect.addFinalizer(() => cellEgress.release)
    const ownPrivateHosts =
      ownPlace && cellEgress !== null
        ? (yield* cellEgress.attachment.launch.routeConfiguration())
            .privateDestinations
        : []
    const connectionFile =
      cellEgress?.attachment.environment.OUTER_CLIENT_CONFIG
    const apiContext =
      cellEgress?.attachment.launch.apiClient === undefined
        ? Effect.void
        : services.fileSystem.writeFileString(
            instance.apiContextPath,
            JSON.stringify({
              schemaVersion: PROCESSOR_API_CONTEXT_SCHEMA_VERSION,
              taskId: instance.taskId,
              connectionFile,
            }),
            { mode: 0o600 },
          )
    const projected =
      instance.nativeArtifact === null && connectionFile !== undefined
        ? yield* projectAttemptApiClient({
            sessionKey: open.sessionKey,
            binding: instance.packs.binding,
            place: instance.binding,
            broker: instance.packs.broker,
          }).pipe(Effect.mapError(sessionFailure("The Attempt API client")))
        : undefined
    if (projected !== undefined) {
      const apiContextPath = instance.apiContextPath
      yield* Effect.addFinalizer(() => projected.release.pipe(Effect.ignore))
      yield* services.fileSystem
        .makeDirectory(services.path.dirname(apiContextPath), {
          recursive: true,
          mode: 0o700,
        })
        .pipe(
          Effect.andThen(apiContext),
          Effect.andThen(
            services.fileSystem.remove(instance.apiClientPath, { force: true }),
          ),
          Effect.andThen(
            services.fileSystem.writeFileString(
              instance.apiClientPath,
              `#!/bin/sh\nNO_PROXY= no_proxy= exec '${projected.command.replaceAll("'", `'\\''`)}' "$@"\n`,
              { mode: 0o700 },
            ),
          ),
          Effect.mapError(sessionFailure("The session's API client")),
        )
      yield* Effect.addFinalizer(() =>
        Effect.all([
          services.fileSystem.remove(apiContextPath, { force: true }),
          services.fileSystem.remove(instance.apiClientPath, { force: true }),
        ]).pipe(Effect.ignore),
      )
    }
    const ownGithubCli =
      ownPlace && projected !== undefined && cellEgress !== null
        ? (yield* cellEgress.attachment.launch.routeConfiguration()).githubCli
        : {}
    if (projected !== undefined && Object.keys(ownGithubCli).length > 0) {
      const ghPath = services.path.join(
        services.path.dirname(instance.apiClientPath),
        "gh",
      )
      const egressEnvironment = cellEgress?.attachment.environment ?? {}
      const exported = Object.entries({
        ...ownGithubCli,
        HTTPS_PROXY: egressEnvironment.HTTPS_PROXY,
        https_proxy: egressEnvironment.https_proxy,
        NO_PROXY: egressEnvironment.NO_PROXY,
        no_proxy: egressEnvironment.no_proxy,
        SSL_CERT_FILE: egressEnvironment.SSL_CERT_FILE,
      }).flatMap(([name, value]) =>
        value === undefined
          ? []
          : [`export ${name}='${value.replaceAll("'", `'\\''`)}'`],
      )
      yield* services.fileSystem
        .writeFileString(
          ghPath,
          [
            "#!/bin/sh",
            `here='${services.path.dirname(ghPath).replaceAll("'", `'\\''`)}'`,
            "search=$PATH",
            ...exported,
            "IFS=:",
            "for dir in $search; do",
            '  [ "$dir" = "$here" ] && continue',
            '  [ -x "$dir/gh" ] && exec "$dir/gh" "$@"',
            "done",
            'echo "gh: command not found" >&2',
            "exit 127",
            "",
          ].join("\n"),
          { mode: 0o700 },
        )
        .pipe(Effect.mapError(sessionFailure("The session's gh")))
      yield* Effect.addFinalizer(() =>
        services.fileSystem.remove(ghPath, { force: true }).pipe(Effect.ignore),
      )
    }
    const apiClientCommand = projected?.command
    const namedServices = Option.isSome(services.computerServices)
      ? yield* services.computerServices.value.named(instance.spaceId)
      : []
    const launched: Effect.Success<
      ReturnType<NonNullable<TaskPlaceSessionInstance["launch"]>>
    > | null =
      instance.launch !== undefined
        ? yield* instance.launch({
            open,
            egress: cellEgress,
            mcpServerNetwork: {
              networkPosture: cellEgressLaunchPosture({
                commandNetwork: check.commandNetwork,
                isolated: !ownPlace,
                hostNetwork:
                  eligibility.local &&
                  !ownPlace &&
                  profile.claims.network.direct === "ambient",
                spaceNetworkPosture: check.network,
              }),
              resolveNetworkPosture: liveCellEgressPosture({
                places: services.places,
                spaceId: instance.spaceId,
                placeId: instance.preparation.placeId,
                computerId: instance.placeComputerId ?? instance.computerId,
                prewarm: check.prewarm,
                isolated: !ownPlace,
                hostNetwork:
                  eligibility.local &&
                  !ownPlace &&
                  profile.claims.network.direct === "ambient",
              }),
              enforcement: cellEgressEnforcement({
                ownPlace,
                networkPosture,
                directNetwork: profile.claims.network.direct === "ambient",
              }),
            },
            apiClientCommand,
          })
        : instance.execution === null
          ? null
          : { execution: instance.execution, packs: instance.packs.broker }
    if (launched === null)
      return yield* placeError({
        code: "launch_failed",
        message: "The prepared place has no live executor.",
      })
    const execEgress =
      eligibility.execEgress && cellEgress !== null
        ? yield* cellEgressExecEgress({
            attachment: cellEgress.attachment,
            services: namedServices,
          })
        : undefined
    const cellEgressLaunch = cellEgress?.attachment.launch
    const execProxyUrl = execEgress?.environment.find(
      (entry) => entry.name === "HTTPS_PROXY",
    )?.value
    const attemptApi: RunnerAttemptApi | undefined =
      execEgress === undefined ||
      cellEgressLaunch?.apiClient === undefined ||
      execProxyUrl === undefined
        ? undefined
        : {
            ...attemptApiClientDocuments({
              apiClient: cellEgressLaunch.apiClient,
              proxyUrl: execProxyUrl,
              certificateAuthorityFingerprint:
                cellEgressLaunch.certificateAuthorityFingerprint,
            }),
            certificateAuthorityPem: execEgress.certificateAuthorityPem,
          }
    const execution = launched.execution
    const projection = execution.launchPayload.options.environmentProjection
    const request: Types.Mutable<ExecutionCellLaunchRequest> = {
      schemaVersion: EXECUTION_HOST_CONTRACT_SCHEMA_VERSION,
      launchId: `launch:${fingerprint({
        placeBinding: instance.binding,
        attemptId: open.sessionKey,
        admissionNonce: admission.nonce,
      }).slice(7)}`,
      cellId: instance.binding.placeId,
      taskPlaceBinding: instance.binding,
      ownerPrincipal: instance.ownerPrincipal,
      spaceId: instance.spaceId,
      executionIdentity: {
        identityClass: "task",
        taskId: instance.taskId,
        attemptId: open.sessionKey,
      },
      ranIn,
      provider: instance.resolved.candidate.capabilities.provider,
      selectedProfileId: profile.profileId,
      selectedProfileFingerprint: profile.profileFingerprint,
      imageFingerprint,
      authorityFingerprint: fingerprint(authority),
      hostCallGrantFingerprint: fingerprint(grant),
      place: {
        projectionId: projection.projectionId,
        projectionClass: projection.projectionClass,
        projectionDigest: projection.digest,
        sourceTags: [
          ...new Set(projection.entries.map((entry) => entry.source)),
        ].sort(),
      },
      credentialGrants: [],
      egressPolicyRef: ownPlace ? null : RUNNER_PUBLIC_HTTP_EGRESS_POLICY_ID,
      hostAuthorityGrants: [
        {
          grantId: grant.grantId,
          kind: "host_control",
          grantFingerprint: fingerprint(grant),
        },
      ],
      receiptChallengeFingerprint: fingerprint({
        nonce: admission.nonce,
        launch: open.sessionKey,
      }),
      confinement: requirement,
      resources: {
        memoryBytes: instance.attemptSize.memoryBytes,
        cpuMillis: instance.attemptSize.cpuMillis,
        diskBytes: instance.attemptSize.storageBytes,
        processCount: 64,
        openFileCount: 1_024,
      },
      workspaceLease: open.workspace.lease,
      transport: {
        kind: "authenticated_pipe",
        protocolVersion: String(open.protocolVersion),
      },
      admission,
      requestedAt,
      expiresAt,
    }
    if (instance.packs.binding.supplyTarget !== undefined)
      request.runtimePackSupplyTarget = instance.packs.binding.supplyTarget
    if (networkPosture !== undefined) request.networkPosture = networkPosture
    const hostBinding = open.workspace.hostBinding
    const attached = execution.physical
    yield* validateExecutionWorkspacePaths({
      hostBinding,
      bindings: attached.workspacePathBindings ?? [],
    })
    const validatorFingerprint = yield* decodeValidatorFingerprint(
      instance.resolved.candidate.capabilities.validatorFingerprint,
    ).pipe(Effect.mapError(sessionFailure("The validator fingerprint")))
    const constructed = hostProcess
      ? yield* decodeHostProcessPhysicalValue(attached.value).pipe(
          Effect.mapError(sessionFailure("The host process identity")),
          Effect.flatMap(({ processId, payload }) =>
            validateLocalPhysicalExecution({
              runtimeExecutable: services.runtimeExecutable,
              validatorFingerprint,
              request,
              evidence: {
                processId,
                profile,
                payload: payload ?? execution.launchPayload,
                preparation: execution.slot ?? instance.preparation,
                recoveryHandle: attached.recoveryHandle ?? null,
              },
            }),
          ),
          Effect.raceFirst(execution.worker.failed),
        )
      : attached.receipt
    const receipt = yield* validateExecutionHostReceiptBinding({
      request,
      receipt: constructed,
      profile,
      validatorFingerprint:
        instance.resolved.candidate.capabilities.validatorFingerprint,
      supportedCustodies:
        instance.resolved.candidate.capabilities.supportedCustodies,
    })
    const attachment: Types.Mutable<TaskPlaceSessionAttachment> = {
      receipt,
      execution,
      packs: launched.packs,
      diagnostics: [
        ...repositoryRouteSkipDiagnostics(minted?.skipped ?? []),
        ...(ownPrivateHosts.length === 0
          ? []
          : [
              {
                code: "private_network_git_only",
                summary: `On this computer only git is pointed at the Space's private hosts (${ownPrivateHosts.map((destination) => destination.host).join(", ")}) through Outer's private connection; any other program reaches them only if this computer's own network does, since Outer does not send the person's own traffic through its proxy.`,
              },
            ]),
      ],
    }
    if (attemptApi !== undefined) attachment.attemptApi = attemptApi
    if (eligibility.local && cellEgress !== null)
      attachment.runnerEgress = {
        proxyUrl: cellEgress.attachment.launch.proxyUrl,
        certificateAuthorityFile:
          cellEgress.attachment.certificateAuthorityPath,
      }
    if (launched.sessionEnvironment !== undefined)
      attachment.sessionEnvironment = launched.sessionEnvironment
    if (launched.endpoints !== undefined)
      attachment.endpoints = launched.endpoints
    if (projected !== undefined)
      attachment.attemptApiClient = {
        command: instance.apiClientPath,
        context: instance.apiContextPath,
      }
    return attachment
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PlaceError || cause instanceof VisorError
        ? placeErrorFromVisor(cause)
        : sessionFailure("The session could not attach to its place.")(cause),
    ),
  )
}

export function hostPlaceRelayRestorer(
  services: TaskPlaceSessionServices,
): LocalPlaceRelayRestorer {
  return (input) =>
    Effect.gen(function* () {
      if (Option.isNone(services.egressBroker))
        return yield* placeError({
          code: "profile_unavailable",
          message: "This Gateway has no egress broker for a place's commands.",
        })
      const relayed = yield* services.egressBroker.value
        .relay({ port: input.port, apiSocket: input.socketPath ?? undefined })
        .pipe(Effect.mapError(sessionFailure("The place's kept network")))
      const launches = yield* restoreHostPlaceEgress(
        services,
        relayed,
        input.launches,
      )
      return {
        handlers: {
          egress: relayed.accept,
          api: relayed.acceptApi,
          adopt: (descriptors) =>
            relayed
              .adopt(descriptors)
              .pipe(
                Effect.mapError(sessionFailure("The place's kept network")),
              ),
          release: relayed.release,
        },
        launches,
      }
    })
}
