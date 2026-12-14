import { personRef } from "@outer/gate/contracts/context-identity"
import {
  SpaceFolderSpaceIdSchema,
  WorkspaceTaskFolderBindingSchema,
} from "@outer/gate/contracts/space-folders"
import {
  logSparePrewarm,
  ownerPrewarmOf,
  type PrewarmLeftOut,
  prewarmFoldersOf,
  prewarmMissingFrom,
  scopeHoldsPrewarm,
} from "#outer/folders/prewarm"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { untilNoTaskStarting } from "#outer/execution-core/task-starts"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import {
  afterGatewayStarted,
  gatewayIsStopping,
} from "#outer/runtime/gateway-started"
import { folderWorkspaceExecutionDirectory } from "#outer/task/invocation/runtime/sandbox-run-input"
import { spaceDefaultExecution } from "@outer/services/effort/execution-selection"
import { spaceRulesIdentityOf } from "#outer/spaces/space-rules-read"
import {
  resolveWorkspaceProvider,
  workspaceOwnerForFolders,
} from "#outer/task/invocation/runtime/workspace-provider-selection"
import { workspaceIsolationOwnerFromRuntimeSource } from "#outer/plugins/runtime-place-source"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Schema,
  Scope,
  Stream,
  Struct,
} from "effect"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import {
  type RuntimePackGuestTarget,
  RuntimePackGuestTargetSchema,
} from "@outer/gate/contracts/runtime-pack-supply-target"
import { taskExecutorDeclares } from "@outer/gate/contracts/task-execution"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { DEFAULT_RUNNER_TRANSPORT_POLICY } from "@outer/invocation-runtime-protocol"
import {
  PlaceBeingPrepared,
  placeError,
  type PlaceCapacityPriority,
  type PlaceAttemptWorkspace,
  PlaceError,
  type PlaceHostPreparation,
  type PlaceHostPrepared,
  type PlaceHostSpare,
  type PlaceHostSparePreparation,
  PlaceHostValidatorBindingSchema,
  type PlacePoolPreparationInput,
  type PlacePreparationInput,
  PlacePreparationInputSchema,
  type PlaceResource,
  type PlaceSparePrewarmFolder,
} from "@outer/services/place"
import {
  darwinDeveloperGitPath,
  hostProcessFingerprint,
  localPlaceHub,
  observeLocalProcessBirth,
  type HostProcessPlacePayload,
} from "@outer/services/host-process"
import {
  RuntimeExecutable,
  runtimeExecutableInternalModePermission,
} from "@outer/services/runtime-executable"
import {
  resolveHostAccount,
  resolveHostLoginAccount,
} from "@outer/services/execution-host"
import {
  SandboxHostSpaceRuntimeService,
  SandboxHostPathsService,
} from "@outer/services/sandbox"
import { ProcessorProtocol } from "@outer/services/processor"
import { SPACE_NETWORK_POSTURE_DEFAULT } from "@outer/gate/contracts/execution-egress"
import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import {
  spaceExecutionRefusal,
  type SpaceExecutionCatalog,
  type SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import type { RuntimePackRequirementPlan } from "@outer/gate/contracts/runtime-packs"
import {
  placeFolderMode,
  placeFolderViews,
  type TaskPlaceChoice,
} from "@outer/gate/contracts/place"
import {
  placeCannot,
  placeRunsNothing,
} from "@outer/gate/contracts/space-places"
import type { ExecutionSurfaceOffer } from "@outer/gate/contracts/execution-surface-placement"
import {
  type PlaceInstance,
  type PreparedTaskPlace,
  TaskPlaceRuntime,
  type TaskPlaceHandle,
  type TaskPlaceRecipe,
  type TaskPlaceSpareTeacher,
} from "#outer/place/runtime"
import { dropInstance, holdInstance } from "#outer/execution-core/rows"
import { TaskPlaceRepository } from "#outer/place/repository"
import { type ExecutorWorker, openExecutorWorker } from "#outer/place/worker"
import {
  hostInstanceLauncher,
  makeHostSessions,
} from "#outer/place/host-session"
import {
  makeSpaceWorkerTemplates,
  preloadedExecutorsEnvironment,
  type SpaceWorkerTemplate,
} from "#outer/place/space-workers"
import {
  runtimePackContentRoot,
  runtimePackStoreRoot,
} from "#outer/runtime/storage-roots"
import { INSTANCE_TASK_FOLDERS } from "#outer/folders/copy-on-edit/task-folder"
import {
  TASK_EXTRA,
  TASK_PROCESSOR,
  TASK_WORKSPACE,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  attachTaskPlaceEgress,
  keptVmPlaceLaunch,
  vmPlaceExecLaunchRestorer,
  captureTaskPlaceSessionServices,
  hostPlaceRelayRestorer,
  type TaskPlaceSessionInstance,
  type TaskPlaceSessionOpen,
  type TaskPlaceSessionServices,
} from "#outer/place/session-attach"
import {
  channelForPhysicalResource,
  decodeHostProcessPhysicalValue,
} from "#outer/execution-host/runner-host"
import { ExecutionSurfaceSelectionService } from "#outer/execution-host/surface-selection-service"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { taskPlaceSlot, vmPlaceSlot } from "#outer/place/place-slot"
import {
  MANAGER_COMPUTER_RUNNER_PROFILE_ID,
  MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
  MANAGER_COMPUTER_RUNNER_WARM_MINUTES,
  placeRunsOutsideRunner,
} from "#outer/execution-host/manager-computer-runner"
import { listenCellEgressLaunch } from "#outer/execution-host/cell-egress-launch"
import {
  launchCandidates,
  OfflinePlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import { OwnerOsAccountResolver } from "#outer/execution-host/owner-os-account"
import { PersonShellPath } from "#outer/execution-host/person-shell-path"
import {
  ownPlaceLaunchDeclaration,
  isolatedLaunchDeclaration,
} from "#outer/execution-host/own-place-launch"
import { TaskQueryService } from "#outer/task/queries/service"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { AccountSettingsReader } from "#outer/users/account-files"
import {
  executionDefaultsWithPersonal,
  captureSpaceExecutionCatalog,
  followsSpaceDefault,
} from "#outer/spaces/execution-selection-policy"
import { SpaceProjectionService } from "@outer/gate/contracts/spaces"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { bindSpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-binding"
import {
  SpaceRuntimeContextMap,
  type SpaceRuntimeContext,
} from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import {
  resolveTaskRuntimeContext,
  taskRuntimeTenancy,
} from "#outer/task/invocation/runtime/task-runtime-context"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"
import {
  AttemptRuntimePackBindingService,
  type AttemptRuntimePackSourceInput,
} from "#outer/task/invocation/runtime/runtime-pack-binding"
import {
  executionSurfaceExecutorId,
  committedProcessorPluginId,
  resolveCommittedProcessorExecution,
  freezeNativeHarnessHostInputs,
} from "#outer/task/invocation/runtime/default-processor-execution"
import { selectedSpaceExecutionSurfaceId } from "#outer/task/invocation/runtime/execution-surface-model-tools"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import type { PlaceDriverRetiring } from "#outer/execution-host/place-driver-registry"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import type { IdleVmCloser } from "#outer/execution-host/place-provisioning"
import { runtimePackPlaceGuestSupplyTarget } from "#outer/execution-host/runtime-pack-surface-observation"
import { FolderContentService } from "@outer/services/folder-content"
import { VmSetupService } from "#outer/vm-setup/service"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import type { VmSetupPlan } from "@outer/services/place"
import {
  CellEgressBroker,
  type CellEgressCard,
} from "#outer/egress/cell-egress-broker"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { RepositoryRouteGrantRepository } from "#outer/egress/repository-route-grant"
import {
  bindVmSetupEgress,
  cellEgressEnforcement,
} from "#outer/execution-host/runner-host"
import { cpus, totalmem } from "node:os"
import { RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION } from "@outer/services/runtime-executable/types"
import { makeDeclaredJobOpener } from "#outer/place/declared-job-session"
import { invocationRuntimeAdmission } from "#outer/place/invocation-runtime-admission"
import * as Crypto from "@outer/utils/crypto"

type PreparedTask = Omit<TaskView, "goal" | "goalContent" | "content">

function preparedTaskOf(view: TaskView): PreparedTask {
  const {
    goal: _goal,
    goalContent: _goalContent,
    content: _content,
    ...task
  } = view
  return task
}

export type TaskPlaceSpacePlan = {
  readonly runtimeContext: SpaceRuntimeContext
  readonly rulesVersionId: string
  readonly defaults: SpaceExecutionDefaults | undefined
  readonly catalog: SpaceExecutionCatalog
}

type TaskPlaceWarmedAgain = {
  readonly since: number
  readonly finished: boolean
}

type TaskPlacePreparationSource = Omit<
  AttemptRuntimePackSourceInput,
  "attemptId"
> & {
  readonly selectedComputerId: string
  readonly place?: TaskPlaceChoice
  readonly reservedOffer?: ExecutionSurfaceOffer
  readonly offerless?: true
  readonly down?: boolean
  readonly runtimePacks?: RuntimePackRequirementPlan
  readonly sessionDigest?: string
}

type SpareTaken = {
  readonly folder: string
  readonly instance: string | undefined
  readonly worker: ExecutorWorker
  readonly localHttpPorts: ReadonlyArray<number>
  readonly unspare: Effect.Effect<void>
  readonly giveBack: Effect.Effect<void>
}

type Spare = {
  readonly digest: string
  readonly spaceId: string
  readonly take: Effect.Effect<SpareTaken | undefined>
  readonly close: Effect.Effect<void>
}

type VmSpareTaken = {
  readonly spare: PlaceHostSpare
  readonly held: Scope.Closeable
  readonly lease: Scope.Closeable
}

type VmSpareSetup = {
  readonly spaceId: string
  readonly placeId: string
  readonly guestTarget: RuntimePackGuestTarget | null
  readonly planDigest: string | null
}

const PREPARATION_LEASE_MS = 30 * 60_000
const vmPlaceLaunchAcrossBuilds = <
  Launch extends {
    readonly provider: {
      readonly providerId: string
      readonly locus: unknown
    }
    readonly profileFingerprint: string
    readonly validatorFingerprint: unknown
    readonly worker: unknown
    readonly processor: unknown
  },
>(
  launch: Launch,
) => ({
  ...Struct.omit(launch, [
    "provider",
    "profileFingerprint",
    "validatorFingerprint",
    "worker",
    "processor",
  ]),
  provider: {
    providerId: launch.provider.providerId,
    locus: launch.provider.locus,
  },
})
const SPARES_TAUGHT_BY_WARMS = 3
export const SPARE_IDLE_RELEASE = Duration.minutes(30)
const SPARE_DISPLACES_IDLE_VMS = 4
const SPARE_FILL_AFTER_TASK_VM = Duration.seconds(4)
const IDLE_VMS_CLOSED_FOR_UPDATE_AT_MOST = 64
const PLACE_WARM_TAKEN_WITHIN = Duration.seconds(10)
const RUNNER_PACKS_WAIT = Duration.seconds(5)

function packRequirementsKey(
  requirements: RuntimePackRequirementPlan["requirements"],
) {
  return requirements
    .map(
      (requirement) =>
        `${requirement.packId}\u0000${requirement.entrypoint}\u0000${requirement.versionRange}`,
    )
    .toSorted()
    .join("\u0001")
}

const {
  taskId: _templateTaskId,
  identity: _templateIdentity,
  ...sparePreparationFields
} = PlacePreparationInputSchema.fields

const VmSpareTemplateRecordSchema = Schema.Struct({
  slot: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  placeId: Schema.NonEmptyString,
  guestTarget: Schema.NullOr(RuntimePackGuestTargetSchema),
  pluginId: Schema.NullOr(Schema.NonEmptyString),
  binding: PlaceHostValidatorBindingSchema,
  preparation: Schema.Struct(sparePreparationFields),
  guestPackCopyDigests: Schema.Array(Schema.NonEmptyString),
})
type VmSpareTemplateRecord = Schema.Schema.Type<
  typeof VmSpareTemplateRecordSchema
>
const VmSpareTemplateFileSchema = Schema.fromJsonString(
  VmSpareTemplateRecordSchema,
)

const startSpareFrom =
  (input: {
    readonly spare: (
      preparation: PlaceHostSparePreparation,
    ) => Effect.Effect<PlaceHostSpare | null, PlaceError, Scope.Scope>
    readonly record: VmSpareTemplateRecord
    readonly artifact: PlaceHostSparePreparation["artifact"]
    readonly crypto: Crypto.Crypto
  }) =>
  (plan: VmSetupPlan | null) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const runtimeAdmission = yield* Effect.gen(function* () {
        const slot = yield* hostProcessFingerprint(input.record.slot)
        const identity = `vm-spare:${yield* input.crypto.randomUUIDv4}`
        return yield* invocationRuntimeAdmission({
          parentExecutable: input.artifact.manifest.identity,
          artifactContentAddress: input.artifact.manifest.identity.sha256,
          authority: {
            kind: "processor-pool-slot",
            slotId: `vm-spare-slot:${slot.slice(7)}`,
            identity,
            ownerPrincipal: input.record.preparation.ownerPrincipal,
            spaceId: input.record.spaceId,
          },
          scope: identity,
        }).pipe(Effect.provideService(Crypto.Crypto, input.crypto))
      }).pipe(
        Effect.mapError((cause) =>
          placeError({
            code: "launch_failed",
            message: `A spare VM's runtime admission could not be made: ${cause.message}`,
            cause,
          }),
        ),
      )
      return yield* input.spare({
        binding: input.record.binding,
        preparation: {
          ...input.record.preparation,
          expiresAtEpochMs: now + PREPARATION_LEASE_MS,
        },
        artifact: input.artifact,
        setupPlan: plan ?? undefined,
        guestPackCopyDigests: input.record.guestPackCopyDigests,
        runtimeAdmission,
      })
    })

const VmSpareSlotPersonSchema = Schema.fromJsonString(
  Schema.Struct({ personId: Schema.String }),
)

const writeNetworkCardEgress = (input: {
  readonly egressFile: string
  readonly card: CellEgressCard
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const pending = `${input.egressFile}.pending`
    yield* fs.writeFileString(pending, `${input.card.proxyUrl}\n`, {
      mode: 0o600,
    })
    yield* fs.rename(pending, input.egressFile)
  }).pipe(
    Effect.mapError(
      (cause) =>
        new Error(
          `The VM's network card could not be given the egress broker's address: ${cause.message}`,
        ),
    ),
  )

const ownSparePrewarmBy = (
  owner: OwnerPrincipalRef,
  personId: string,
): OwnerPrincipalRef | null =>
  owner.kind === "context_identity" && owner.contextIdentityId === personId
    ? owner
    : null

const vmSpareSlotOf = (input: {
  readonly personId: string
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly placeId: string
  readonly computerId: string
}) =>
  canonicalJson({
    personId: input.personId,
    owner: input.owner,
    spaceId: input.spaceId,
    placeId: input.placeId,
    computerId: input.computerId,
  })

type PlacePreparationDraft = {
  -readonly [Key in keyof PlacePreparationInput]: PlacePreparationInput[Key]
}

const placeNetworkMode = (
  posture: PlacePreparationInput["networkPosture"] | undefined,
): "direct" | "brokered" => (posture === "direct" ? "direct" : "brokered")

const spareDigestOf =
  (input: {
    readonly record: {
      readonly preparation: Pick<
        VmSpareTemplateRecord["preparation"],
        "profileFingerprint" | "networkPosture" | "placeSize" | "placeDiskBytes"
      >
      readonly guestPackCopyDigests: ReadonlyArray<string>
    }
    readonly worker: string
  }) =>
  (planDigest: string | null) =>
    canonicalJson({
      profileFingerprint: input.record.preparation.profileFingerprint,
      worker: input.worker,
      networkPosture: placeNetworkMode(input.record.preparation.networkPosture),
      placeSize: input.record.preparation.placeSize ?? null,
      ...(input.record.preparation.placeDiskBytes === undefined
        ? {}
        : { placeDiskBytes: input.record.preparation.placeDiskBytes }),
      guestPackCopies: [...input.record.guestPackCopyDigests].sort(
        compareCanonicalText,
      ),
      setup: planDigest,
    })

type VmSpareTemplate = {
  readonly slot: string
  readonly setup: VmSpareSetup
  readonly capacity: TaskPlaceRecipe["capacity"]
  readonly pluginId: string | undefined
  readonly digestOf: (planDigest: string | null) => string
  readonly prewarmBy: OwnerPrincipalRef | null
  readonly start: (
    setupPlan: VmSetupPlan | null,
  ) => Effect.Effect<PlaceHostSpare | null, PlaceError, Scope.Scope>
}

type VmSpareClaimCheck = {
  readonly outcome:
    | "claimable"
    | "outside_scope"
    | "stale"
    | "unread"
    | "timed_out"
  readonly checked: ReadonlySet<string>
}

const VM_SPARE_CLAIM_CHECK_WITHIN = Duration.seconds(2)
const RETIRED_DRIVER_PLACES_LOOKED_AT_EVERY = Duration.seconds(10)
const VM_SPARE_WAITS_FOR_ROOM = Duration.minutes(30)
const VM_SPARE_ROOM_SETTLES = Duration.seconds(1)

type VmSpareTopUp = { fiber: Fiber.Fiber<void> | undefined }

type VmSpare = {
  readonly digest: string
  readonly prewarmed: ReadonlySet<string>
  readonly prewarmedFolders: ReadonlySet<string>
  readonly review: Effect.Effect<"kept" | "stale">
  readonly claimableBy: (rootId: string) => Effect.Effect<VmSpareClaimCheck>
  readonly holdId: string
  readonly setup: VmSpareSetup
  readonly take: (
    checked: ReadonlySet<string>,
  ) => Effect.Effect<VmSpareTaken | undefined>
  readonly close: Effect.Effect<void>
  readonly closeAside: Effect.Effect<void>
}

export class StandingPlaceNotUp extends Data.TaggedError("StandingPlaceNotUp")<{
  readonly message: string
}> {}

export class TaskPlacePreparation extends Context.Service<
  TaskPlacePreparation,
  {
    readonly ensure: (
      taskId: string,
      priority: PlaceCapacityPriority,
      source?: TaskPlacePreparationSource,
      spacePlan?: TaskPlaceSpacePlan,
    ) => Effect.Effect<TaskPlaceHandle | null, Error>
    readonly kept: (
      taskId: string,
    ) => Effect.Effect<TaskPlaceHandle | null, Error>
    readonly openJob: ReturnType<typeof makeDeclaredJobOpener>
    readonly ensurePlace: (
      taskId: string,
      place: TaskPlaceChoice,
      vm?: string,
    ) => Effect.Effect<TaskPlaceHandle | null, Error>
    readonly warmAgain: (
      taskId: string,
      again: TaskPlaceWarmedAgain,
    ) => Effect.Effect<TaskPlaceHandle | null, Error>
    readonly keptWhenStopped: (
      taskIds: ReadonlyArray<string>,
    ) => Effect.Effect<void>
    readonly keptBeforeStart: Effect.Effect<ReadonlyArray<string>>
    readonly reviewVmSpares: (spaceId: string) => Effect.Effect<void>
    readonly readyVmSpares: (
      spaceId: string,
    ) => Effect.Effect<ReadonlyArray<{ readonly placeId: string }>>
    readonly planned: (
      handle: TaskPlaceHandle,
    ) => Effect.Effect<PreparedTaskPlace | null>
    readonly openSessionAhead: (taskId: string) => Effect.Effect<void>
    readonly warmVmSpares: (spaceId: string) => Effect.Effect<void>
    readonly warmSpaceWorkers: (spaceId: string) => Effect.Effect<void>
    readonly sessionsOpenAheadBy: (
      open: (taskId: string) => Effect.Effect<void>,
    ) => Effect.Effect<void>
  }
>()("@outer/distro/TaskPlacePreparation") {}

export const taskPlacePreparationLayer = Layer.effect(
  TaskPlacePreparation,
  Effect.gen(function* () {
    const ownerScope = yield* Effect.scope
    const runtime = yield* TaskPlaceRuntime
    const repository = yield* TaskPlaceRepository
    const queries = yield* TaskQueryService
    const records = yield* OuterTaskRepository
    const placement = yield* ExecutionSurfaceSelectionService
    const places = yield* TaskPlaceAuthority
    const registry = yield* PlaceRegistry
    const rules = yield* SpaceRulesStore
    const accounts = yield* AccountSettingsReader
    const contexts = bindSpaceRuntimeContextMap({
      map: yield* SpaceRuntimeContextMap,
      pluginArtifactHost: yield* PluginArtifactHost,
      spaceProjection: yield* SpaceProjectionService,
    })
    const packs = yield* AttemptRuntimePackBindingService
    const computer = yield* (yield* LocalComputerIdentity).current()
    const executable = yield* RuntimeExecutable
    const ownerAccounts = yield* OwnerOsAccountResolver
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    const vmSetups = yield* Effect.serviceOption(VmSetupService)
    const folders = yield* SpaceFolderRuntimeService
    const contents = yield* Effect.serviceOption(FolderContentService)
    const egressBroker = yield* Effect.serviceOption(CellEgressBroker)
    const repositoryRoutes = yield* Effect.serviceOption(
      RepositoryRouteGrantRepository,
    )
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const effectCrypto = yield* Crypto.Crypto
    const services = (yield* Effect.context<
      FileSystem.FileSystem | Path.Path | Crypto.Crypto
    >()).pipe(Context.pick(FileSystem.FileSystem, Path.Path, Crypto.Crypto))
    const database = yield* SqliteGatewayDatabase
    const spares = new Map<string, Spare>()
    const sparesParkedAt = new WeakMap<Spare, number>()
    const filling = new Set<string>()
    const closing = new Set<string>()
    const spaceWorkedAt = new Map<string, number>()
    const fillSpare = (input: {
      readonly lineage: string
      readonly worker: ExecutorWorker
      readonly from: string
      readonly digest: string
      readonly capacity: TaskPlaceRecipe["capacity"]
      readonly placesRoot: string
      readonly adoptedUnder: string | undefined
      readonly instance: string | undefined
      readonly ports: Effect.Effect<
        ReadonlyArray<number> | undefined,
        Error,
        Scope.Scope
      >
      readonly replaces: boolean
      readonly besideAtMost: number
      readonly spaceId: string
    }) =>
      Effect.gen(function* () {
        const parked = spares.get(input.lineage)
        if (
          filling.has(input.lineage) ||
          closing.has(input.lineage) ||
          parked?.digest === input.digest ||
          (parked !== undefined && !input.replaces) ||
          spares.size + filling.size + closing.size > input.besideAtMost
        )
          return
        filling.add(input.lineage)
        if (parked !== undefined) yield* parked.close
        const lease = yield* Scope.fork(ownerScope)
        const held = yield* Scope.fork(ownerScope)
        const folderPath = `spare-${yield* effectCrypto.randomUUIDv4}`
        const root = path.join(input.placesRoot, folderPath)
        const processorDir = path.join(root, TASK_PROCESSOR)
        let state: "starting" | "parked" | "closing" | "taken" | "gone" =
          "starting"
        let localHttpPorts: ReadonlyArray<number> = []
        const removed = fs
          .remove(root, { recursive: true, force: true })
          .pipe(Effect.ignore)
        const forget = Effect.suspend(() => {
          if (state === "taken" || state === "gone") return Effect.void
          state = "gone"
          if (spares.get(input.lineage) === spare) spares.delete(input.lineage)
          return removed.pipe(
            Effect.andThen(Scope.close(lease, Exit.void)),
            Effect.andThen(Scope.close(held, Exit.void)),
          )
        })
        const close = Effect.suspend(() => {
          if (state === "taken" || state === "gone" || state === "closing")
            return Effect.void
          state = "closing"
          if (spares.get(input.lineage) === spare) spares.delete(input.lineage)
          closing.add(input.lineage)
          return input.worker
            .unspare(folderPath)
            .pipe(
              Effect.andThen(forget),
              Effect.ensuring(Effect.sync(() => closing.delete(input.lineage))),
            )
        })
        const spare: Spare = {
          digest: input.digest,
          spaceId: input.spaceId,
          close,
          take: Effect.suspend(() => {
            if (state !== "parked") return Effect.succeed(undefined)
            state = "taken"
            spares.delete(input.lineage)
            return Scope.close(lease, Exit.void).pipe(
              Effect.as({
                folder:
                  input.adoptedUnder === undefined
                    ? folderPath
                    : [input.adoptedUnder, folderPath].join("/"),
                instance: input.instance,
                worker: input.worker,
                localHttpPorts,
                unspare: input.worker
                  .unspare(folderPath)
                  .pipe(Effect.andThen(Scope.close(held, Exit.void))),
                giveBack: input.worker
                  .unspare(folderPath)
                  .pipe(
                    Effect.andThen(removed),
                    Effect.andThen(Scope.close(held, Exit.void)),
                  ),
              }),
            )
          }),
        }
        yield* input.worker.failed.pipe(
          Effect.catch(() => forget),
          Effect.forkIn(ownerScope),
        )
        yield* Effect.gen(function* () {
          const room = yield* runtime
            .hold({
              id: `spare:${folderPath}`,
              capacity: input.capacity,
              reclaim: close,
              reclaimed: "first",
            })
            .pipe(
              Scope.provide(lease),
              Effect.raceFirst(input.worker.failed),
              Effect.as(true),
              Effect.catchTag("PlaceCapacityError", () =>
                Effect.succeed(false),
              ),
            )
          if (!room) {
            yield* forget
            return
          }
          if (state !== "starting") return
          yield* fs.makeDirectory(processorDir, {
            recursive: true,
            mode: 0o700,
          })
          const reserved = yield* input.ports.pipe(
            Scope.provide(held),
            Effect.option,
          )
          if (Option.isSome(reserved)) localHttpPorts = reserved.value ?? []
          const started =
            Option.isSome(reserved) &&
            (yield* input.worker.spare({
              from: input.from,
              spareId: folderPath,
              processorDir,
              localHttpPorts: reserved.value,
              ended: forget,
            }))
          if (!started || state !== "starting") {
            yield* input.worker.unspare(folderPath).pipe(Effect.andThen(forget))
            return
          }
          state = "parked"
          spares.set(input.lineage, spare)
          sparesParkedAt.set(spare, yield* Clock.currentTimeMillis)
          yield* Effect.logInfo(
            "A spare harness process is ready for a fresh Task.",
            {
              code: "spare_ready",
              folder: folderPath,
            },
          )
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit) ? forget : Effect.void,
          ),
        )
      }).pipe(
        Effect.ensuring(Effect.sync(() => filling.delete(input.lineage))),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning(
                "A spare harness process could not be started; the next fresh Task tries again.",
                { code: "spare_fill_failed", cause: Cause.pretty(cause) },
              ),
        ),
        Effect.forkIn(ownerScope),
        Effect.asVoid,
      )
    const publications = new Map<string, Deferred.Deferred<PreparedTaskPlace>>()
    const publicationOf = (identity: string) =>
      Effect.sync(() => {
        const known = publications.get(identity)
        if (known !== undefined) return known
        const made = Deferred.makeUnsafe<PreparedTaskPlace>()
        publications.set(identity, made)
        return made
      })
    const unpublish = (
      identity: string,
      published: Deferred.Deferred<PreparedTaskPlace>,
    ) =>
      Effect.sync(() => {
        if (publications.get(identity) === published)
          publications.delete(identity)
      })
    const vmSpares = new Map<string, VmSpare>()
    const fillingVmSpares = new Set<string>()
    const vmSpareTemplates = new Map<string, VmSpareTemplate>()
    const spaceActiveAt = new Map<string, number>()
    const spaceActive = (spaceId: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          spaceActiveAt.set(spaceId, now)
        }),
      )
    const vmSpareTemplateRoot = path.join(
      outerRuntimeRoots(path).dataRoot,
      "vm-spare-templates",
    )
    const vmSpareTemplateFile = (slot: string) =>
      hostProcessFingerprint(slot).pipe(
        Effect.map((digest) =>
          path.join(vmSpareTemplateRoot, `${digest.slice(7)}.json`),
        ),
      )
    const rememberVmSpareTemplate = (record: VmSpareTemplateRecord) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(vmSpareTemplateRoot, {
          recursive: true,
          mode: 0o700,
        })
        yield* fs.writeFileString(
          yield* vmSpareTemplateFile(record.slot),
          yield* Schema.encodeEffect(VmSpareTemplateFileSchema)(record),
          { mode: 0o600 },
        )
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A spare VM's template could not be saved, so a visit after a restart starts no spare for it.",
            { code: "vm_spare_template_unsaved", cause: String(cause) },
          ),
        ),
      )
    const savedVmSpareTemplates = (spaceId: string) =>
      Effect.gen(function* () {
        const names = yield* fs
          .readDirectory(vmSpareTemplateRoot)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const found: Array<VmSpareTemplateRecord> = []
        for (const name of names) {
          if (!name.endsWith(".json")) continue
          const record = yield* fs
            .readFileString(path.join(vmSpareTemplateRoot, name))
            .pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(VmSpareTemplateFileSchema),
              ),
              Effect.option,
            )
          if (Option.isSome(record) && record.value.spaceId === spaceId)
            found.push(record.value)
        }
        return found
      })
    const templateFrom = (record: VmSpareTemplateRecord) =>
      Effect.gen(function* () {
        if (Option.isNone(hostBroker) || hostBroker.value.place === undefined)
          return null
        const host = hostBroker.value.place
        const artifact = yield* hostBroker.value.runtimeArtifact(record.binding)
        if (artifact === null) return null
        const standIn = `vm-spare-template:${(yield* hostProcessFingerprint(record.slot)).slice(7)}`
        const room = yield* host.capacity({
          binding: record.binding,
          preparation: {
            ...record.preparation,
            taskId: standIn,
            identity: standIn,
          },
        })
        if (room === null) return null
        const template: VmSpareTemplate = {
          slot: record.slot,
          setup: {
            spaceId: record.spaceId,
            placeId: record.placeId,
            guestTarget: record.guestTarget,
            planDigest: null,
          },
          capacity: {
            host: computer.computerId,
            source: record.binding.provider.providerId,
            active: room.active,
            charge: room,
          },
          pluginId: record.pluginId ?? undefined,
          digestOf: spareDigestOf({
            record,
            worker: artifact.manifest.identity.sha256,
          }),
          prewarmBy: Option.match(
            Schema.decodeUnknownOption(VmSpareSlotPersonSchema)(record.slot),
            {
              onNone: () => null,
              onSome: (slot) =>
                ownSparePrewarmBy(
                  record.preparation.ownerPrincipal,
                  slot.personId,
                ),
            },
          ),
          start: startSpareFrom({
            spare: host.spare,
            record,
            artifact,
            crypto: effectCrypto,
          }),
        }
        return template
      })
    const wantedPrewarm = (
      owner: OwnerPrincipalRef,
      spaceId: string,
      placeId: string,
    ) =>
      ownerPrewarmOf({
        database,
        reads: folders.folderReads,
        files: folders,
        owner,
        spaceId: Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
        place: {
          placeId,
          computerId: computer.computerId,
          confinement: "vm_confined",
        },
      })
    const fillVmSpare = (input: {
      readonly slot: string
      readonly digest: string
      readonly setup: VmSpareSetup
      readonly capacity: TaskPlaceRecipe["capacity"]
      readonly pluginId: string | undefined
      readonly after: Duration.Duration
      readonly prewarmBy: OwnerPrincipalRef | null
      readonly visit: boolean
      readonly start: Effect.Effect<
        PlaceHostSpare | null,
        PlaceError,
        Scope.Scope
      >
    }) =>
      Effect.gen(function* () {
        if (input.visit) yield* spaceActive(input.setup.spaceId)
        const filling = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const parked = vmSpares.get(input.slot)
            if (
              fillingVmSpares.has(input.slot) ||
              parked?.digest === input.digest
            )
              return undefined
            fillingVmSpares.add(input.slot)
            return { parked }
          }),
          (claim) =>
            claim === undefined
              ? Effect.void
              : Effect.sync(() => fillingVmSpares.delete(input.slot)),
        )
        if (filling === undefined) return
        yield* Effect.sleep(input.after)
        if (filling.parked !== undefined) yield* filling.parked.close
        const lease = yield* Scope.fork(ownerScope)
        const held = yield* Scope.fork(ownerScope)
        const holdId = `vm-spare:${yield* effectCrypto.randomUUIDv4}`
        let state: "starting" | "parked" | "closing" | "taken" | "gone" =
          "starting"
        let started: PlaceHostSpare | null = null
        const prewarmed = new Set<string>()
        const prewarmedFolders = new Set<string>()
        const settled = new Set<string>()
        let reported: string | undefined
        let topping: VmSpareTopUp | undefined
        const retired = () => {
          if (state === "taken" || state === "gone") return false
          state = "gone"
          if (vmSpares.get(input.slot) === spare) vmSpares.delete(input.slot)
          return true
        }
        const closeScopes = Scope.close(held, Exit.void).pipe(
          Effect.andThen(Scope.close(lease, Exit.void)),
        )
        const close = Effect.suspend(() =>
          retired() ? closeScopes : Effect.void,
        )
        const closeAside = Effect.suspend(() =>
          retired()
            ? closeScopes.pipe(Effect.forkIn(ownerScope), Effect.asVoid)
            : Effect.void,
        )
        const basesOf = (folderIds: ReadonlyArray<string>) =>
          Effect.forEach(folderIds, (folderId) =>
            folders
              .execFolderBaseContents({
                folderId,
                place: {
                  placeId: input.setup.placeId,
                  computerId: computer.computerId,
                },
              })
              .pipe(
                Effect.map(
                  Option.map((base) => ({
                    label: `${folderId} prewarmed build`,
                    mark: `${folderId}\u0000${base.versionId}`,
                    read: base.read,
                  })),
                ),
              ),
          ).pipe(Effect.map((found) => found.flatMap(Option.toArray)))
        const allSettled = (
          folderIds: ReadonlyArray<string>,
          bases: ReadonlyArray<{ readonly mark: string }>,
        ) =>
          folderIds.every((folderId) => settled.has(folderId)) &&
          bases.every((base) => settled.has(base.mark))
        const topUp = Effect.gen(function* () {
          const owner = input.prewarmBy
          const sending = started?.prewarm
          if (
            owner === null ||
            sending === undefined ||
            Option.isNone(contents) ||
            state !== "parked"
          )
            return
          const wanted = yield* wantedPrewarm(
            owner,
            input.setup.spaceId,
            input.setup.placeId,
          )
          if (Option.isNone(wanted) || state !== "parked") return
          const bases = yield* basesOf(wanted.value.folderIds)
          if (allSettled(wanted.value.folderIds, bases)) return
          for (const folderId of wanted.value.folderIds) prewarmed.add(folderId)
          for (const folderId of wanted.value.ownFolders)
            prewarmedFolders.add(folderId)
          const leftOut = new Map<string, PrewarmLeftOut>()
          const content = contents.value
          const kept = yield* sending({
            folders: [
              ...prewarmFoldersOf({
                reads: folders.folderReads,
                owner,
                folderIds: wanted.value.folderIds,
                folderOnThisComputer: folders.folderOnThisComputer,
                versionOnThisComputer: folders.versionOnThisComputer,
                checkoutContents: folders.checkoutContents,
                read: (folderId) =>
                  Effect.sync(() => {
                    settled.add(folderId)
                    leftOut.delete(folderId)
                  }),
                leftOut: (folderId, why) =>
                  Effect.sync(() => {
                    leftOut.set(folderId, why)
                  }),
              }).map(
                (folder): PlaceSparePrewarmFolder => ({
                  ...folder,
                  contents: untilNoTaskStarting.pipe(
                    Effect.andThen(folder.contents),
                  ),
                }),
              ),
              ...bases.map(
                (base): PlaceSparePrewarmFolder => ({
                  folderId: base.label,
                  contents: untilNoTaskStarting.pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        settled.add(base.mark)
                        return base.read
                      }),
                    ),
                  ),
                }),
              ),
            ],
            content: {
              readChunk: (chunk) =>
                untilNoTaskStarting.pipe(
                  Effect.andThen(content.readChunk(chunk)),
                ),
            },
          })
          if (kept === null) return
          const labels = new Set(bases.map((base) => base.label))
          const missing = prewarmMissingFrom({
            leftOut,
            kept: {
              ...kept,
              skipped: kept.skipped.filter((folderId) => !labels.has(folderId)),
            },
          })
          const outcome = JSON.stringify(missing)
          if (outcome === reported && kept.sent === 0) return
          reported = outcome
          yield* logSparePrewarm({
            spaceId: input.setup.spaceId,
            folders: wanted.value.folderIds.length,
            missing,
            kept,
          })
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "A spare VM could not take its Space's prewarmed Folders, so the Task that claims it is sent every file its checkout lacks.",
              {
                code: "vm_spare_prewarm_failed",
                spaceId: input.setup.spaceId,
                cause: cause.message,
              },
            ),
          ),
        )
        const startTopUp = Effect.suspend(() => {
          if (topping !== undefined || state !== "parked") return Effect.void
          const run: VmSpareTopUp = { fiber: undefined }
          topping = run
          return topUp.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (topping === run) topping = undefined
              }),
            ),
            Effect.forkIn(held),
            Effect.map((fiber) => {
              run.fiber = fiber
            }),
          )
        })
        const spare: VmSpare = {
          digest: input.digest,
          prewarmed,
          prewarmedFolders,
          review: Effect.gen(function* () {
            const owner = input.prewarmBy
            if (
              owner === null ||
              started?.prewarm === undefined ||
              Option.isNone(contents) ||
              state !== "parked"
            )
              return "kept" as const
            const wanted = yield* wantedPrewarm(
              owner,
              input.setup.spaceId,
              input.setup.placeId,
            )
            if (Option.isNone(wanted)) return "kept" as const
            const still = new Set<string>(wanted.value.folderIds)
            if ([...prewarmed].some((folderId) => !still.has(folderId)))
              return "stale" as const
            if (
              !allSettled(
                wanted.value.folderIds,
                yield* basesOf(wanted.value.folderIds),
              )
            )
              yield* startTopUp
            return "kept" as const
          }),
          claimableBy: (rootId) =>
            Effect.gen(function* () {
              const checked = new Set<string>(prewarmed)
              const owner = input.prewarmBy
              if (owner === null || checked.size === 0)
                return { outcome: "claimable" as const, checked }
              const wanted = yield* wantedPrewarm(
                owner,
                input.setup.spaceId,
                input.setup.placeId,
              )
              if (Option.isNone(wanted))
                return { outcome: "unread" as const, checked }
              const still = new Set<string>(wanted.value.folderIds)
              if ([...checked].some((folderId) => !still.has(folderId)))
                return { outcome: "stale" as const, checked }
              return {
                outcome: (yield* scopeHoldsPrewarm({
                  database,
                  rootId,
                  spaceId: input.setup.spaceId,
                  prewarmed: checked,
                  ownFolders: prewarmedFolders,
                }))
                  ? ("claimable" as const)
                  : ("outside_scope" as const),
                checked,
              }
            }).pipe(
              Effect.timeoutOption(VM_SPARE_CLAIM_CHECK_WITHIN),
              Effect.map(
                (checked): VmSpareClaimCheck =>
                  Option.getOrElse(checked, () => ({
                    outcome: "timed_out" as const,
                    checked: new Set<string>(),
                  })),
              ),
              Effect.tap((check) =>
                Effect.annotateCurrentSpan({
                  outcome: check.outcome,
                  prewarmed: [...prewarmed].sort().join(","),
                }),
              ),
              Effect.withSpan("task.invocation.native.vm.spare.claim"),
            ),
          holdId,
          setup: input.setup,
          close,
          closeAside,
          take: (checked) =>
            Effect.gen(function* () {
              if (
                state !== "parked" ||
                started === null ||
                [...prewarmed].some((folderId) => !checked.has(folderId))
              )
                return undefined
              state = "taken"
              vmSpares.delete(input.slot)
              const taken = { spare: started, held, lease }
              const running = topping?.fiber
              topping = undefined
              if (running !== undefined) yield* Fiber.interrupt(running)
              return taken
            }).pipe(Effect.uninterruptible),
        }
        yield* Effect.gen(function* () {
          const holdRoom = runtime
            .hold({
              id: holdId,
              capacity: input.capacity,
              reclaim: close,
              reclaimed: "first",
              endsWithPlugin: input.pluginId,
            })
            .pipe(
              Scope.provide(lease),
              Effect.as(true),
              Effect.catchTag("PlaceCapacityError", () =>
                Effect.succeed(false),
              ),
            )
          let room = yield* holdRoom
          const source = input.capacity.source
          if (source !== undefined)
            for (
              let displaced = 0;
              !room &&
              displaced < SPARE_DISPLACES_IDLE_VMS &&
              (yield* runtime.reclaimIdle(
                input.capacity.host,
                source,
                "first",
              ));
              displaced += 1
            ) {
              yield* Effect.logInfo(
                "A spare VM took the room of the VM kept warm longest for a finished Task.",
                {
                  code: "vm_spare_displaced_idle",
                  spaceId: input.setup.spaceId,
                },
              )
              room = yield* holdRoom
            }
          if (!room) {
            const roomNow = (yield* runtime.snapshot).find(
              (host) => host.host === input.capacity.host,
            )?.capacity
            yield* Effect.logInfo(
              "No spare VM was started yet: this computer has no free room for one now, and no VM kept warm for a finished Task could give way; it starts once room frees, within thirty minutes.",
              {
                code: "vm_spare_no_room",
                spaceId: input.setup.spaceId,
                queued: roomNow?.queued.map(({ taskId, priority }) => ({
                  taskId,
                  priority,
                })),
                held: roomNow?.held.map(({ taskId, state }) => ({
                  taskId,
                  state,
                })),
              },
            )
            const waitsUntil =
              (yield* Clock.currentTimeMillis) +
              Duration.toMillis(VM_SPARE_WAITS_FOR_ROOM)
            while (!room) {
              const left = waitsUntil - (yield* Clock.currentTimeMillis)
              if (left <= 0 || state !== "starting") {
                yield* close
                return
              }
              yield* runtime
                .roomFreed(input.capacity.host)
                .pipe(Effect.timeoutOption(Duration.millis(left)))
              if (state !== "starting") return
              yield* Effect.sleep(VM_SPARE_ROOM_SETTLES)
              room = yield* holdRoom
            }
            yield* Effect.logInfo(
              "A spare VM starts now that room freed on this computer.",
              { code: "vm_spare_room_freed", spaceId: input.setup.spaceId },
            )
          }
          if (state !== "starting") return
          if (yield* gatewayIsStopping) {
            yield* close
            return
          }
          const machine = yield* Scope.fork(held)
          started = yield* input.start.pipe(
            Scope.provide(machine),
            Effect.forkIn(held),
            Effect.flatMap(Fiber.join),
          )
          if (started === null || state !== "starting") {
            yield* close
            return
          }
          state = "parked"
          vmSpares.set(input.slot, spare)
          yield* Effect.logInfo("A spare VM is ready for a fresh Task.", {
            code: "vm_spare_ready",
          })
          yield* startTopUp
        }).pipe(
          Effect.onError(() => close),
          Effect.withSpan("task.invocation.native.vm.spare", { root: true }),
        )
      }).pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning(
                "A spare VM could not be started; the next fresh VM Task tries again.",
                { code: "vm_spare_fill_failed", cause: Cause.pretty(cause) },
              ),
        ),
        Effect.forkIn(ownerScope),
        Effect.asVoid,
      )
    const setupOutdated = (setup: VmSpareSetup) =>
      Option.isNone(vmSetups)
        ? Effect.succeed(false)
        : vmSetups.value
            .plan({
              spaceId: setup.spaceId,
              placeId: setup.placeId,
              guestTarget: setup.guestTarget,
            })
            .pipe(
              Effect.map(
                (plan) => (plan?.planDigest ?? null) !== setup.planDigest,
              ),
              Effect.orElseSucceed(() => false),
            )
    const closeOutdatedVmSpares = (change: { readonly spaceId?: string }) =>
      Effect.forEach(
        Array.from(vmSpares.values()).filter(
          (spare) =>
            change.spaceId === undefined ||
            spare.setup.spaceId === change.spaceId,
        ),
        (spare) =>
          Effect.gen(function* () {
            if (!(yield* setupOutdated(spare.setup))) return
            yield* spare.close
            yield* Effect.logInfo(
              "A spare VM was closed because its Space's VM setup changed.",
              {
                code: "vm_spare_setup_changed",
                spaceId: spare.setup.spaceId,
              },
            )
          }),
        { discard: true },
      )
    const templatesFor = (spaceId: string) =>
      Effect.gen(function* () {
        for (const record of yield* savedVmSpareTemplates(spaceId)) {
          if (vmSpareTemplates.has(record.slot)) continue
          const template = yield* templateFrom(record).pipe(
            Effect.catch((cause) =>
              Effect.logInfo(
                "A saved spare VM template no longer fits this computer, so its Space starts no spare from it.",
                {
                  code: "vm_spare_template_unfit",
                  spaceId,
                  placeId: record.placeId,
                  cause: cause.message,
                },
              ).pipe(Effect.as(null)),
            ),
          )
          if (template !== null) vmSpareTemplates.set(record.slot, template)
        }
        return [...vmSpareTemplates.values()].filter(
          (template) => template.setup.spaceId === spaceId,
        )
      })
    const warmSpaceVmSpares = (spaceId: string, visit: boolean) =>
      (visit ? spaceActive(spaceId) : Effect.void).pipe(
        Effect.andThen(templatesFor(spaceId)),
        Effect.catch((cause) =>
          Effect.logInfo(
            "The spare VM templates of a visited Space could not be read; its next VM Task starts one.",
            {
              code: "vm_spare_templates_unread",
              spaceId,
              cause: String(cause),
            },
          ).pipe(Effect.as([])),
        ),
        Effect.flatMap((templates) =>
          Effect.forEach(
            templates,
            (template) =>
              Effect.gen(function* () {
                const plan = Option.isSome(vmSetups)
                  ? yield* vmSetups.value.plan({
                      spaceId,
                      placeId: template.setup.placeId,
                      guestTarget: template.setup.guestTarget,
                    })
                  : null
                const planDigest = plan?.planDigest ?? null
                const digest = template.digestOf(planDigest)
                if (vmSpares.get(template.slot)?.digest === digest) return
                yield* fillVmSpare({
                  slot: template.slot,
                  digest,
                  setup: { ...template.setup, planDigest },
                  capacity: template.capacity,
                  pluginId: template.pluginId,
                  after: Duration.zero,
                  prewarmBy: template.prewarmBy,
                  visit,
                  start: template.start(plan),
                })
              }).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning(
                    "A spare VM for a visited Space could not be started; the Space's next VM Task starts one.",
                    {
                      code: "vm_spare_warm_failed",
                      spaceId,
                      placeId: template.setup.placeId,
                      cause: cause.message,
                    },
                  ),
                ),
              ),
            { discard: true },
          ),
        ),
      )
    const reviewVmSpare = (spare: VmSpare) =>
      Effect.gen(function* () {
        if ((yield* spare.review) !== "stale") return
        yield* spare.close
        yield* Effect.logInfo(
          "A spare VM was closed because it held a Folder its Space no longer prewarms, and its contents went with it; the Space gets a new one.",
          { code: "vm_spare_prewarm_changed", spaceId: spare.setup.spaceId },
        )
        yield* warmSpaceVmSpares(spare.setup.spaceId, false).pipe(
          Effect.forkIn(ownerScope),
        )
      })
    const reviewVmSpares = (spaceId: string) =>
      Effect.forEach(
        [...vmSpares.values()].filter(
          (spare) => spare.setup.spaceId === spaceId,
        ),
        reviewVmSpare,
        { discard: true },
      )
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const spare of spares.values()) {
        const parkedAt = sparesParkedAt.get(spare)
        if (parkedAt === undefined) continue
        const activeAt = Math.max(
          parkedAt,
          spaceActiveAt.get(spare.spaceId) ?? parkedAt,
          spaceWorkedAt.get(spare.spaceId) ?? parkedAt,
        )
        if (now - activeAt < Duration.toMillis(SPARE_IDLE_RELEASE)) continue
        yield* spare.close.pipe(
          Effect.andThen(
            Effect.logInfo(
              "A spare harness process was released because its Space had no visit or Task for thirty minutes.",
              { code: "spare_idle_released", spaceId: spare.spaceId },
            ),
          ),
          Effect.forkIn(ownerScope),
        )
      }
      for (const spare of vmSpares.values()) {
        const activeAt = spaceActiveAt.get(spare.setup.spaceId) ?? now
        if (now - activeAt < Duration.toMillis(SPARE_IDLE_RELEASE)) {
          yield* reviewVmSpare(spare)
          continue
        }
        yield* spare.close
        yield* Effect.logInfo(
          "A spare VM was released because its Space had no visit or VM Task for thirty minutes.",
          { code: "vm_spare_idle_released", spaceId: spare.setup.spaceId },
        )
      }
    }).pipe(
      Effect.repeat(Schedule.spaced("1 minute")),
      Effect.forkIn(ownerScope),
    )
    if (Option.isSome(vmSetups))
      yield* vmSetups.value.changes.pipe(
        Stream.runForEach(closeOutdatedVmSpares),
        Effect.forkIn(ownerScope),
      )
    const slotOf = (key: string, preparation: PlacePreparationInput) =>
      hostProcessFingerprint(key).pipe(
        Effect.map((identity): PlacePoolPreparationInput => {
          const { taskId: _taskId, ...unbound } = preparation
          return { ...unbound, identity, slotId: key }
        }),
      )
    const instanceRow = (input: {
      readonly key: string
      readonly placeId: string
      readonly identity: string
      readonly physical: Omit<PlaceResource, "request">
    }) =>
      Effect.gen(function* () {
        const processId = (yield* decodeHostProcessPhysicalValue(
          input.physical.value,
        )).execServerProcessId
        const birth = yield* observeLocalProcessBirth(processId)
        const instanceId = `instance:${input.key}`
        yield* holdInstance({
          instance: {
            instanceId,
            harness: input.placeId,
            placeId: input.placeId,
            configurationDigest: input.identity,
            keptForTaskId: null,
            pool: null,
            processes: birth === null ? [] : [{ processId, birth }],
            reused: false,
          },
          attemptId: instanceId,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        yield* Effect.addFinalizer(() =>
          dropInstance(instanceId).pipe(Effect.ignore),
        )
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    const sharedInstance = (input: {
      readonly key: string
      readonly preparation: PlacePreparationInput
      readonly placeId: string
      readonly open: (
        slot: PlacePoolPreparationInput,
      ) => Effect.Effect<Omit<PlaceInstance, "slot">, Error, Scope.Scope>
    }): Effect.Effect<PlaceInstance, Error, Scope.Scope> =>
      Effect.gen(function* () {
        const slot = yield* slotOf(input.key, input.preparation)
        const opened = yield* input.open(slot)
        yield* instanceRow({
          key: input.key,
          placeId: input.placeId,
          identity: slot.identity,
          physical: opened.physical,
        })
        return { ...opened, slot }
      }).pipe(
        Effect.provide(services),
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
        ),
      )
    const sessionServices: TaskPlaceSessionServices = {
      ...(yield* captureTaskPlaceSessionServices),
      places,
      runtimeExecutable: executable,
      fileSystem: fs,
      path,
      contents,
      hostBroker,
      personPath: (yield* PersonShellPath).entries,
    }
    yield* localPlaceHub.pipe(
      Effect.flatMap((hub) =>
        hub
          .restoreRelaysWith(hostPlaceRelayRestorer(sessionServices))
          .pipe(
            Effect.andThen(
              hub.restoreExecLaunchesWith(
                vmPlaceExecLaunchRestorer(sessionServices),
              ),
            ),
          ),
      ),
      afterGatewayStarted,
      Effect.ignore,
      Effect.forkScoped,
    )
    const spaceWorkers = yield* makeSpaceWorkerTemplates
    const developerGitPath = yield* Effect.cached(
      darwinDeveloperGitPath().pipe(Effect.provide(services)),
    )
    const warmingWorkers = new Set<string>()
    const warmSpaceWorker = (template: SpaceWorkerTemplate) =>
      Effect.gen(function* () {
        const attached = (
          (yield* places.space(template.preparation.spaceId)).places
            ?.attached ?? []
        ).some(
          (attachment) =>
            attachment.placeId === template.preparation.placeId &&
            attachment.computer.computerId === computer.computerId,
        )
        if (!attached) return
        const resolved = yield* registry.resolve({
          exactBinding: {
            providerId: template.preparation.provider.providerId,
            profileId: template.preparation.profileId,
            selectedComputerId: computer.computerId,
          },
        })
        const profile = resolved.candidate.profile
        if (
          resolved.registration.hostProcess !== true ||
          profile.confinementClass === "unconfined" ||
          profile.profileFingerprint !==
            template.preparation.profileFingerprint ||
          canonicalJson(resolved.candidate.capabilities.provider) !==
            canonicalJson(template.preparation.provider)
        ) {
          yield* spaceWorkers.forget(template.lineage)
          yield* Effect.logInfo(
            "A Space's remembered worker no longer fits its place here, so its next Task starts the worker.",
            {
              code: "space_worker_unfit",
              spaceId: template.preparation.spaceId,
              placeId: template.preparation.placeId,
            },
          )
          return
        }
        const named = [
          ...new Set([
            ...template.confinement.allowedWritePaths,
            ...template.confinement.folderSandbox.readViews,
            ...template.confinement.folderSandbox.sharedWritePaths,
          ]),
        ]
        const reachable = yield* Effect.forEach(named, (entry) =>
          fs.exists(entry).pipe(
            Effect.flatMap((here) =>
              here ? Effect.succeed(true) : fs.exists(path.dirname(entry)),
            ),
            Effect.orElseSucceed(() => false),
          ),
        )
        const gone = named.filter((_entry, index) => reachable[index] !== true)
        if (gone.length > 0) {
          yield* spaceWorkers.forget(template.lineage)
          yield* Effect.logInfo(
            "A Space's remembered worker names folders that are gone here, so its next Task starts the worker.",
            {
              code: "space_worker_unfit",
              spaceId: template.preparation.spaceId,
              placeId: template.preparation.placeId,
              gone: gone.slice(0, 8),
            },
          )
          return
        }
        const now = yield* Clock.currentTimeMillis
        const identity = yield* hostProcessFingerprint(template.key)
        const standIn = `space-worker:${template.lineage}`
        const admission = yield* invocationRuntimeAdmission({
          parentExecutable: executable.identity,
          artifactContentAddress: template.artifactContentAddress,
          authority: {
            kind: "processor-pool-slot",
            slotId: template.key,
            identity,
            spaceId: template.preparation.spaceId,
            ownerPrincipal: template.preparation.ownerPrincipal,
          },
          scope: `place:${identity}`,
        }).pipe(Effect.provideService(Crypto.Crypto, effectCrypto))
        const launchPayload: HostProcessPlacePayload = {
          kind: "runtime_executable_internal",
          mode: "invocation-runtime",
          options: {
            cwd: template.instanceFolder,
            environmentProjection: yield* executable.environmentProjection(
              "isolated_cell",
              yield* isolatedLaunchDeclaration({}),
            ),
            admission: {
              ...admission,
              execution: {
                kind: "builtin",
                environment: preloadedExecutorsEnvironment(template.preloads),
              },
            },
          },
          allowedReadPaths: [],
          allowedWritePaths: [],
          allowedExecutablePaths: [],
          runtimePackStore: runtimePackContentRoot(
            path,
            runtimePackStoreRoot(path),
          ),
        }
        const launch = hostInstanceLauncher({
          provider: resolved.registration.provider,
          launchPayload,
          cellId: standIn,
          spaceId: template.preparation.spaceId,
          personId: template.personId,
          profile,
          instanceFolder: template.instanceFolder,
          services: sessionServices,
          developerGitPath: yield* developerGitPath,
        })
        const started = yield* Clock.currentTimeMillis
        const held = yield* Scope.fork(ownerScope)
        yield* runtime
          .instance({
            key: template.key,
            generation: {
              lineage: template.lineage,
              generation: template.key,
              taskId: standIn,
              standIn: true,
            },
            hosts: {
              pluginId: template.pluginId,
              spaceId: template.preparation.spaceId,
            },
            retainFor: Effect.succeed(Duration.minutes(template.warmMinutes)),
            capacity: template.capacity,
            open: sharedInstance({
              key: template.key,
              preparation: {
                ...template.preparation,
                taskId: standIn,
                identity,
                expiresAtEpochMs: now + PREPARATION_LEASE_MS,
              },
              placeId: template.preparation.placeId,
              open: launch(
                template.confinement,
                null,
                effectCrypto,
                template.sessionPorts,
              ),
            }),
          })
          .pipe(
            Scope.provide(held),
            Effect.ensuring(Scope.close(held, Exit.void)),
          )
        yield* Effect.logInfo(
          "A Space's worker was started ahead of its next Task, with its harness loaded, and holds nothing for any Task.",
          {
            code: "space_worker_warmed",
            spaceId: template.preparation.spaceId,
            placeId: template.preparation.placeId,
            tookMs: (yield* Clock.currentTimeMillis) - started,
          },
        )
      }).pipe(
        Effect.withSpan("task.invocation.space_worker.warm", {
          attributes: { spaceId: template.preparation.spaceId },
        }),
      )
    const warmSpaceWorkers = (spaceId: string) =>
      spaceWorkers.forSpace(spaceId).pipe(
        Effect.flatMap((templates) =>
          Effect.forEach(
            templates,
            (template) =>
              Effect.gen(function* () {
                if (
                  warmingWorkers.has(template.lineage) ||
                  (yield* runtime.instanceOpen(template.key))
                )
                  return
                warmingWorkers.add(template.lineage)
                yield* warmSpaceWorker(template).pipe(
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.void
                      : Effect.logInfo(
                          "A Space's worker could not be started ahead; its next Task starts it.",
                          {
                            code: "space_worker_warm_failed",
                            spaceId,
                            cause: Cause.pretty(cause),
                          },
                        ),
                  ),
                  Effect.ensuring(
                    Effect.sync(() => warmingWorkers.delete(template.lineage)),
                  ),
                  Effect.forkIn(ownerScope),
                )
              }),
            { discard: true },
          ),
        ),
        Effect.catch((cause) =>
          Effect.logInfo(
            "A Space's remembered workers could not be read; its next Task starts its worker.",
            { code: "space_worker_unread", spaceId, cause: String(cause) },
          ),
        ),
      )
    const keptFor = (taskId: string, priority: PlaceCapacityPriority) =>
      Effect.gen(function* () {
        const current = yield* runtime.current(taskId)
        if (current === null || (yield* current.state) !== "ready")
          return current
        const prepared = yield* current.ready
        if (priority === "work")
          spaceWorkedAt.set(prepared.spaceId, yield* Clock.currentTimeMillis)
        const record = yield* repository.get(prepared.binding.placeId)
        if (
          record !== null &&
          (record.state === "active" || record.state === "ready") &&
          canonicalJson(record.binding) === canonicalJson(prepared.binding)
        )
          return current
        yield* runtime.invalidate(taskId)
        return null
      })
    const preparedFrom = new Map<
      string,
      { readonly standing: string; readonly turn: string }
    >()
    const preparedFromOf = (
      record: TaskRecord,
      known: OwnerPrincipalRef | undefined,
    ) =>
      Effect.gen(function* () {
        const ownerPrincipal =
          known ??
          (yield* queries.getTaskOwnerBinding(record.taskId))?.ownerPrincipal
        if (ownerPrincipal === undefined) return null
        const tenancy = yield* taskRuntimeTenancy({
          task: record,
          ownerPrincipal,
        })
        const held = {
          bindings: record.folderBindings.revision,
          executor: record.executor ?? null,
          places: record.place ?? null,
          context: yield* contexts.key(tenancy.request),
        }
        return {
          held: canonicalJson(held),
          context: held.context,
          standing: canonicalJson({
            ...held,
            selection: record.executionSelection,
          }),
        }
      })
    const turnPreparedFrom = (input: {
      readonly held: string
      readonly rules: string
      readonly execution: string
      readonly executorId: string
      readonly llmProcessorIds: string
      readonly folderSources: string
      readonly placeId: string
      readonly providerId: string
      readonly profileId: string
    }) => canonicalJson(input)
    const asksForKept = (
      record: TaskRecord,
      held: string,
      source: TaskPlacePreparationSource | undefined,
    ) =>
      Effect.gen(function* () {
        const execution = record.executionSelection.selection
        if (
          source?.place === undefined ||
          source.reservedOffer === undefined ||
          (execution === undefined &&
            !taskExecutorDeclares(record.executor).runsWithoutModel)
        )
          return null
        const view = yield* rules.forTask({
          spaceId: record.identity.spaceId,
          pin: record.rules,
          standing: record.standing === true,
        })
        return turnPreparedFrom({
          held,
          rules: spaceRulesIdentityOf(view.pin),
          execution: canonicalJson(execution ?? null),
          executorId: source.provider.providerId,
          llmProcessorIds: canonicalJson(source.llmProcessorIds ?? []),
          folderSources: canonicalJson(source.folderSources),
          placeId: source.place.placeId,
          providerId: source.reservedOffer.profile.providerId,
          profileId: source.reservedOffer.profile.profileId,
        })
      })
    const runnerPacksFor = (
      taskId: string,
      plan: RuntimePackRequirementPlan,
      identity: string,
      preparation: PlacePreparationInput,
    ) =>
      Effect.gen(function* () {
        const runner = yield* runtime.current(taskId)
        if (runner === null) return undefined
        const prepared = yield* runner.ready.pipe(
          Effect.timeout(RUNNER_PACKS_WAIT),
          Effect.option,
        )
        if (Option.isNone(prepared)) return undefined
        const held = prepared.value.packs
        if (
          packRequirementsKey(
            held.binding.resolution.requirementPlan?.requirements ?? [],
          ) !== packRequirementsKey(plan.requirements)
        )
          return undefined
        const kept = yield* held.share(preparation).pipe(Effect.option)
        if (Option.isNone(kept)) return undefined
        return {
          identity,
          binding: held.binding,
          broker: held.broker,
          keep: held.keep,
          share: held.share,
          guestPackCopies: [],
          ready: Effect.succeed(true),
        }
      })
    const defaultPlaces = new Map<string, TaskPlaceChoice>()
    const placeInUseOf = (taskId: string, here: string) =>
      places.launchOrder(taskId).pipe(
        Effect.map((order): TaskPlaceChoice | undefined => {
          const chosen =
            launchCandidates(order?.entries ?? [])[0]?.choice ??
            order?.pinned ??
            order?.entries[0]?.choice
          return chosen === undefined || chosen === null
            ? undefined
            : {
                placeId: chosen.placeId,
                host: { computerId: chosen.host?.computerId ?? here },
                source: "chosen",
              }
        }),
      )
    const placeWarms = new Map<
      string,
      {
        readonly at: number
        readonly prepared: Deferred.Deferred<TaskPlaceHandle | null, Error>
      }
    >()
    const placeWarmKey = (taskId: string, place: TaskPlaceChoice) =>
      `${taskPlaceSlot(taskId, place.placeId)}@${place.host?.computerId ?? ""}`
    const prepareFor = (
      taskId: string,
      priority: PlaceCapacityPriority,
      source: TaskPlacePreparationSource | undefined,
      spacePlan: TaskPlaceSpacePlan | undefined,
      warmedAgain: TaskPlaceWarmedAgain | undefined,
      chosenPlace?: TaskPlaceChoice,
      vm?: string,
    ) =>
      Effect.gen(function* () {
        const slot =
          chosenPlace === undefined
            ? taskId
            : vm === undefined
              ? taskPlaceSlot(taskId, chosenPlace.placeId)
              : vmPlaceSlot(vm, chosenPlace.placeId, taskId)
        const grant = yield* OfflinePlace
        const offline =
          grant?.fresh &&
          grant.taskId === taskId &&
          grant.placeId === chosenPlace?.placeId &&
          priority === "work" &&
          source === undefined &&
          vm === undefined
            ? grant
            : undefined
        const record = Option.getOrUndefined(yield* records.getTask(taskId))
        const spaceId = record?.identity.spaceId ?? offline?.spaceId
        if (
          spaceId === undefined ||
          (offline !== undefined &&
            (record !== undefined || !(yield* offline.valid)))
        )
          return null
        if (
          chosenPlace === undefined &&
          record?.executor?.kind === "program" &&
          record.executor.language === "shell"
        )
          return null
        const always =
          record?.standing === true &&
          record.declaration?.warm === "always" &&
          record.taskId === record.rootRef.taskId &&
          record.settlement === null
        if (record && record.settlement !== null) {
          preparedFrom.delete(slot)
          yield* runtime.invalidate(slot)
          return null
        }
        if (priority === "work")
          spaceWorkedAt.set(spaceId, yield* Clock.currentTimeMillis)
        if (
          priority === "prewarm" &&
          (warmedAgain === undefined ? !always : always)
        )
          return null
        if (priority === "prewarm" && record && taskHasLiveAttempt(record))
          return yield* runtime.current(taskId)
        if (priority === "work")
          yield* runtime.followRules(
            taskId,
            spaceRulesIdentityOf((yield* rules.current(spaceId)).pin),
          )
        const from =
          chosenPlace === undefined && record
            ? yield* preparedFromOf(record, source?.ownerPrincipal)
            : null
        const remembered = preparedFrom.get(taskId)
        if (
          from !== null &&
          record &&
          remembered !== undefined &&
          (priority === "prewarm"
            ? remembered.standing === from.standing
            : remembered.turn ===
              (yield* asksForKept(record, from.held, source)))
        ) {
          const unchanged = yield* keptFor(taskId, "prewarm")
          if (
            unchanged !== null &&
            (priority !== "work" || (yield* unchanged.promote))
          )
            return unchanged
        }
        const found = yield* queries.getTask(taskId)
        const task =
          offline === undefined
            ? Option.isSome(found) && record !== undefined
              ? preparedTaskOf(found.value)
              : undefined
            : {
                taskId,
                identity: { personId: offline.personId, spaceId },
                spaceRef: { spaceId },
                rootRef: { taskId },
                rules: (yield* rules.current(spaceId)).pin,
                standing: false,
                executionSelection: { source: "default", selection: undefined },
                attempts: [],
                declaration: undefined,
                instructions: undefined,
                place: undefined,
                folderBindings: {
                  revision: 1,
                  bindings: [],
                  primaryFolderId: null,
                },
              }
        if (task === undefined || (offline && Option.isSome(found))) return null
        const ownerPrincipal = offline
          ? personRef(offline.personId)
          : (source?.ownerPrincipal ??
            (yield* queries.getTaskOwnerBinding(taskId))?.ownerPrincipal)
        if (ownerPrincipal === undefined || placement.prepareTask === undefined)
          return null
        const space: TaskPlaceSpacePlan =
          spacePlan ??
          (yield* Effect.gen(function* () {
            const runtimeContext = yield* resolveTaskRuntimeContext({
              task,
              ownerPrincipal,
              resolve: contexts.resolve,
            })
            const view = yield* rules.forTask({
              spaceId: task.spaceRef.spaceId,
              pin: task.rules,
              standing: task.standing === true,
            })
            const personal = yield* accounts.settingsFor(task.identity.personId)
            const rulesVersionId = spaceRulesIdentityOf(view.pin)
            return {
              runtimeContext,
              rulesVersionId,
              defaults: executionDefaultsWithPersonal(
                view.rules.policies?.executionDefaults,
                personal?.defaults,
              ),
              catalog: yield* captureSpaceExecutionCatalog({
                spaceId: task.spaceRef.spaceId,
                rulesVersionId,
                runtimeContext,
              }),
            }
          }))
        const context = space.runtimeContext
        const { defaults, catalog } = space
        const programExecutorId = taskExecutorDeclares(record?.executor)
          .runsWithoutModel
          ? executionSurfaceExecutorId({
              plan: context.plan,
              surfaceId: selectedSpaceExecutionSurfaceId(context),
            })
          : undefined
        if (programExecutorId === null) return null
        const followed =
          programExecutorId === undefined &&
          followsSpaceDefault(task) &&
          defaults?.default !== undefined
            ? Option.getOrUndefined(
                yield* spaceDefaultExecution({ defaults, catalog }).pipe(
                  Effect.option,
                ),
              )
            : undefined
        const execution =
          programExecutorId === undefined
            ? (followed ??
              task.executionSelection.selection ??
              (yield* spaceDefaultExecution({ defaults, catalog })))
            : undefined
        if (
          programExecutorId === undefined &&
          (execution === undefined ||
            spaceExecutionRefusal(defaults, execution) !== undefined)
        )
          return null
        const model =
          execution === undefined
            ? undefined
            : context.internalModelCatalog.executionModels.find(
                (candidate) =>
                  candidate.processorId === execution.processorId &&
                  candidate.modelRouteRef.accessProviderId ===
                    execution.modelRouteRef.accessProviderId &&
                  candidate.modelRouteRef.routeId ===
                    execution.modelRouteRef.routeId,
              )
        if (
          priority === "prewarm" &&
          execution !== undefined &&
          (model === undefined || model.availability !== "available")
        )
          return null
        const executorId =
          programExecutorId ?? source?.processorId ?? execution?.processorId
        if (executorId === undefined) return null
        const runsHarness = programExecutorId === undefined
        const packSource = source ?? {
          taskId,
          personId: task.identity.personId,
          spaceId: task.spaceRef.spaceId,
          ownerPrincipal,
          provider:
            execution === undefined
              ? { kind: "tool" as const, providerId: executorId }
              : {
                  kind: "processor" as const,
                  providerId: executorId,
                  protocolId: ProcessorProtocol.id,
                  capabilityId: executorId,
                },
          ...(execution === undefined ? {} : { processorId: executorId }),
          folderSources: task.folderBindings.bindings
            .filter((binding) => binding.status === "active")
            .map((binding) => binding.registration.source),
          runtimeContext: context,
          forPlace: chosenPlace !== undefined && runsHarness,
        }
        const requirementPlan =
          source?.runtimePacks ??
          (yield* packs.plan(packSource)).requirementPlan
        const remoteHost =
          chosenPlace === undefined &&
          source?.reservedOffer === undefined &&
          source?.place?.host !== undefined &&
          source.place.host.computerId !== computer.computerId
            ? source.place.host.computerId
            : undefined
        const planned: {
          readonly place: TaskPlaceChoice
          readonly offer: ExecutionSurfaceOffer | undefined
        } | null =
          (remoteHost !== undefined ||
            (runsHarness &&
              chosenPlace === undefined &&
              source?.offerless === true &&
              source.reservedOffer === undefined)) &&
          source?.place !== undefined
            ? { place: source.place, offer: undefined }
            : source?.reservedOffer !== undefined && source.place !== undefined
              ? { place: source.place, offer: source.reservedOffer }
              : yield* placement.prepareTask({
                  taskRef: { rootId: task.rootRef.taskId, taskId },
                  placement: {
                    spaceId: task.spaceRef.spaceId,
                    packet: false,
                    ...(chosenPlace !== undefined
                      ? { place: chosenPlace, checkPlace: true as const }
                      : source?.place === undefined
                        ? {}
                        : { place: source.place }),
                  },
                  runtimePackRequirementPlan: requirementPlan,
                  requestedAt: new Date(
                    yield* Clock.currentTimeMillis,
                  ).toISOString(),
                })
        const startsAnyway =
          planned === null &&
          priority === "work" &&
          source === undefined &&
          runsHarness &&
          chosenPlace === undefined
            ? yield* placeInUseOf(taskId, computer.computerId)
            : undefined
        const selection =
          startsAnyway === undefined
            ? planned
            : { place: startsAnyway, offer: undefined }
        const placeHost =
          remoteHost ??
          (startsAnyway?.host === undefined ||
          startsAnyway.host.computerId === computer.computerId
            ? undefined
            : startsAnyway.host.computerId)
        if (
          selection === null ||
          (selection.offer !== undefined &&
            selection.offer.targetComputer.computerId !== computer.computerId)
        )
          return null
        if (
          source !== undefined &&
          source.selectedComputerId !== computer.computerId
        )
          return yield* Effect.fail(
            new Error(
              "Task preparation cannot move an admitted Attempt to another computer.",
            ),
          )
        const offer = selection.offer
        const placedIn =
          offer === undefined
            ? undefined
            : yield* registry.resolve({
                exactBinding: {
                  providerId: offer.profile.providerId,
                  profileId: offer.profile.profileId,
                  selectedComputerId: computer.computerId,
                },
              })
        const unplaced =
          runsHarness &&
          offer === undefined &&
          chosenPlace === undefined &&
          selection.place.placeId === UNPLACED_PLACE
        const entry = unplaced
          ? { attachment: undefined, network: undefined }
          : chosenPlace === undefined
            ? ((yield* places.launchOrder(taskId))?.entries.find(
                (candidate) =>
                  candidate.choice.placeId === selection.place.placeId &&
                  (candidate.choice.host === undefined ||
                    candidate.choice.host.computerId ===
                      (placeHost ?? computer.computerId)),
              ) ??
              (source?.place === undefined
                ? undefined
                : ((yield* places.checkTask(taskId, selection.place)) ??
                  undefined)))
            : (offline?.check ??
              (yield* places.checkTask(taskId, chosenPlace)) ??
              undefined)
        if (
          entry === undefined ||
          ("refusal" in entry && entry.refusal !== null)
        )
          return null
        const declared = unplaced
          ? null
          : (offer?.profile.place ??
            ("declaration" in entry ? entry.declaration : null))
        if (declared === null && !unplaced) return null
        const placeRunsCalls =
          declared !== null && placeRunsOutsideRunner(declared)
        const managerRunner =
          chosenPlace === undefined &&
          ((taskExecutorDeclares(record?.executor).runsWithoutModel &&
            placeRunsCalls &&
            placedIn?.registration.hostProcess !== true) ||
            runsHarness)
            ? Option.some(
                yield* registry
                  .resolve({
                    exactBinding: {
                      providerId: MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
                      profileId: MANAGER_COMPUTER_RUNNER_PROFILE_ID,
                      selectedComputerId: computer.computerId,
                    },
                  })
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new Error(
                          `This computer cannot confine a Task's agent on its manager computer, so the Task does not start here: ${cause.message}`,
                        ),
                    ),
                  ),
              )
            : Option.none()
        const selected = Option.isSome(managerRunner)
          ? managerRunner.value
          : placedIn
        if (selected === undefined) return null
        const { capabilities, profile } = selected.candidate
        const defaultPlace =
          !Option.isSome(managerRunner) || !placeRunsCalls
            ? undefined
            : placeHost === undefined
              ? selection.place.placeId
              : `${selection.place.placeId}@${placeHost}`
        const standingWait =
          defaultPlace === undefined ||
          placeHost !== undefined ||
          runsHarness ||
          priority !== "work" ||
          source === undefined ||
          placedIn === undefined ||
          Option.isNone(hostBroker)
            ? null
            : yield* hostBroker.value.standingWait({
                binding: {
                  provider: placedIn.candidate.capabilities.provider,
                  profileId: placedIn.candidate.profile.profileId,
                  profileFingerprint:
                    placedIn.candidate.profile.profileFingerprint,
                  validatorFingerprint:
                    placedIn.candidate.capabilities.validatorFingerprint,
                  requirement: placedIn.candidate.profile.validatorRequirement,
                },
                spaceId: task.spaceRef.spaceId,
              })
        if (standingWait !== null) {
          yield* ensure(taskId, "prewarm").pipe(
            Effect.catchCause((cause) =>
              Effect.logInfo(
                "A Task's runner could not be warmed while its Space's macOS VM starts, so it starts once the VM is up.",
                { taskId, cause },
              ),
            ),
            Effect.forkIn(ownerScope),
          )
          return yield* new StandingPlaceNotUp({ message: standingWait })
        }
        const attemptSize = offer?.capacity.attemptSize ?? {
          cpuMillis:
            profile.placeCapabilities?.defaultAttemptCapacity?.cpuMillis ??
            1_000,
          memoryBytes:
            profile.placeCapabilities?.defaultAttemptCapacity?.memoryBytes ??
            Math.max(1, Math.floor(totalmem() / Math.max(1, cpus().length))),
          storageBytes:
            profile.placeCapabilities?.defaultAttemptCapacity?.storageBytes ??
            1,
        }
        const sharedRunner = Option.isSome(managerRunner) && runsHarness
        const warmMinutes =
          (Option.isSome(managerRunner)
            ? sharedRunner
              ? MANAGER_COMPUTER_RUNNER_WARM_MINUTES
              : declared?.warmMinutes
            : profile.place?.warmMinutes) ?? 0
        const warmLeftMillis =
          warmedAgain === undefined || always
            ? undefined
            : warmedAgain.since +
              Duration.toMillis(Duration.minutes(warmMinutes)) -
              (yield* Clock.currentTimeMillis)
        if (warmLeftMillis !== undefined && warmLeftMillis <= 0) return null
        const retain = always || warmMinutes > 0
        const idleTimeout = always
          ? Duration.infinity
          : warmLeftMillis === undefined
            ? Duration.minutes(warmMinutes)
            : Duration.millis(warmLeftMillis)
        const hostProcess = selected.registration.hostProcess === true
        if (
          warmedAgain?.finished === true &&
          (placedIn ?? selected).registration.hostProcess !== true
        )
          return null
        if (!hostProcess && task.place?.readOnly === true)
          return yield* Effect.fail(
            new Error(
              `Task ${taskId} runs read-only with a Task in a VM, whose permissions cannot be made read-only: create it without readOnly to work there.`,
            ),
          )
        const asOwner = hostProcess && profile.confinementClass === "unconfined"
        const nativeBinding = {
          provider: capabilities.provider,
          profileId: profile.profileId,
          profileFingerprint: profile.profileFingerprint,
          validatorFingerprint: capabilities.validatorFingerprint,
          requirement: profile.validatorRequirement,
        }
        const nativeArtifact =
          !hostProcess && Option.isSome(hostBroker)
            ? yield* hostBroker.value.runtimeArtifact(nativeBinding)
            : null
        if (
          !hostProcess &&
          (nativeArtifact === null ||
            Option.isNone(contents) ||
            Option.isNone(hostBroker) ||
            hostBroker.value.place === undefined)
        )
          return null
        const processor = yield* resolveCommittedProcessorExecution({
          plan: context.plan,
          processorId: executorId,
          harnessConfinement: profile.confinementClass,
        })
        if (
          !("hostEntryPath" in processor) ||
          typeof processor.hostEntryPath !== "string"
        )
          return null
        const processorEntryPath = processor.hostEntryPath
        const processorPluginId = committedProcessorPluginId({
          plan: context.plan,
          processorId: executorId,
        })
        const workspaceProvider = Option.isSome(managerRunner)
          ? undefined
          : resolveWorkspaceProvider({
              pluginRuntimeSources: context.pluginRuntimeSources,
              owner:
                placeHost === undefined && declared !== null
                  ? workspaceOwnerForFolders(
                      placeFolderMode({
                        folders: declared.folders,
                        chosen: entry.attachment?.folders,
                      }),
                    )
                  : "folder_owned",
              ...(offer === undefined
                ? {}
                : { placeProviderId: offer.profile.providerId }),
            })
        if (workspaceProvider?.kind === "unavailable") return null
        const workspaceIsolationOwner =
          workspaceProvider === undefined
            ? "folder_owned"
            : workspaceIsolationOwnerFromRuntimeSource(
                workspaceProvider.provider,
              )
        const executionDescriptor = yield* freezeNativeHarnessHostInputs({
          plan: context.plan,
          space: context.space,
          processorExecution: processor,
          processor: context.processors.find(
            (candidate) => candidate.processorId === executorId,
          ),
          nativeTools: [],
        })
        const hostContext = yield* Effect.all({
          paths: SandboxHostPathsService,
          spaces: SandboxHostSpaceRuntimeService,
        }).pipe(Effect.provide(context.sandboxHostLayer))
        const spaceRuntime = hostContext.spaces.createRuntime({
          personId: task.identity.personId,
        })
        const workspaceLayout = yield* Effect.sync(() =>
          spaceRuntime.resolveWorkspaceLayout({
            spaceId: task.spaceRef.spaceId,
          }),
        ).pipe(Effect.ensuring(Effect.sync(() => spaceRuntime.dispose())))
        const spawn = hostContext.paths.resolveInvocationRuntimeSpawnSpec()
        const launchFields = {
          owner: ownerPrincipal,
          spaceId: task.spaceRef.spaceId,
          placeId: selection.place.placeId,
          provider: capabilities.provider,
          profileId: profile.profileId,
          profileFingerprint: profile.profileFingerprint,
          validatorFingerprint: capabilities.validatorFingerprint,
          execution: execution ?? null,
          processor: executionDescriptor,
          requirements: requirementPlan.requirements,
          placeRequirements: requirementPlan.placeRequirements,
          worker:
            nativeArtifact?.manifest.identity.sha256 ??
            spawn.artifactContentAddress,
          placeSize: entry.attachment?.vmSize ?? null,
          ...(entry.attachment?.vmDiskBytes === undefined
            ? {}
            : { placeDiskBytes: entry.attachment.vmDiskBytes }),
          workspaceIsolationOwner,
        }
        const packsDigest = (yield* hostProcessFingerprint(
          canonicalJson({
            placeRequirements: requirementPlan.placeRequirements ?? null,
            sources: context.pluginRuntimeSources
              .filter(
                (entry) =>
                  (entry.runtimePacks?.length ?? 0) > 0 ||
                  entry.pluginId === (processorPluginId ?? executorId),
              )
              .map((entry) => ({
                pluginId: entry.pluginId,
                pluginKey: entry.pluginKey ?? null,
                artifactFingerprint: entry.artifactFingerprint ?? null,
                runtimePacks: entry.runtimePacks ?? null,
              }))
              .toSorted((left, right) =>
                compareCanonicalText(left.pluginId, right.pluginId),
              ),
          }),
        )).slice(7)
        const instancePlaceId = sharedRunner
          ? MANAGER_COMPUTER_RUNNER_PROVIDER_ID
          : selection.place.placeId
        const shares =
          (sharedRunner || profile.place?.sharesInstance === true) &&
          task.place?.parentWorkspace === undefined &&
          task.place?.readOnly !== true
        const confinedShare = shares && hostProcess && !asOwner
        const workerPreloads =
          shares && chosenPlace === undefined
            ? [
                {
                  entryPath: processorEntryPath,
                  localProcessorId: (
                    executionDescriptor.localProcessorId ??
                    executionDescriptor.processorId
                  ).trim(),
                  ...(executionDescriptor.providerId === undefined
                    ? {}
                    : { providerId: executionDescriptor.providerId }),
                },
              ]
            : []
        const instanceSegment = (yield* hostProcessFingerprint(
          canonicalJson({
            personId: task.identity.personId,
            owner: ownerPrincipal,
            spaceId: task.spaceRef.spaceId,
            placeId: instancePlaceId,
            computerId: computer.computerId,
          }),
        )).slice(7)
        const workerLineage = (yield* hostProcessFingerprint(
          canonicalJson({
            instanceSegment,
            placeId: selection.place.placeId,
            processor: processorPluginId ?? executorId,
          }),
        )).slice(7)
        const instanceKey =
          shares && !confinedShare
            ? `shared:${(yield* hostProcessFingerprint(
                canonicalJson({
                  personId: task.identity.personId,
                  owner: ownerPrincipal,
                  spaceId: task.spaceRef.spaceId,
                  placeId: instancePlaceId,
                  computerId: computer.computerId,
                  profileFingerprint: profile.profileFingerprint,
                  worker: launchFields.worker,
                }),
              )).slice(7)}`
            : undefined
        const sharedTasks = [INSTANCE_TASK_FOLDERS, instanceSegment].join("/")
        const placeFolders = path.join(
          context.runtimeRoots.workspacesRoot,
          "task-places",
        )
        const instanceFolder = path.join(placeFolders, instanceSegment)
        const spareLineage = canonicalJson({
          instance: confinedShare ? sharedTasks : (instanceKey ?? null),
          harness: executorId,
        })
        const spare =
          chosenPlace === undefined &&
          shares &&
          priority === "work" &&
          source?.sessionDigest !== undefined &&
          task.attempts.length <= 1 &&
          (yield* runtime.current(taskId)) === null
            ? spares.get(spareLineage)
            : undefined
        const spareTaken =
          spare !== undefined && spare.digest === source?.sessionDigest
            ? yield* Effect.gen(function* () {
                const taken = yield* spare.take
                if (taken === undefined) return undefined
                if (yield* folders.adoptTaskFolder(taskId, taken.folder))
                  return taken
                yield* taken.giveBack
                return undefined
              }).pipe(Effect.uninterruptible)
            : undefined
        const followsDefault =
          execution !== undefined &&
          canonicalJson(execution) ===
            canonicalJson(
              Option.getOrNull(
                yield* spaceDefaultExecution({ defaults, catalog }).pipe(
                  Effect.option,
                ),
              ),
            )
        const teachesSpare =
          shares &&
          sharedRunner &&
          followsDefault &&
          task.instructions === undefined &&
          record?.declaration === undefined
        const taskSegment = (yield* hostProcessFingerprint({
          taskId: slot,
          owner: ownerPrincipal,
        })).slice(7)
        const standingPlace =
          !hostProcess &&
          Option.isSome(hostBroker) &&
          (yield* hostBroker.value.standing(nativeBinding)) !== null
        const vmTasks = hostProcess
          ? undefined
          : [
              INSTANCE_TASK_FOLDERS,
              (yield* hostProcessFingerprint(
                canonicalJson({
                  personId: task.identity.personId,
                  owner: ownerPrincipal,
                  spaceId: task.spaceRef.spaceId,
                  placeId: selection.place.placeId,
                  computerId: computer.computerId,
                  with:
                    profile.place?.sharesInstance === true || standingPlace
                      ? null
                      : vm === undefined
                        ? taskId
                        : `vm:${vm}`,
                }),
              )).slice(7),
            ].join("/")
        const instanceTasks = sharedRunner
          ? undefined
          : confinedShare
            ? sharedTasks
            : vmTasks
        if (instanceTasks !== undefined && chosenPlace === undefined)
          yield* folders.adoptTaskFolder(
            taskId,
            [instanceTasks, taskSegment].join("/"),
          )
        const adopted =
          chosenPlace === undefined
            ? yield* folders.adoptedTaskFolder(taskId)
            : instanceTasks === undefined
              ? null
              : [instanceTasks, taskSegment].join("/")
        const adoptedShared =
          confinedShare && adopted?.startsWith(`${sharedTasks}/`) === true
        const taskRoot = confinedShare
          ? path.join(
              instanceFolder,
              adoptedShared && adopted !== null
                ? adopted.slice(sharedTasks.length + 1)
                : taskSegment,
            )
          : path.join(placeFolders, adopted ?? taskSegment)
        const taskFolders =
          placeCannot(profile.place ?? null, ["task_folders"]) === undefined
        const workspace = {
          primaryDir:
            asOwner && taskFolders
              ? (workspaceLayout.primaryWorkspaceRoot ??
                path.join(taskRoot, TASK_WORKSPACE))
              : path.join(taskRoot, TASK_WORKSPACE),
          processorDir: path.join(taskRoot, TASK_PROCESSOR),
          extraDir: path.join(taskRoot, TASK_EXTRA),
        }
        const linked = !asOwner && workspaceIsolationOwner === "folder_owned"
        const ownWorkspaceBindings = yield* Effect.forEach(
          task.folderBindings.bindings.filter(
            (binding) =>
              binding.kind === "workspace" &&
              (binding.status === "active" || binding.status === "released"),
          ),
          (binding) =>
            Schema.decodeUnknownEffect(WorkspaceTaskFolderBindingSchema)(
              binding,
            ),
        )
        const workspaceBindings = ownWorkspaceBindings.filter(
          (binding) => binding.status === "active",
        )
        const identity = yield* hostProcessFingerprint(
          canonicalJson({
            ...(hostProcess
              ? launchFields
              : vmPlaceLaunchAcrossBuilds(launchFields)),
            taskId,
            defaultPlace: defaultPlace ?? null,
            network: placeNetworkMode(entry.network),
            workspace,
            folders:
              linked || asOwner
                ? {
                    bindings: ownWorkspaceBindings
                      .map((binding) => ({
                        folderId: binding.folderId,
                        access: binding.access,
                        kindId: binding.registration.source.kindId,
                        destination: binding.registration.destination.spaceId,
                        custody: binding.registration.custody.spaceId,
                        visibility: binding.registration.visibility,
                      }))
                      .sort((left, right) =>
                        compareCanonicalText(left.folderId, right.folderId),
                      ),
                  }
                : undefined,
          }),
        )
        const instanceDir = confinedShare
          ? instanceFolder
          : instanceKey === undefined
            ? workspace.processorDir
            : path.join(
                context.runtimeRoots.workspacesRoot,
                "instances",
                instanceKey.slice("shared:".length),
              )
        const current = yield* keptFor(slot, "prewarm")
        if (from !== null)
          preparedFrom.set(taskId, {
            standing: from.standing,
            turn: turnPreparedFrom({
              held: from.held,
              rules: space.rulesVersionId,
              execution: canonicalJson(execution ?? null),
              executorId,
              llmProcessorIds: canonicalJson(source?.llmProcessorIds ?? []),
              folderSources: canonicalJson(packSource.folderSources),
              placeId: selection.place.placeId,
              providerId:
                offer?.profile.providerId ?? capabilities.provider.providerId,
              profileId: offer?.profile.profileId ?? profile.profileId,
            }),
          })
        if (
          current !== null &&
          current.selection.identity === identity &&
          (priority !== "work" || (yield* current.promote))
        ) {
          yield* runtime.setRetention(slot, retain, idleTimeout)
          return current
        }
        const preparation: PlacePreparationDraft = {
          taskId: slot,
          spaceId: task.spaceRef.spaceId,
          ownerPrincipal,
          identity,
          placeId: selection.place.placeId,
          provider: capabilities.provider,
          profileId: profile.profileId,
          profileFingerprint: profile.profileFingerprint,
          networkPosture: entry.network ?? SPACE_NETWORK_POSTURE_DEFAULT,
          expiresAtEpochMs:
            (yield* Clock.currentTimeMillis) + PREPARATION_LEASE_MS,
        }
        if (entry.attachment?.vmSize !== undefined)
          preparation.placeSize = entry.attachment.vmSize
        if (entry.attachment?.vmDiskBytes !== undefined)
          preparation.placeDiskBytes = entry.attachment.vmDiskBytes
        const supplyTarget =
          hostProcess || offer === undefined
            ? undefined
            : yield* runtimePackPlaceGuestSupplyTarget({
                targetComputer: offer.targetComputer,
                providerId: capabilities.provider.providerId,
                providerFingerprint: capabilities.provider.providerFingerprint,
                profileId: profile.profileId,
                profileFingerprint: profile.profileFingerprint,
                runtimePackSupplyBoundary: profile.runtimePackSupplyBoundary,
                runtimePackGuestSupply: profile.runtimePackGuestSupply,
              })
        const hostCapacity = hostProcess
          ? {}
          : Option.isSome(hostBroker) && hostBroker.value.place !== undefined
            ? yield* hostBroker.value.place
                .capacity({
                  binding: nativeBinding,
                  preparation,
                })
                .pipe(
                  Effect.map((found) =>
                    found === null
                      ? null
                      : { active: found.active, charge: found },
                  ),
                )
            : null
        if (hostCapacity === null) return null
        const prepare = Effect.gen(function* () {
          const beingPrepared = yield* PlaceBeingPrepared
          const recordInput = {
            taskId: slot,
            providerId: capabilities.provider.providerId,
            profileId: profile.profileId,
            workspaceIsolationOwner,
            bindingFingerprint: identity,
          }
          const found = yield* repository.prepare(recordInput)
          const record =
            found.preparation === undefined
              ? found
              : yield* repository
                  .beginRelease({ binding: found.binding })
                  .pipe(
                    Effect.andThen(
                      repository.completeRelease({ binding: found.binding }),
                    ),
                    Effect.andThen(repository.prepare(recordInput)),
                  )
          yield* Effect.addFinalizer(() =>
            repository
              .beginRelease({ binding: record.binding })
              .pipe(
                Effect.andThen(
                  repository.completeRelease({ binding: record.binding }),
                ),
                Effect.orDie,
              ),
          )
          yield* repository.bindPreparation({
            binding: record.binding,
            preparation,
            recoveryHandle: null,
            ready: false,
          })
          for (const directory of Object.values(workspace))
            yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
          const runnerPacks =
            chosenPlace !== undefined &&
            hostProcess &&
            supplyTarget === undefined
              ? yield* runnerPacksFor(
                  taskId,
                  requirementPlan,
                  identity,
                  preparation,
                )
              : undefined
          const runtimePacks =
            runnerPacks ??
            (yield* packs.prepare({
              ...packSource,
              conversationProcessIdentity: identity,
              selectedComputerId: computer.computerId,
              preparation,
              supplyTarget,
              placePluginId: selected.registration.pluginId,
              guestCopyRoots: profile.runtimePackGuestCopyRoots,
            }))
          const apiDirectory = yield* fs.realPath(workspace.extraDir)
          const apiContextPath = path.join(apiDirectory, "attempt.json")
          const apiClientPath = path.join(apiDirectory, "outer")
          yield* fs.remove(apiContextPath, { force: true })
          yield* fs.remove(apiClientPath, { force: true })
          const inherited = {
            OUTER_API_CLIENT: apiClientPath,
            OUTER_API_PROCESS_CONTEXT: apiContextPath,
          }
          const launchDeclaration = yield* asOwner
            ? ownPlaceLaunchDeclaration({
                account: yield* placeRunsNothing(profile.place ?? null)
                  ? resolveHostAccount(yield* ownerAccounts.current())
                  : resolveHostLoginAccount(
                      yield* ownerAccounts.current(),
                    ).pipe(Effect.provideService(FileSystem.FileSystem, fs)),
                personPath: yield* sessionServices.personPath,
                taskApi: shares
                  ? undefined
                  : { inherited, clientDirectory: apiDirectory },
              })
            : isolatedLaunchDeclaration(inherited)
          const launchPayload: HostProcessPlacePayload = {
            kind: "runtime_executable_internal",
            mode: "invocation-runtime",
            options: {
              cwd: shares ? path.dirname(taskRoot) : workspace.primaryDir,
              environmentProjection: yield* executable.environmentProjection(
                asOwner ? "ambient_login_shell_bootstrap" : "isolated_cell",
                launchDeclaration,
              ),
              admission: {
                schemaVersion: RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION,
                protocolVersion: "1.0.0",
                mode: "invocation-runtime",
                parentExecutable:
                  nativeArtifact?.manifest.identity ?? executable.identity,
                artifactContentAddress:
                  nativeArtifact?.manifest.identity.sha256 ??
                  spawn.artifactContentAddress,
                authority: {
                  kind: "processor-session",
                  taskId: slot,
                  identity,
                  spaceId: task.spaceRef.spaceId,
                  ownerPrincipal,
                },
                grant: {
                  grantId: `place:${identity}`,
                  permissions: [
                    runtimeExecutableInternalModePermission(
                      "invocation-runtime",
                    ),
                  ],
                  reaches: [
                    {
                      kind: "artifact",
                      contentAddress:
                        nativeArtifact?.manifest.identity.sha256 ??
                        spawn.artifactContentAddress,
                    },
                  ],
                },
                transport: {
                  kind: "inherited-authenticated-pipe",
                  controlDescriptor: 3,
                  inputDescriptor: 0,
                  outputDescriptor: 1,
                  errorDescriptor: 2,
                },
                cancellation: {
                  cancellationId: `place:${identity}`,
                  deadlineEpochMs: null,
                },
                hostAuthentication: {
                  nonce: yield* effectCrypto.randomUUIDv4,
                  oneTimeToken: yield* effectCrypto.randomUUIDv4,
                },
                execution: {
                  kind: "builtin",
                  environment: preloadedExecutorsEnvironment(workerPreloads),
                },
              },
            },
            allowedReadPaths: [],
            allowedWritePaths: [],
            allowedExecutablePaths: [],
            runtimePackStore: runtimePackContentRoot(
              path,
              runtimePackStoreRoot(path),
            ),
          }
          const vmStep = (name: string) =>
            Effect.withSpan(`task.invocation.native.vm.${name}`, {
              attributes: { taskId },
            })
          const taskNative =
            nativeArtifact !== null &&
            Option.isSome(hostBroker) &&
            hostBroker.value.place !== undefined &&
            Option.isSome(contents)
              ? yield* Effect.gen(function* () {
                  const content = folders.heldContentStore(
                    taskId,
                    contents.value,
                  )
                  const nativeFolderDirectory =
                    linked && workspaceBindings.length > 0
                      ? (yield* folderWorkspaceExecutionDirectory({
                          taskId,
                          bindingRevision: task.folderBindings.revision,
                          primaryFolderId: task.folderBindings.primaryFolderId,
                          links: yield* folders.taskFolderLinks(
                            ownerPrincipal,
                            {
                              taskId,
                              bindings: workspaceBindings,
                              folderViews: placeFolderViews(
                                profile.place ?? null,
                              ),
                            },
                          ),
                        }).pipe(vmStep("capture_folders"))).executionDirectory
                      : undefined
                  const directories = [
                    {
                      hostPath: workspace.primaryDir,
                      targetPath: "/workspace/task-preparation",
                      access: "read_write" as const,
                    },
                    {
                      hostPath: workspace.extraDir,
                      targetPath: "/workspace/task-extra",
                      access: "read_write" as const,
                    },
                  ]
                  const taskFolder = (yield* folders.taskFolder(taskId)).folder
                  const adoptedFolder = yield* folders.adoptedTaskFolder(taskId)
                  const nativeWorkspace: PlaceAttemptWorkspace = {
                    folderExecutionDirectory: nativeFolderDirectory,
                    hostBinding: {
                      cwd: workspace.primaryDir,
                      allowedReadPaths: [],
                      allowedWritePaths: [],
                      environment: {},
                      mounts: directories,
                    },
                    logicalWorkspaces: [],
                  }
                  return {
                    artifact: nativeArtifact,
                    host: hostBroker.value.place!,
                    content,
                    workspace: nativeWorkspace,
                    instanceFolder:
                      vmTasks !== undefined &&
                      adoptedFolder?.startsWith(`${vmTasks}/`) === true
                        ? path.dirname(taskFolder)
                        : taskFolder,
                  }
                }).pipe(vmStep("capture"))
              : undefined
          const vmKey =
            vmTasks === undefined
              ? undefined
              : `vm:${(yield* hostProcessFingerprint(
                  canonicalJson({
                    tasks: vmTasks,
                    profileFingerprint: profile.profileFingerprint,
                    worker: launchFields.worker,
                    networkPosture: placeNetworkMode(
                      preparation.networkPosture,
                    ),
                    ...(standingPlace ? { task: taskSegment } : {}),
                  }),
                )).slice(7)}`
          if (vmKey !== undefined) yield* runtime.closeInstance(vmKey)
          let openedVm = false
          const startVm =
            taskNative === undefined || vmKey === undefined
              ? undefined
              : Effect.gen(function* () {
                  const vmInstance = (
                    key: string,
                    retainFor: Effect.Effect<Duration.Duration>,
                  ) =>
                    runtime.instance({
                      key,
                      retainFor,
                      capacity: {
                        host: computer.computerId,
                        source: capabilities.provider.providerId,
                        ...hostCapacity,
                      },
                      open: Effect.gen(function* () {
                        openedVm = true
                        const vmOpenedAt = yield* Clock.currentTimeMillis
                        yield* fs.makeDirectory(taskNative.instanceFolder, {
                          recursive: true,
                          mode: 0o700,
                        })
                        const setupKey = {
                          spaceId: task.spaceRef.spaceId,
                          placeId: selection.place.placeId,
                        }
                        const setupPlan = Option.isSome(vmSetups)
                          ? yield* vmSetups.value.plan({
                              ...setupKey,
                              guestTarget:
                                profile.runtimePackGuestSupply?.guestTarget ??
                                null,
                            })
                          : null
                        if (setupPlan !== null && Option.isSome(vmSetups)) {
                          yield* vmSetups.value.admit({
                            ...setupKey,
                            plan: setupPlan,
                          })
                          yield* vmSetups.value.rememberLaunchContext({
                            spaceId: task.spaceRef.spaceId,
                            context: {
                              binding: nativeBinding,
                              guestTarget:
                                profile.runtimePackGuestSupply?.guestTarget ??
                                null,
                              placeId: setupKey.placeId,
                              ownerPrincipal,
                              personId: task.identity.personId,
                              directNetwork:
                                profile.claims.network.direct === "ambient",
                            },
                          })
                        }
                        const setupScope = yield* Scope.make()
                        yield* Effect.addFinalizer(() =>
                          Scope.close(setupScope, Exit.void),
                        )
                        const setupEgress =
                          Option.isSome(egressBroker) &&
                          Option.isSome(repositoryRoutes) &&
                          Option.isSome(hostBroker) &&
                          (yield* hostBroker.value.supportsExecEgress(
                            nativeBinding,
                          )) &&
                          (yield* hostBroker.value.vmSetupEgress(
                            nativeBinding,
                          )) === "brokered"
                            ? yield* bindVmSetupEgress({
                                broker: egressBroker.value,
                                fileSystem: fs,
                                binding: {
                                  cellId: record.binding.placeId,
                                  egressAttemptId: `place-setup:${identity}`,
                                  attemptId: `place-setup:${identity}`,
                                },
                                taskId,
                                spaceId: task.spaceRef.spaceId,
                                personId: task.identity.personId,
                                enforcement: cellEgressEnforcement({
                                  ownPlace: false,
                                  networkPosture: preparation.networkPosture,
                                  directNetwork:
                                    profile.claims.network.direct === "ambient",
                                }),
                              })
                            : null
                        if (setupEgress !== null)
                          yield* Scope.addFinalizer(
                            setupScope,
                            setupEgress.release,
                          )
                        yield* Effect.annotateCurrentSpan({
                          setupReadyMs:
                            (yield* Clock.currentTimeMillis) - vmOpenedAt,
                        })
                        const nativePreparation: PlaceHostPreparation = {
                          binding: nativeBinding,
                          preparation,
                          place: record.binding,
                          artifact: taskNative.artifact,
                          runtimeAdmission: launchPayload.options.admission,
                          content: taskNative.content,
                          workspace: taskNative.workspace,
                          instanceFolder: taskNative.instanceFolder,
                          guestPackCopies: runtimePacks.guestPackCopies,
                          ...("guestPackCopiesWhenNeeded" in runtimePacks &&
                          runtimePacks.guestPackCopiesWhenNeeded !== undefined
                            ? {
                                guestPackCopiesWhenNeeded:
                                  runtimePacks.guestPackCopiesWhenNeeded,
                              }
                            : {}),
                          holdsWhileShared:
                            chosenPlace === undefined && priority === "work",
                        }
                        const withEgress =
                          setupEgress === null
                            ? nativePreparation
                            : {
                                ...nativePreparation,
                                preparationEgress: setupEgress.egress,
                              }
                        const withSetup =
                          setupPlan !== null && Option.isSome(vmSetups)
                            ? {
                                ...withEgress,
                                setup: {
                                  plan: setupPlan,
                                  ownerPrincipalRef:
                                    canonicalJson(ownerPrincipal),
                                  setupEgress: setupEgress?.egress,
                                  setupEgressReceipts: setupEgress?.receipts,
                                  report: (
                                    outcome: Parameters<
                                      NonNullable<
                                        PlaceHostPreparation["setup"]
                                      >["report"]
                                    >[0],
                                    reported?: Parameters<
                                      NonNullable<
                                        PlaceHostPreparation["setup"]
                                      >["report"]
                                    >[1],
                                  ) =>
                                    vmSetups.value.report({
                                      key: setupKey,
                                      plan: setupPlan,
                                      outcome,
                                      receipts: reported ?? [],
                                    }),
                                  joinBuild: vmSetups.value.joinBuild,
                                  snapshotMissing: vmSetups.value
                                    .expire(setupKey)
                                    .pipe(
                                      Effect.flatMap((expired) =>
                                        expired
                                          ? Effect.fail(
                                              placeError({
                                                code: "profile_unavailable",
                                                retryable: true,
                                                message:
                                                  "This Space's VM setup is not built for this VM, so it is being set up and the Task is placed again.",
                                              }),
                                            )
                                          : Effect.void,
                                      ),
                                    ),
                                },
                              }
                            : withEgress
                        const vmSpareSlot = vmSpareSlotOf({
                          personId: task.identity.personId,
                          owner: ownerPrincipal,
                          spaceId: task.spaceRef.spaceId,
                          placeId: selection.place.placeId,
                          computerId: computer.computerId,
                        })
                        const vmSpareDigest = spareDigestOf({
                          record: {
                            preparation,
                            guestPackCopyDigests:
                              runtimePacks.guestPackCopies.map(
                                (copy) => copy.copyDigest,
                              ),
                          },
                          worker: launchFields.worker,
                        })(setupPlan?.planDigest ?? null)
                        const parkedSpare = vmSpares.get(vmSpareSlot)
                        if (
                          parkedSpare !== undefined &&
                          parkedSpare.digest !== vmSpareDigest
                        )
                          yield* parkedSpare.close
                        const spareCheck =
                          parkedSpare?.digest === vmSpareDigest
                            ? yield* parkedSpare.claimableBy(
                                task.rootRef.taskId,
                              )
                            : undefined
                        const spareClaim = spareCheck?.outcome
                        if (
                          (spareClaim === "stale" ||
                            spareClaim === "timed_out") &&
                          parkedSpare !== undefined
                        ) {
                          yield* parkedSpare.closeAside
                          yield* Effect.logInfo(
                            spareClaim === "timed_out"
                              ? "What a spare VM holds could not be checked against this Task in time, so the spare was closed with its contents and the Task starts a VM of its own."
                              : "A spare VM held a Folder its Space no longer prewarms, so it was closed with its contents and the Task starts a VM of its own.",
                            { code: "vm_spare_prewarm_changed", taskId },
                          )
                        }
                        if (
                          spareClaim === "outside_scope" ||
                          spareClaim === "unread"
                        )
                          yield* Effect.logInfo(
                            spareClaim === "unread"
                              ? "What the Space prewarms could not be read at this claim, so the Task starts a VM of its own and the spare stays parked."
                              : "A spare VM holds a prewarmed Folder outside this Task's Folder scope, so the Task starts a VM of its own.",
                            { code: "vm_spare_prewarm_not_granted", taskId },
                          )
                        const takenSpare =
                          spareCheck?.outcome === "claimable" &&
                          parkedSpare !== undefined
                            ? yield* parkedSpare.take(spareCheck.checked)
                            : undefined
                        if (
                          spareCheck?.outcome === "claimable" &&
                          takenSpare === undefined
                        )
                          yield* Effect.logInfo(
                            "A spare VM changed after this Task checked it, given another prewarmed Folder or closed, so the Task starts a VM of its own.",
                            { code: "vm_spare_prewarm_not_granted", taskId },
                          )
                        const claimed =
                          takenSpare === undefined
                            ? null
                            : yield* Effect.gen(function* () {
                                yield* Effect.addFinalizer(() =>
                                  Scope.close(takenSpare.held, Exit.void),
                                )
                                const fromSpare = yield* takenSpare.spare
                                  .claim(withSetup)
                                  .pipe(
                                    vmStep("spare_claim"),
                                    Effect.catchCause((cause) =>
                                      Effect.logWarning(
                                        "A spare VM could not take this Task, so it starts a VM of its own.",
                                        {
                                          code: "vm_spare_claim_failed",
                                          taskId,
                                          cause: Cause.pretty(cause),
                                        },
                                      ).pipe(Effect.as(null)),
                                    ),
                                    Effect.ensuring(
                                      Scope.close(takenSpare.lease, Exit.void),
                                    ),
                                  )
                                if (fromSpare === null)
                                  yield* Scope.close(takenSpare.held, Exit.void)
                                return fromSpare
                              })
                        const prepareWithRoom = (): Effect.Effect<
                          PlaceHostPrepared,
                          PlaceError,
                          Scope.Scope
                        > =>
                          taskNative.host.prepare(withSetup).pipe(
                            Effect.catchIf(
                              (error) => error.code === "resource_exhausted",
                              (error) =>
                                runtime
                                  .reclaimIdle(
                                    computer.computerId,
                                    capabilities.provider.providerId,
                                  )
                                  .pipe(
                                    Effect.flatMap((reclaimed) =>
                                      reclaimed
                                        ? prepareWithRoom()
                                        : Effect.fail(error),
                                    ),
                                  ),
                            ),
                          )
                        const prepared = yield* (
                          claimed === null
                            ? prepareWithRoom()
                            : Effect.succeed(claimed)
                        ).pipe(
                          Effect.ensuring(Scope.close(setupScope, Exit.void)),
                          vmStep("host_prepare"),
                        )
                        yield* repository
                          .bindPreparation({
                            binding: record.binding,
                            preparation,
                            recoveryHandle: yield* Schema.decodeUnknownEffect(
                              GatewayJsonValueSchema,
                            )(prepared.physical.recoveryHandle),
                            ready: false,
                          })
                          .pipe(vmStep("bind"))
                        const worker = yield* openExecutorWorker({
                          channel: yield* channelForPhysicalResource(
                            prepared.physical,
                            DEFAULT_RUNNER_TRANSPORT_POLICY,
                          ),
                        }).pipe(vmStep("worker_open"))
                        yield* Effect.addFinalizer(() =>
                          worker.close.pipe(
                            Effect.timeout("10 seconds"),
                            Effect.ignore,
                          ),
                        )
                        const {
                          taskId: _spareTaskId,
                          identity: _spareIdentity,
                          ...sparePreparation
                        } = preparation
                        const sparePluginId = selected.registration.pluginId
                        const spareCapacity = {
                          host: computer.computerId,
                          source: capabilities.provider.providerId,
                          ...hostCapacity,
                        }
                        const spareSetup = {
                          ...setupKey,
                          guestTarget:
                            profile.runtimePackGuestSupply?.guestTarget ?? null,
                        }
                        const templateRecord: VmSpareTemplateRecord = {
                          slot: vmSpareSlot,
                          spaceId: setupKey.spaceId,
                          placeId: setupKey.placeId,
                          guestTarget: spareSetup.guestTarget,
                          pluginId: sparePluginId ?? null,
                          binding: nativeBinding,
                          preparation: sparePreparation,
                          guestPackCopyDigests:
                            runtimePacks.guestPackCopies.map(
                              (copy) => copy.copyDigest,
                            ),
                        }
                        const template: VmSpareTemplate = {
                          slot: vmSpareSlot,
                          setup: {
                            ...spareSetup,
                            planDigest: setupPlan?.planDigest ?? null,
                          },
                          capacity: spareCapacity,
                          pluginId: sparePluginId,
                          digestOf: spareDigestOf({
                            record: templateRecord,
                            worker: launchFields.worker,
                          }),
                          prewarmBy: ownSparePrewarmBy(
                            ownerPrincipal,
                            task.identity.personId,
                          ),
                          start: startSpareFrom({
                            spare: taskNative.host.spare,
                            record: templateRecord,
                            artifact: taskNative.artifact,
                            crypto: effectCrypto,
                          }),
                        }
                        yield* rememberVmSpareTemplate(templateRecord)
                        vmSpareTemplates.set(vmSpareSlot, template)
                        yield* fillVmSpare({
                          slot: vmSpareSlot,
                          digest: vmSpareDigest,
                          setup: template.setup,
                          capacity: spareCapacity,
                          pluginId: sparePluginId,
                          after: SPARE_FILL_AFTER_TASK_VM,
                          prewarmBy: template.prewarmBy,
                          visit: true,
                          start: template.start(setupPlan),
                        })
                        const sharedEgress = Option.isSome(egressBroker)
                          ? yield* egressBroker.value.share
                          : undefined
                        if (
                          sharedEgress !== undefined &&
                          prepared.networkCard !== undefined
                        )
                          yield* writeNetworkCardEgress({
                            egressFile: prepared.networkCard.egressFile,
                            card: yield* sharedEgress.card({
                              key: prepared.networkCard.egressFile,
                              cellId: record.binding.placeId,
                              spaceId: task.spaceRef.spaceId,
                              personId: task.identity.personId,
                            }),
                          }).pipe(
                            Effect.provideService(FileSystem.FileSystem, fs),
                          )
                        return {
                          physical: prepared.physical,
                          launchPayload,
                          worker,
                          slot: yield* slotOf(key, preparation),
                          native: prepared,
                          ...(sharedEgress === undefined
                            ? {}
                            : { egress: sharedEgress }),
                          execEgressHeld:
                            prepared.execEgressPorts ?? new Set<number>(),
                        }
                      }).pipe(
                        vmStep("open"),
                        Effect.provide(services),
                        Effect.mapError((cause) =>
                          cause instanceof Error
                            ? cause
                            : new Error(String(cause)),
                        ),
                      ),
                    })
                  const joining = yield* Scope.fork(yield* Effect.scope)
                  const joined = yield* vmInstance(
                    vmKey,
                    Effect.succeed(Duration.zero),
                  ).pipe(Scope.provide(joining))
                  if (openedVm || joined.native === undefined) return joined
                  const shared = yield* joined.native
                    .share({
                      taskId,
                      workspace: taskNative.workspace,
                      guestPackCopies: runtimePacks.guestPackCopies,
                    })
                    .pipe(Effect.result)
                  if (shared._tag === "Success") {
                    yield* Scope.addFinalizer(joining, shared.success)
                    return joined
                  }
                  yield* Scope.close(joining, Exit.void)
                  yield* Effect.logWarning(
                    "A Task created with another Task cannot run in that Task's VM, because the VM cannot share what this Task reads, so it runs in a VM of its own.",
                    { taskId, cause: shared.failure.message },
                  )
                  return yield* vmInstance(
                    `${vmKey}:${taskSegment}`,
                    Effect.succeed(Duration.zero),
                  )
                })
          const instanceBase = {
            taskId,
            spaceId: task.spaceRef.spaceId,
            personId: task.identity.personId,
            ownerPrincipal,
            computerId: computer.computerId,
            ...(placeHost === undefined ? {} : { placeComputerId: placeHost }),
            binding: record.binding,
            preparation,
            resolved: selected,
            profile,
            attemptSize,
            launchPayload,
            nativeArtifact,
            apiContextPath,
            apiClientPath,
            packs: {
              binding: runtimePacks.binding.resolution,
              broker: runtimePacks.broker,
            },
          }
          const spareCapacity = {
            host: computer.computerId,
            source: capabilities.provider.providerId,
            ...hostCapacity,
          }
          if (hostProcess) {
            const ownTaskFolder = (yield* folders.taskFolder(taskId)).folder
            const ownTasks = adoptedShared
              ? path.dirname(ownTaskFolder)
              : undefined
            const sessions = yield* makeHostSessions({
              instance: instanceBase,
              workspace,
              services: sessionServices,
              folders: {
                instance: confinedShare
                  ? instanceFolder
                  : asOwner
                    ? instanceDir
                    : taskRoot,
                tasks: ownTasks,
                taskRoot,
                custody: folders.custodyRoot,
              },
              shares,
              instanceOf: (shared) =>
                runtime.instance({
                  key: shared.key,
                  hosts: {
                    pluginId: processorPluginId,
                    spaceId: task.spaceRef.spaceId,
                  },
                  ...(always || shared.generation === undefined
                    ? {}
                    : {
                        generation: {
                          lineage: workerLineage,
                          generation: shared.generation,
                          taskId: slot,
                          profile: profile.profileFingerprint,
                          packs: {
                            processor: processorPluginId ?? executorId,
                            digest: packsDigest,
                          },
                          followedRules: space.rulesVersionId,
                        },
                      }),
                  retainFor: Effect.succeed(
                    shared.keptFor ??
                      (shares ? Duration.minutes(warmMinutes) : Duration.zero),
                  ),
                  capacity: spareCapacity,
                  open: sharedInstance({
                    key: shared.key,
                    preparation,
                    placeId: selection.place.placeId,
                    open: shared.open,
                  }),
                }),
              invalidate: beingPrepared.retire,
              spare: spareTaken,
              ...(confinedShare
                ? {
                    remember: (launched: {
                      readonly key: string
                      readonly confinement: SpaceWorkerTemplate["confinement"]
                      readonly sessionPorts: number
                    }) =>
                      spaceWorkers.remember({
                        own: ownTaskFolder,
                        tasks: ownTasks,
                      })({
                        key: launched.key,
                        lineage: workerLineage,
                        personId: task.identity.personId,
                        computerId: computer.computerId,
                        pluginId: processorPluginId,
                        warmMinutes,
                        capacity: spareCapacity,
                        preparation: {
                          spaceId: preparation.spaceId,
                          ownerPrincipal: preparation.ownerPrincipal,
                          placeId: preparation.placeId,
                          provider: preparation.provider,
                          profileId: preparation.profileId,
                          profileFingerprint: preparation.profileFingerprint,
                          networkPosture: preparation.networkPosture,
                          ...(preparation.placeSize === undefined
                            ? {}
                            : {
                                placeSize: preparation.placeSize,
                              }),
                        },
                        artifactContentAddress: spawn.artifactContentAddress,
                        instanceFolder,
                        confinement: launched.confinement,
                        sessionPorts: launched.sessionPorts,
                        preloads: workerPreloads,
                      }),
                  }
                : {}),
            })
            if (spareTaken !== undefined)
              yield* Effect.addFinalizer(() => spareTaken.unspare)
            yield* repository.bindPreparation({
              binding: record.binding,
              preparation,
              recoveryHandle: null,
              ready: true,
            })
            return {
              fromSpare: spareTaken !== undefined,
              binding: record.binding,
              spaceId: task.spaceRef.spaceId,
              apiContextPath,
              selection: preparation,
              defaultPlace:
                defaultPlace === undefined
                  ? null
                  : {
                      name: defaultPlace,
                      computer: placeHost ?? null,
                      declaration:
                        "declaration" in entry ? entry.declaration : null,
                    },
              processorPluginId,
              identity,
              workspace,
              instanceDir,
              profile,
              packs: runtimePacks,
              execution: sessions.execution,
              openPlace: (place: Parameters<typeof sessions.openPlace>[0]) =>
                sessions
                  .openPlace(place)
                  .pipe(Effect.provideService(Crypto.Crypto, effectCrypto)),
              unreachableServices: sessions.unreachableServices,
              workerLostDuring: sessions.workerLostDuring,
              ...(teachesSpare
                ? {
                    spares: (opened: TaskPlaceSpareTeacher) =>
                      opened.holds !== "one" ||
                      (opened.attempts > 1 &&
                        (opened.by === "work" || opened.foldersOfItsOwn))
                        ? Effect.void
                        : Effect.all([
                            sessions.execution,
                            sessions.placed,
                          ]).pipe(
                            Effect.flatMap(([execution, instance]) =>
                              execution === null
                                ? Effect.void
                                : fillSpare({
                                    instance,
                                    lineage: spareLineage,
                                    worker: execution.worker,
                                    from: opened.sessionId,
                                    digest: opened.digest,
                                    capacity: spareCapacity,
                                    placesRoot: confinedShare
                                      ? instanceFolder
                                      : placeFolders,
                                    adoptedUnder: confinedShare
                                      ? sharedTasks
                                      : undefined,
                                    ports: sessions.sparePorts,
                                    replaces:
                                      opened.by === "work" ||
                                      opened.attempts <= 1,
                                    besideAtMost:
                                      opened.attempts <= 1
                                        ? Number.POSITIVE_INFINITY
                                        : SPARES_TAUGHT_BY_WARMS - 1,
                                    spaceId: task.spaceRef.spaceId,
                                  }),
                            ),
                          ),
                  }
                : {}),
              openSession: (open: TaskPlaceSessionOpen) =>
                sessions
                  .openSession(open)
                  .pipe(Effect.provideService(Crypto.Crypto, effectCrypto)),
            }
          }
          if (startVm !== undefined && taskNative !== undefined) {
            const started = yield* Deferred.make<PlaceInstance, Error>()
            const vmUp = Deferred.await(started)
            const vmPlaceEgress = (chosen: {
              readonly taskId: string
              readonly key: string
            }) =>
              vmUp.pipe(
                Effect.orElseSucceed(() => undefined),
                Effect.flatMap((vm) =>
                  vm?.egress === undefined || Option.isNone(egressBroker)
                    ? Effect.succeed(undefined)
                    : keptVmPlaceLaunch(vm.egress, vm.native, chosen).pipe(
                        Effect.flatMap((kept) =>
                          listenCellEgressLaunch({
                            broker: egressBroker.value,
                            shared: kept.shared,
                          }).pipe(
                            Effect.map((listened) => ({
                              listened,
                              port: kept.port,
                            })),
                          ),
                        ),
                        Effect.provideService(FileSystem.FileSystem, fs),
                        Effect.provideService(Path.Path, path),
                        Effect.mapError((cause) =>
                          placeError({
                            code: "launch_failed",
                            message: `The VM's egress could not listen for this place: ${cause.message}`,
                            cause,
                          }),
                        ),
                      ),
                ),
              )
            const instance: TaskPlaceSessionInstance = {
              ...instanceBase,
              execution: null,
            }
            const place: PreparedTaskPlace = {
              fromSpare: spareTaken !== undefined,
              binding: record.binding,
              spaceId: task.spaceRef.spaceId,
              apiContextPath,
              selection: preparation,
              defaultPlace: null,
              processorPluginId,
              identity,
              workspace,
              instanceDir,
              profile,
              packs: runtimePacks,
              execution: vmUp.pipe(Effect.orElseSucceed(() => null)),
              leaving: vmUp.pipe(
                Effect.flatMap((vm) => vm.native?.leaving ?? Effect.never),
                Effect.catch(() => Effect.never),
              ),
              workerLostDuring: (attemptId) =>
                vmUp.pipe(
                  Effect.flatMap((vm) => vm.worker.lostDuring(attemptId)),
                  Effect.orElseSucceed(() => null),
                ),
              native: true,
              openPlaceEgress: (chosenPlace) =>
                vmUp.pipe(
                  Effect.mapError((cause) =>
                    cause instanceof PlaceError
                      ? cause
                      : placeError({
                          code: "launch_failed",
                          message: `The Task's VM did not start. ${cause.message}`,
                          cause,
                        }),
                  ),
                  Effect.flatMap((vm) =>
                    vmPlaceEgress(chosenPlace).pipe(
                      Effect.flatMap((opened) =>
                        attachTaskPlaceEgress(sessionServices, instance, {
                          ...chosenPlace,
                          ...(opened === undefined
                            ? {}
                            : { listened: opened.listened, port: opened.port }),
                          vm: {
                            native: vm.native,
                            execEgressHeld: vm.execEgressHeld,
                          },
                        }),
                      ),
                    ),
                  ),
                  Effect.provideService(Crypto.Crypto, effectCrypto),
                ),
              openSession: () =>
                Effect.fail(
                  placeError({
                    code: "launch_failed",
                    message:
                      "A VM is a place a Task's calls run in, and no agent or program runs in it.",
                  }),
                ),
            }
            const published = yield* publicationOf(identity)
            yield* Deferred.succeed(
              published,
              runtime.recordingCommandSession(place),
            )
            const vm = yield* startVm.pipe(
              Effect.onExit((exit) => Deferred.done(started, exit)),
              Effect.ensuring(unpublish(identity, published)),
            )
            yield* Effect.addFinalizer(() =>
              vm.worker
                .closeTask(taskId)
                .pipe(Effect.timeout("10 seconds"), Effect.ignore),
            )
            if (spareTaken !== undefined)
              yield* Effect.addFinalizer(() => spareTaken.unspare)
            yield* repository.bindPreparation({
              binding: record.binding,
              preparation,
              recoveryHandle: openedVm
                ? yield* Schema.decodeUnknownEffect(GatewayJsonValueSchema)(
                    vm.physical.recoveryHandle,
                  )
                : null,
              ready: true,
            })
            yield* vm.worker.failedAndLetGo.pipe(
              Effect.catch(() =>
                runtime.close(slot).pipe(Effect.forkIn(ownerScope)),
              ),
              Effect.forkScoped,
            )
            return place
          }
          return yield* Effect.fail(
            new Error(
              "A VM place needs its runtime artifact and its host broker.",
            ),
          )
        }).pipe(
          Effect.withSpan("task.invocation.place.prepare", {
            attributes: { taskId },
          }),
          Effect.provide(services),
          Effect.mapError((cause) =>
            cause instanceof Error ? cause : new Error(String(cause)),
          ),
        )
        const runnerOpensPlace =
          Option.isSome(managerRunner) &&
          placeRunsCalls &&
          task.place?.parentWorkspace === undefined
        const callsGoToNamedVms =
          declared !== null &&
          declared.sharesInstance === false &&
          declared.standing !== true
        if (
          runnerOpensPlace &&
          source?.down !== true &&
          startsAnyway === undefined &&
          !callsGoToNamedVms
        )
          defaultPlaces.set(taskId, {
            placeId: selection.place.placeId,
            host: { computerId: placeHost ?? computer.computerId },
            source: "chosen",
          })
        return yield* runtime.prepare(
          {
            taskId: slot,
            placeId: selection.place.placeId,
            identity,
            keeps:
              hostProcess && !(runnerOpensPlace && placeHost === undefined)
                ? undefined
                : vmSpares.get(
                    vmSpareSlotOf({
                      personId: task.identity.personId,
                      owner: ownerPrincipal,
                      spaceId: task.spaceRef.spaceId,
                      placeId: selection.place.placeId,
                      computerId: computer.computerId,
                    }),
                  )?.holdId,
            retain,
            idleTimeout,
            capacity: {
              host: computer.computerId,
              source: capabilities.provider.providerId,
              ...hostCapacity,
            },
            prepare,
          },
          priority,
        )
      }).pipe(
        Effect.provide(services),
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(cause.message),
        ),
      )
    const ensure: TaskPlacePreparation["Service"]["ensure"] = (
      taskId,
      priority,
      source,
      spacePlan,
    ) =>
      prepareFor(taskId, priority, source, spacePlan, undefined).pipe(
        Effect.tap(() =>
          Effect.suspend(() => {
            const place = defaultPlaces.get(taskId)
            defaultPlaces.delete(taskId)
            return place === undefined
              ? Effect.void
              : Effect.gen(function* () {
                  const prepared = yield* Deferred.make<
                    TaskPlaceHandle | null,
                    Error
                  >()
                  const at = yield* Clock.currentTimeMillis
                  for (const [key, warm] of placeWarms)
                    if (
                      at - warm.at >
                      Duration.toMillis(PLACE_WARM_TAKEN_WITHIN)
                    )
                      placeWarms.delete(key)
                  placeWarms.set(placeWarmKey(taskId, place), { at, prepared })
                  yield* prepareFor(
                    taskId,
                    priority,
                    undefined,
                    undefined,
                    undefined,
                    place,
                  ).pipe(
                    Effect.onExit((exit) => Deferred.done(prepared, exit)),
                    Effect.catchCause((cause) =>
                      Effect.logInfo(
                        "A Task's default place could not be warmed beside its runner on the manager computer; its first call there prepares it.",
                        { taskId, cause },
                      ),
                    ),
                    Effect.forkIn(ownerScope),
                  )
                })
          }),
        ),
      )
    const warmedPlace = (taskId: string, place: TaskPlaceChoice) =>
      Effect.gen(function* () {
        const key = placeWarmKey(taskId, place)
        const warm = placeWarms.get(key)
        placeWarms.delete(key)
        if (
          warm === undefined ||
          (yield* Clock.currentTimeMillis) - warm.at >
            Duration.toMillis(PLACE_WARM_TAKEN_WITHIN)
        )
          return null
        const held = yield* Deferred.await(warm.prepared).pipe(Effect.option)
        if (Option.isNone(held) || held.value === null) return null
        const current = yield* keptFor(
          taskPlaceSlot(taskId, place.placeId),
          "work",
        )
        return current !== null &&
          current.selection.identity === held.value.selection.identity &&
          (yield* current.promote)
          ? current
          : null
      })
    const stoppedWarm = yield* Deferred.make<ReadonlyArray<string>>()
    let openAhead: ((taskId: string) => Effect.Effect<void>) | undefined
    const closeIdleVms: IdleVmCloser = (place) =>
      Effect.gen(function* () {
        const spares = Array.from(vmSpares.values()).filter(
          (spare) => spare.setup.placeId === place.placeId,
        )
        yield* Effect.forEach(spares, (spare) => spare.close, {
          discard: true,
        })
        let warm = 0
        while (
          warm < IDLE_VMS_CLOSED_FOR_UPDATE_AT_MOST &&
          (yield* runtime.reclaimIdle(computer.computerId, place.source))
        )
          warm += 1
        if (spares.length + warm > 0)
          yield* Effect.logInfo(
            `Closed ${String(spares.length)} spare VM${spares.length === 1 ? "" : "s"} and ${String(warm)} VM${warm === 1 ? "" : "s"} kept warm for Tasks with no turn running so that ${place.placeId} can be updated; spares and warm VMs fill again after the update.`,
            {
              code: "vm_idle_closed_for_update",
              placeId: place.placeId,
              spares: spares.length,
              warm,
            },
          )
        return { spares: spares.length, warm }
      })
    const closeRetiredDriverPlaces = (retiring: PlaceDriverRetiring) =>
      Effect.gen(function* () {
        const idle = yield* Deferred.make<void>()
        yield* retiring.idle.pipe(
          Effect.andThen(Deferred.succeed(idle, undefined)),
          Effect.forkIn(ownerScope),
        )
        let closed = 0
        while (!(yield* Deferred.isDone(idle))) {
          const held = yield* retiring.heldPlaces
          yield* Effect.forEach(held, (slot) => runtime.invalidate(slot), {
            discard: true,
          })
          while (
            held.size > 0 &&
            (yield* runtime.reclaimIdle(
              computer.computerId,
              retiring.providerId,
              undefined,
              held,
            ))
          )
            closed += 1
          yield* Deferred.await(idle).pipe(
            Effect.timeoutOption(RETIRED_DRIVER_PLACES_LOOKED_AT_EVERY),
          )
        }
        if (closed > 0)
          yield* Effect.logInfo(
            `Closed ${String(closed)} VM${closed === 1 ? "" : "s"} of a replaced place driver kept warm for Tasks with no turn running, so its process could end; the next call opens one from the newer build.`,
            {
              code: "vm_closed_for_retired_driver",
              providerId: retiring.providerId,
              closed,
            },
          )
      })
    if (Option.isSome(hostBroker))
      yield* hostBroker.value.retiringDrivers.pipe(
        Stream.runForEach((retiring) =>
          closeRetiredDriverPlaces(retiring).pipe(Effect.forkIn(ownerScope)),
        ),
        Effect.forkIn(ownerScope),
      )
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    if (Option.isSome(attachments))
      yield* attachments.value.provisioning.closeIdleVmsWith(closeIdleVms)
    const ensureChosenPlace = (
      taskId: string,
      place: TaskPlaceChoice,
      vm: string | undefined,
    ) =>
      vm === undefined
        ? warmedPlace(taskId, place).pipe(
            Effect.flatMap((warmed) =>
              warmed === null
                ? prepareFor(
                    taskId,
                    "work",
                    undefined,
                    undefined,
                    undefined,
                    place,
                  )
                : Effect.succeed(warmed),
            ),
          )
        : prepareFor(taskId, "work", undefined, undefined, undefined, place, vm)
    return TaskPlacePreparation.of({
      openJob: makeDeclaredJobOpener(
        sessionServices,
        registry,
        effectCrypto,
        runtime.acquireJob,
      ),
      ensure,
      kept: (taskId) => keptFor(taskId, "work"),
      ensurePlace: (taskId, place, vm) =>
        Effect.gen(function* () {
          const since = yield* Clock.currentTimeMillis
          const handle = yield* ensureChosenPlace(taskId, place, vm)
          if (handle !== null || Option.isNone(hostBroker)) return handle
          const stopped = yield* hostBroker.value.placeStopped({
            placeId: place.placeId,
            since,
          })
          return stopped === null
            ? handle
            : yield* Effect.fail(new Error(stopped))
        }),
      warmAgain: (taskId, again) =>
        prepareFor(taskId, "prewarm", undefined, undefined, again),
      keptWhenStopped: (taskIds) =>
        Deferred.succeed(stoppedWarm, taskIds).pipe(Effect.asVoid),
      keptBeforeStart: Deferred.await(stoppedWarm),
      planned: (handle) =>
        Effect.gen(function* () {
          const identity = handle.selection.identity
          const published = yield* publicationOf(identity)
          return yield* Effect.raceFirst(
            Deferred.await(published),
            handle.ready.pipe(
              Effect.as(null),
              Effect.orElseSucceed(() => null),
            ),
          ).pipe(
            Effect.ensuring(
              Effect.suspend(() =>
                Deferred.isDoneUnsafe(published)
                  ? Effect.void
                  : unpublish(identity, published),
              ),
            ),
          )
        }),
      openSessionAhead: (taskId) =>
        Effect.suspend(() => openAhead?.(taskId) ?? Effect.void),
      warmVmSpares: (spaceId) => warmSpaceVmSpares(spaceId, true),
      reviewVmSpares,
      readyVmSpares: (spaceId) =>
        Effect.sync(() =>
          [...vmSpares.values()]
            .filter((spare) => spare.setup.spaceId === spaceId)
            .map((spare) => ({ placeId: spare.setup.placeId })),
        ),
      warmSpaceWorkers,
      sessionsOpenAheadBy: (open) =>
        Effect.sync(() => {
          openAhead = open
        }),
    })
  }),
)
