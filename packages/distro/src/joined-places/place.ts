import {
  copyExecGuestPacks,
  execProcessGuestPackRunner,
  makeEndpointTaskPlace,
  type ExecGuestLaunch,
  type ExecProcessKeep,
  execTaskWorkspaceId,
} from "@outer/exec-server"
import {
  asExecServerError,
  attachExecServerProcess,
  dialExecServerSocket,
  exchangeExecServer,
} from "@outermachines/visor/agent/socket-client"
import {
  EXEC_FENCE_PROTOCOL_VERSION,
  EXEC_PROCESS_PROTOCOL_VERSION,
  EXEC_WORKSPACE_PROTOCOL_VERSION,
} from "@outermachines/visor/agent/protocol"
import {
  requireExecProcessResponse,
  type ExecProcessRequest,
} from "@outermachines/visor/agent/process"
import {
  requireExecWorkspaceResponse,
  type ExecWorkspaceRequest,
} from "@outermachines/visor/agent/workspace"
import type { ExecEndpointAnswer } from "@outermachines/visor/agent/endpoint"
import {
  EXECUTION_DIRECT_NETWORK_DEVICE,
  type ExecutionHostProviderRef,
} from "@outer/gate/contracts/execution-host"
import {
  declarePlaceFolders,
  type PlaceDeclaration,
  type PlaceTarget,
} from "@outer/gate/contracts/place"
import { RUNTIME_PACK_GUEST_VM_SETUP_DELIVERY } from "@outer/gate/contracts/runtime-pack-supply-target"
import type { RuntimePackGuestCopyRoots } from "@outer/gate/contracts/runtime-packs"
import { PLACE_RUNTIME_ENVIRONMENT } from "@outer/gate/contracts/vm-setup"
import {
  decodePlaceCapabilityReport,
  placeError,
  type ExecutionEnvironmentHostBrokerDriver,
  type PlaceCapabilityReport,
  type PlaceDriverPrepared,
  type PlaceError,
  type PlaceHostPrepared,
  type PlaceGuestPackCopy,
  type PlaceHostValidatorBinding,
  type PlaceProcessStart,
  type PlaceProfile,
  type PlaceProviderApi,
} from "@outer/services/place"
import type { RuntimeExecutableResolvedTargetArtifact } from "@outer/services/runtime-executable"
import {
  machineWords,
  placeRelease,
  runtimeForMachine,
  runtimeMissingSentence,
} from "#outer/joined-places/place-runtime"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Path,
  Option,
  Schedule,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import { createHash, randomBytes } from "node:crypto"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  localPlacesStopSilently,
  onlyWhenQuitting,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import { makeLocalPlaceKeeper, taskEnded } from "#outer/local-places/keeper"
import { taskOfPlaceSlot } from "#outer/place/place-slot"
import { JOINED_PLACE_PROVIDER_ID } from "#outer/joined-places/provider"
import {
  forgetPlaceProcesses,
  insertPlaceProcess,
  reownPlaceProcess,
  runningPlaceProcesses,
  settlePlaceProcess,
} from "#outer/local-places/repository"
import { openPlaceSpool, placeOutputFolder } from "#outer/local-places/spool"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { PlaceDriverRegistry } from "#outer/execution-host/place-driver-registry"
import { PlaceRegistry } from "#outer/execution-host/registry"
import {
  forgetJoinedPlaceSession,
  insertJoinedPlaceSession,
  setJoinedPlaceSessionTargets,
  joinedPlaceByPlaceId,
  joinedPlaceSessionsOf,
  joinedPlacesOfSpace,
  liveJoinedPlaces,
} from "#outer/joined-places/repository"
import {
  JOINED_PLACE_ANSWER_WITHIN_MS,
  JOINED_PLACE_RESUME_WINDOW,
  JoinedPlaces,
  listJoinedPlaces,
  type JoinedPlace,
} from "#outer/joined-places/service"

const PROFILE_PREFIX = `${JOINED_PLACE_PROVIDER_ID}:`
const REGISTRATION_PREFIX = "joined-place:"
const SCOPE_KEY = "joined-places"
const MAX_FRAME_BYTES = 1_048_576
const GATEWAY_BYTES_PER_TASK = 67_108_864
const RETURN_WAIT = Duration.seconds(10)
const RETURN_POLL = Duration.millis(200)
const RUNNING_AT_STOP = Duration.minutes(1)
const STOP_CLEANUP_WAIT = Duration.seconds(10)
const KEPT_SERVER_IDLE = Duration.minutes(2)
const KEPT_SERVER_SWEEP = Duration.seconds(5)
const FOLDER_SWEEP = Duration.seconds(30)
const TASK_FOLDER_SESSION = "task-folder"
const STOPPED = placeError({
  code: "shutdown",
  message: "The Gateway is stopping.",
  retryable: false,
})

const sha256 = (canonicalText: string) =>
  `sha256:${createHash("sha256").update(canonicalText).digest("hex")}`

const VALIDATOR_FINGERPRINT = sha256(
  canonicalJson({
    providerId: JOINED_PLACE_PROVIDER_ID,
    validator: "outer-joined-place.v1",
  }),
)
const PROVIDER_FINGERPRINT = sha256(
  canonicalJson({
    providerId: JOINED_PLACE_PROVIDER_ID,
    implementation: "outer-joined-place.v1",
  }),
)

const RecoveryHandleSchema = Schema.Struct({
  instanceId: Schema.String,
  processId: Schema.String,
  taskId: Schema.String,
  targets: Schema.Array(Schema.String),
})
const decodeRecoveryHandle = Schema.decodeUnknownOption(RecoveryHandleSchema)
const decodeTargets = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)
const decodeLabels = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
)

type SessionFolders = typeof RecoveryHandleSchema.Type

const taskOf = (slot: string) => taskOfPlaceSlot(slot)?.taskId ?? slot

const profileIdOf = (placeId: string) => `${PROFILE_PREFIX}${placeId}`

const placeIdOfProfile = (profileId: string) =>
  profileId.startsWith(PROFILE_PREFIX)
    ? profileId.slice(PROFILE_PREFIX.length)
    : undefined

type DeclaredJoinedPlace = Pick<
  JoinedPlace,
  "placeId" | "name" | "platform" | "architecture" | "ephemeral"
>

const targetOf = (place: DeclaredJoinedPlace): PlaceTarget =>
  place.platform === "macos"
    ? place.architecture === "arm64"
      ? "darwin-arm64"
      : "darwin-x64"
    : place.architecture === "arm64"
      ? "linux-arm64-glibc"
      : "linux-x64-glibc"

const goneSentence = (name: string, state: "away" | "gone" | "unknown") =>
  state === "away"
    ? `${name} is away: its machine's connection to Outer dropped, so nothing ran there. It may come back within ${String(Duration.toMinutes(JOINED_PLACE_RESUME_WINDOW))} minutes of dropping, and what this Task runs there goes on when it does: call it again later, or use another place.`
    : `${name} is gone: its machine left Outer and this place will not come back, so nothing ran there; use another place.`

export const joinedPlaceUnnamed = (name: string) =>
  `${name} joined Outer with a token, so a Task runs there only when it names it.`

export const joinedPlaceStateIn = (input: {
  readonly spaceId: string
  readonly placeId: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const record = yield* joinedPlaceByPlaceId(database, input.placeId)
    return record === undefined || record.spaceId !== input.spaceId
      ? undefined
      : record.state
  }).pipe(Effect.orElseSucceed(() => undefined))

export const joinedPlaceLeftSentence = (input: {
  readonly spaceId: string
  readonly placeId: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const record = yield* joinedPlaceByPlaceId(database, input.placeId)
    if (
      record === undefined ||
      record.spaceId !== input.spaceId ||
      record.state === "running"
    )
      return undefined
    return goneSentence(record.name, record.state)
  }).pipe(Effect.orElseSucceed(() => undefined))

export const leftJoinedPlacesIn = (spaceId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const records = yield* joinedPlacesOfSpace(database, spaceId)
    return records.flatMap((record) =>
      record.state === "running"
        ? []
        : [
            {
              declaration: joinedPlaceDeclaration(record),
              labels: Option.getOrElse(
                decodeLabels(record.labelsJson),
                () => ({}),
              ),
              state: record.state,
            },
          ],
    )
  }).pipe(
    Effect.orElseSucceed(
      (): ReadonlyArray<{
        readonly declaration: PlaceDeclaration
        readonly labels: Readonly<Record<string, string>>
        readonly state: "away" | "gone"
      }> => [],
    ),
  )

const joinedPlaceDeclaration = (
  place: DeclaredJoinedPlace,
): PlaceDeclaration => ({
  placeId: place.placeId,
  displayName: place.name,
  unbound: false,
  power: "none",
  target: targetOf(place),
  sharesInstance: false,
  standing: true,
  cannot: [
    {
      feature: "screen",
      sentence: `${place.name} is a machine that joined Outer to run commands; it offers no screen for computer use.`,
    },
  ],
  folders: declarePlaceFolders({
    supports: ["copied_in"],
    starting: "copied_in",
  }),
  folderViews: "copy",
  warmMinutes: 30,
  defaultPermission: place.ephemeral ? "full_access" : "ask_for_approval",
  defaultNetwork: "direct",
  startsDetached: true,
})

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const copyRootsOf = (
  place: JoinedPlace,
): RuntimePackGuestCopyRoots | undefined =>
  place.runtimeRoot === null
    ? undefined
    : {
        copies: `${place.runtimeRoot}/guest-packs`,
        records: `${place.runtimeRoot}/guest-pack-records`,
      }

const startNeedsGuestPacks = (
  start: PlaceProcessStart,
  roots: RuntimePackGuestCopyRoots | undefined,
) =>
  start.mcpServer !== undefined ||
  start.toolServer !== undefined ||
  (roots !== undefined &&
    [start.cwd, ...start.argv, ...Object.values(start.environment)].some(
      (value) => value.includes(roots.copies) || value.includes(roots.records),
    ))

const providerRef = (computerId: string): ExecutionHostProviderRef => ({
  providerId: JOINED_PLACE_PROVIDER_ID,
  providerFingerprint: PROVIDER_FINGERPRINT,
  locus: { computer: { computerId } },
})

const profileOf = (place: JoinedPlace): PlaceProfile => {
  const guestTarget = {
    platform:
      place.platform === "macos" ? ("darwin" as const) : ("linux" as const),
    architecture: place.architecture,
    compatibilityTier: "native" as const,
  }
  const placeCapabilities = {
    guestOperatingSystem: place.platform,
    guestArchitecture: place.architecture,
    brokers: [],
    tools: [],
    devices: [EXECUTION_DIRECT_NETWORK_DEVICE],
  }
  const runtimePackGuestSupply = {
    guestTarget,
    delivery: RUNTIME_PACK_GUEST_VM_SETUP_DELIVERY,
  } as const
  const declaration = joinedPlaceDeclaration(place)
  const copyRoots = copyRootsOf(place)
  const profile: PlaceProfile = {
    placeCapabilities,
    profileId: profileIdOf(place.placeId),
    profileFingerprint: sha256(
      canonicalJson({
        providerId: JOINED_PLACE_PROVIDER_ID,
        instanceId: place.instanceId,
        declaration,
        placeCapabilities,
        runtimePackGuestSupply,
        copyRoots: copyRoots ?? null,
      }),
    ),
    confinementClass: "vm_confined",
    claims: {
      filesystem: "profile_enforced",
      network: { direct: "ambient", hostCalls: "brokered" },
      process: "vm_isolated",
      resources: "observed",
      transport: "local_authenticated",
    },
    place: declaration,
    enforcementMechanisms: ["virtual_machine"],
    brokerSupport: { credential: "none", egress: "none", hostControl: "none" },
    environmentProjectionClasses: ["isolated_cell"],
    recoverySupport: "cleanup_only",
    validatorRequirement: {
      kind: "kernel_local",
      independentFromProvider: true,
    },
    supportedWorkspaceKinds: ["packet_only", "virtual_snapshot"],
    supportedWorkspaceIsolationOwners: ["place_owned"],
    runtimePackSupplyBoundary: "place_guest",
    runtimePackGuestSupply,
  }
  return copyRoots === undefined
    ? profile
    : { ...profile, runtimePackGuestCopyRoots: copyRoots }
}

const capabilityReport = (
  place: JoinedPlace,
  computerId: string,
): Effect.Effect<PlaceCapabilityReport, PlaceError> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      Effect.try({
        try: () =>
          decodePlaceCapabilityReport({
            provider: providerRef(computerId),
            trust: "built_in",
            validatorFingerprint: VALIDATOR_FINGERPRINT,
            supportedCustodies: ["validator_constructed"],
            profiles: [profileOf(place)],
            reportedAt: new Date(now).toISOString(),
          }),
        catch: (cause) =>
          placeError({
            code: "validation_failed",
            message: `${place.name} could not say what it offers.`,
            cause,
          }),
      }),
    ),
  )

const guestLaunchOf = (
  place: JoinedPlace,
  runtimeDigest: string | null,
): ExecGuestLaunch | undefined =>
  place.asRoot
    ? undefined
    : {
        environment: [
          place.platform === "macos"
            ? "PATH=/usr/local/sbin:/usr/local/bin:/opt/homebrew/bin:/usr/sbin:/usr/bin:/sbin:/bin"
            : "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
          `HOME=${place.workspaceRoot}`,
          place.platform === "macos" ? "LANG=en_US.UTF-8" : "LANG=C.UTF-8",
          ...(place.runtimeRoot === null || runtimeDigest === null
            ? []
            : [
                `${PLACE_RUNTIME_ENVIRONMENT}=${place.runtimeRoot}/${runtimeDigest.slice("sha256:".length)}`,
              ]),
        ],
        cwd: "/",
      }

const fenceOf = (place: JoinedPlace) => ({
  protocol: EXEC_FENCE_PROTOCOL_VERSION,
  leaseId: place.fence.leaseId,
  epoch: place.fence.epoch,
  tokenHash: place.fence.tokenHash,
})

const endpointOf = (place: JoinedPlace) => ({
  path: `joined:${place.instanceId}`,
  link: "remote" as const,
})

const answerWithinOf = (place: JoinedPlace) => ({
  ms: JOINED_PLACE_ANSWER_WITHIN_MS,
  name: place.name,
})

export const startJoinedPlaceOffers = Effect.gen(function* () {
  const joined = yield* JoinedPlaces
  const registry = yield* PlaceRegistry
  const drivers = yield* PlaceDriverRegistry
  const localComputer = yield* LocalComputerIdentity
  const context = yield* Effect.context<JoinedPlaces | SqliteGatewayDatabase>()
  const database = yield* SqliteGatewayDatabase
  const computerId = (yield* localComputer.current()).computerId
  const services = (yield* Effect.context<
    FileSystem.FileSystem | Path.Path | Crypto.Crypto
  >()).pipe(Context.pick(FileSystem.FileSystem, Path.Path, Crypto.Crypto))

  const runningPlace = (placeId: string) => joined.placeOf(placeId)
  const keptFileSystem = yield* FileSystem.FileSystem
  const keptPath = yield* Path.Path
  const keptRuntimeRoot = outerRuntimeRoots(keptPath).root
  const keeper = yield* makeLocalPlaceKeeper({
    database,
    scope: yield* Effect.scope,
    startedAt: yield* Clock.currentTimeMillis,
    idle: () => Effect.void,
  })
  const keepFor = (instanceId: string): ExecProcessKeep => ({
    record: (started) =>
      Effect.gen(function* () {
        yield* insertPlaceProcess(database, {
          instanceId,
          processRef: started.processRef,
          role:
            started.toolServer !== undefined
              ? "tool-server"
              : started.owner === undefined
                ? "other"
                : "command",
          withinRef: null,
          taskId: started.owner?.taskId ?? null,
          attemptId: started.owner?.attemptId ?? null,
          toolCallId: started.owner?.toolCallId ?? null,
          placeId: started.owner?.placeId ?? null,
          command: started.owner?.command ?? null,
          serverKey: started.toolServer?.key ?? null,
          startedAtMillis: yield* Clock.currentTimeMillis,
          state: "running",
          exitJson: null,
          endedReason: null,
          delivery: null,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Outer could not record which Task holds a process of a joined place.",
            { instanceId, cause: String(cause) },
          ),
        ),
      ),
    spool: (processRef) =>
      openPlaceSpool({
        folder: placeOutputFolder(keptPath, keptRuntimeRoot, instanceId),
        processRef,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, keptFileSystem),
        Effect.provideService(Path.Path, keptPath),
      ),
    settled: (ended) =>
      settlePlaceProcess(database, {
        instanceId,
        processRef: ended.processRef,
        state: ended.state,
        exitJson: ended.exit === undefined ? null : JSON.stringify(ended.exit),
        endedReason: ended.reason ?? null,
      }).pipe(Effect.asVoid, Effect.ignore),
    reown: (moved) =>
      reownPlaceProcess(database, { instanceId, ...moved }).pipe(
        Effect.asVoid,
        Effect.ignore,
      ),
  })
  const keptInstanceOf = (place: JoinedPlace) => ({
    instanceId: place.instanceId,
    folder: "",
    processId: 0,
    birthIdentity: "",
    executablePath: "",
    instanceKey: null,
    fence: { leaseId: place.fence.leaseId, epoch: place.fence.epoch },
    openStream: joined.openStream(place.instanceId),
  })
  const keptTasksOf = (instanceId: string) =>
    runningPlaceProcesses(database, instanceId).pipe(
      Effect.map(
        (rows) =>
          new Set(
            rows.flatMap((row) =>
              row.role === "command" && row.taskId !== null
                ? [taskOf(row.taskId)]
                : [],
            ),
          ),
      ),
      Effect.orElseSucceed(() => new Set<string>()),
    )

  const notRunning = (input: {
    readonly spaceId: string
    readonly placeId: string
  }) =>
    listJoinedPlaces(input.spaceId).pipe(
      Effect.map((places) => {
        const record = places.find((place) => place.placeId === input.placeId)
        return placeError({
          code: "shutdown",
          message: goneSentence(
            record?.name ?? input.placeId,
            record === undefined
              ? "unknown"
              : record.state === "away"
                ? "away"
                : "gone",
          ),
          retryable: false,
        })
      }),
      Effect.orElseSucceed(() =>
        placeError({
          code: "shutdown",
          message: goneSentence(input.placeId, "unknown"),
          retryable: false,
        }),
      ),
      Effect.provide(context),
    )

  const placeOfBinding = (binding: PlaceHostValidatorBinding) =>
    Effect.gen(function* () {
      const placeId = placeIdOfProfile(binding.profileId)
      if (placeId === undefined)
        return yield* Effect.fail(
          placeError({
            code: "profile_unavailable",
            message: "This place is not a joined machine.",
          }),
        )
      const found = yield* runningPlace(placeId)
      if (Option.isNone(found))
        return yield* Effect.fail(
          placeError({
            code: "shutdown",
            message: goneSentence(placeId, "unknown"),
            retryable: false,
          }),
        )
      return found.value
    })

  const artifactFor = (binding: PlaceHostValidatorBinding) =>
    Effect.gen(function* () {
      const place = yield* placeOfBinding(binding)
      const named = yield* runtimeForMachine(place)
      if (Option.isNone(named))
        return yield* Effect.fail(
          placeError({
            code: "provider_unavailable",
            message: `This Gateway's release names no Outer runtime for ${machineWords(place)} machines, so no Task runs on ${place.name}.`,
          }),
        )
      const runtime = named.value
      if (!place.runtimes.includes(runtime.identity.sha256))
        return yield* Effect.fail(
          placeError({
            code: "provider_unavailable",
            message: runtimeMissingSentence({
              name: place.name,
              machine: place,
              runtime,
              release: yield* placeRelease({
                version: runtime.identity.releaseVersion,
                joinAddress: undefined,
              }),
              why: "so no Task runs there",
            }),
          }),
        )
      const resolved: RuntimeExecutableResolvedTargetArtifact = {
        manifest: runtime,
        executablePath: "",
        execServer: { executablePath: "", sha256: "", byteCount: 0 },
      }
      return resolved
    })

  const leavingOf = (instanceId: string) => joined.ended(instanceId)

  const awayNow = (place: JoinedPlace) =>
    joinedPlaceByPlaceId(database, place.placeId).pipe(
      Effect.map(
        (record) =>
          record?.instanceId === place.instanceId && record.state === "away",
      ),
      Effect.orElseSucceed(() => false),
    )

  const stopProcess = (place: JoinedPlace, processId: string) => {
    const request: ExecProcessRequest = {
      protocol: EXEC_PROCESS_PROTOCOL_VERSION,
      commandId: `${processId}:released`,
      leaseId: place.fence.leaseId,
      epoch: place.fence.epoch,
      processId,
      action: "stop",
      stdoutOffset: 0,
      stderrOffset: 0,
    }
    return exchangeExecServer(
      {
        path: endpointOf(place).path,
        dial: joined.openStream(place.instanceId),
        answerWithin: answerWithinOf(place),
      },
      request,
    ).pipe(
      Effect.flatMap((response) =>
        requireExecProcessResponse(request, response),
      ),
      Effect.asVoid,
    )
  }

  const discardWorkspace = (
    place: JoinedPlace,
    processId: string,
    workspaceId: string,
  ) => {
    const request: ExecWorkspaceRequest = {
      protocol: EXEC_WORKSPACE_PROTOCOL_VERSION,
      commandId: `${processId}:released:${workspaceId}`,
      leaseId: place.fence.leaseId,
      epoch: place.fence.epoch,
      workspaceId,
      action: "discard",
    }
    return exchangeExecServer(
      {
        path: endpointOf(place).path,
        dial: joined.openStream(place.instanceId),
        answerWithin: answerWithinOf(place),
      },
      request,
    ).pipe(
      Effect.flatMap((response) =>
        requireExecWorkspaceResponse(request, response),
      ),
      Effect.asVoid,
    )
  }

  const copyPermits = new Map<string, Semaphore.Semaphore>()
  const copyPermitOf = (instanceId: string) => {
    const known = copyPermits.get(instanceId)
    if (known !== undefined) return known
    const made = Semaphore.makeUnsafe(1)
    copyPermits.set(instanceId, made)
    return made
  }
  const copyPacks = (
    place: JoinedPlace,
    processId: string,
    copies: ReadonlyArray<PlaceGuestPackCopy>,
  ) =>
    Effect.gen(function* () {
      const roots = copyRootsOf(place)
      if (place.runtimeRoot === null || roots === undefined)
        return yield* Effect.fail(
          placeError({
            code: "launch_failed",
            message: `${place.name} did not say where its exec server keeps its runtime, so this computer's runtime packs are not copied there.`,
          }),
        )
      const target = {
        path: endpointOf(place).path,
        dial: joined.openStream(place.instanceId),
        answerWithin: answerWithinOf(place),
      }
      return yield* copyPermitOf(place.instanceId).withPermits(1)(
        copyExecGuestPacks({
          copies,
          target: {
            roots,
            staged: [`staged=${shellQuote(place.runtimeRoot)}`],
            into: place.name,
            lockFolders: false,
          },
          fence: fenceOf(place),
          processIdPrefix: `${processId}:guest-pack`,
          exchange: (frame) =>
            exchangeExecServer(target, frame).pipe(
              Effect.flatMap((value) =>
                Schema.decodeUnknownEffect(Schema.Json)(value),
              ),
            ),
          run: execProcessGuestPackRunner<PlaceError>({
            fence: fenceOf(place),
            environment: guestLaunchOf(place, null)?.environment,
            exchange: (request) =>
              exchangeExecServer(target, request).pipe(
                Effect.flatMap((response) =>
                  requireExecProcessResponse(request, response),
                ),
                Effect.mapError(
                  asExecServerError(
                    `${place.name}'s exec server answered a copy step with a frame Outer cannot read.`,
                  ),
                ),
              ),
            attach: (request) =>
              attachExecServerProcess(dialExecServerSocket(target), request, {
                stopsSilently: localPlacesStopSilently,
              }),
          }),
        }),
      )
    }).pipe(
      Effect.provide(services),
      Effect.withSpan("JoinedPlace.copyGuestPacks", {
        attributes: { place: place.placeId },
      }),
    )

  type OpenSession = {
    readonly instanceId: string
    readonly taskId: string
    readonly prepared: PlaceHostPrepared
  }
  const openSessions = new Map<string, OpenSession>()
  const preparingSessions = new Map<
    string,
    { readonly instanceId: string; readonly taskId: string }
  >()
  const runtimesStopped = new Set<string>()
  const heldOpen = (instanceId: string, taskId: string) =>
    [...openSessions.values()].some(
      (open) => open.instanceId === instanceId && open.taskId === taskId,
    ) ||
    [...preparingSessions.values()].some(
      (preparing) =>
        preparing.instanceId === instanceId && preparing.taskId === taskId,
    )
  const stopSessionRuntime = (place: JoinedPlace, processId: string) =>
    runtimesStopped.has(processId)
      ? Effect.void
      : stopProcess(place, processId).pipe(
          Effect.catch((cause) =>
            Effect.logInfo(
              "A joined place's old runtime could not be stopped; it ends with its machine.",
              { place: place.placeId, cause: cause.message },
            ),
          ),
          Effect.ensuring(Effect.sync(() => runtimesStopped.add(processId))),
        )
  const removeTaskFolders = (place: JoinedPlace, folders: SessionFolders) =>
    Effect.forEach(folders.targets, (target) =>
      execTaskWorkspaceId({
        taskId: taskOf(folders.taskId),
        target,
        session: TASK_FOLDER_SESSION,
      }).pipe(
        Effect.flatMap((workspaceId) =>
          discardWorkspace(place, folders.processId, workspaceId),
        ),
        Effect.provide(services),
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logInfo(
            "A joined place's Task folder could not be removed; Outer tries again at its next look.",
            { place: place.placeId, cause: String(cause) },
          ).pipe(Effect.as(false)),
        ),
      ),
    ).pipe(Effect.map((removed) => removed.every((done) => done)))
  const keepTargetsIn = (
    instanceId: string,
    processId: string,
    targets: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const kept = (yield* joinedPlaceSessionsOf(database, instanceId)).find(
        (row) => row.processId === processId,
      )
      if (kept === undefined) return
      const held = Option.getOrElse(decodeTargets(kept.targetsJson), () => [])
      const merged = [...new Set([...held, ...targets])]
      if (merged.length === held.length) return
      yield* setJoinedPlaceSessionTargets(database, {
        processId,
        targetsJson: JSON.stringify(merged),
      }).pipe(Effect.ignore)
    })
  const sweepFolders = (place: JoinedPlace, leaving: boolean) =>
    Effect.gen(function* () {
      const kept = yield* keptTasksOf(place.instanceId)
      const byTask = new Map<
        string,
        Array<{ readonly processId: string; readonly targetsJson: string }>
      >()
      for (const row of yield* joinedPlaceSessionsOf(
        database,
        place.instanceId,
      ))
        if (
          !openSessions.has(row.processId) &&
          !preparingSessions.has(row.processId)
        )
          byTask.set(row.taskId, [...(byTask.get(row.taskId) ?? []), row])
      let removed = 0
      for (const [taskId, rows] of byTask) {
        for (const row of rows) yield* stopSessionRuntime(place, row.processId)
        const open = heldOpen(place.instanceId, taskId)
        const free =
          leaving ||
          (!open &&
            !kept.has(taskOf(taskId)) &&
            (yield* taskEnded(database, taskOf(taskId))))
        const forget = (left: ReadonlyArray<{ readonly processId: string }>) =>
          Effect.forEach(
            left,
            (row) =>
              forgetJoinedPlaceSession(database, row.processId).pipe(
                Effect.ignore,
              ),
            { discard: true },
          )
        const targets = [
          ...new Set(
            rows.flatMap((row) =>
              Option.getOrElse(decodeTargets(row.targetsJson), () => []),
            ),
          ),
        ]
        if (!free) {
          const keeps = open
            ? [...openSessions.entries()].find(
                ([, session]) =>
                  session.instanceId === place.instanceId &&
                  session.taskId === taskId,
              )?.[0]
            : rows[0]!.processId
          if (keeps !== undefined)
            yield* keepTargetsIn(place.instanceId, keeps, targets)
          yield* forget(rows.filter((row) => row.processId !== keeps))
          continue
        }
        if (
          yield* removeTaskFolders(place, {
            instanceId: place.instanceId,
            processId: rows[0]!.processId,
            taskId,
            targets,
          })
        ) {
          removed += 1
          yield* forget(rows)
        }
      }
      if (removed > 0)
        yield* Effect.logInfo(
          "Outer removed the Task folders of Tasks that ended, or of a place that leaves, on a joined place.",
          { place: place.placeId, tasks: removed },
        )
    }).pipe(Effect.ignore)
  yield* Effect.addFinalizer(() =>
    onlyWhenQuitting(
      Effect.forEach(
        [...openSessions.values()],
        (session) => session.prepared.physical.shutdown(STOPPED),
        { concurrency: "unbounded", discard: true },
      ).pipe(
        Effect.andThen(
          SubscriptionRef.get(joined.running).pipe(
            Effect.flatMap((running) =>
              Effect.forEach(
                [...running.values()],
                (place) => sweepFolders(place, true),
                { concurrency: "unbounded", discard: true },
              ),
            ),
          ),
        ),
        Effect.timeoutOption(STOP_CLEANUP_WAIT),
        Effect.flatMap((ended) =>
          Effect.logInfo(
            Option.isSome(ended)
              ? "The Gateway is stopping, so its Task sessions in joined places ended and removed their Task folders there while the places were still connected."
              : `The Gateway is stopping, and not every Task session in a joined place ended within ${Duration.format(STOP_CLEANUP_WAIT)}; their Task folders are removed when each place's Tasks are next released.`,
            { code: "joined_place_sessions_stopped" },
          ),
        ),
      ),
    ),
  )

  const driver: ExecutionEnvironmentHostBrokerDriver = {
    providerId: JOINED_PLACE_PROVIDER_ID,
    validatorFingerprint: VALIDATOR_FINGERPRINT,
    accepts: (binding) =>
      placeIdOfProfile(binding.profileId) !== undefined &&
      binding.requirement.kind === "kernel_local",
    attempt: {
      artifact: Effect.fail(
        placeError({
          code: "provider_unavailable",
          message:
            "A joined machine's runtime depends on the machine, so Outer names the machine to find it.",
        }),
      ),
      artifactFor,
    },
    place: {
      capacity: () =>
        Effect.succeed({
          limit: Number.MAX_SAFE_INTEGER,
          units: GATEWAY_BYTES_PER_TASK,
        }),
      prepare: (input) =>
        Effect.gen(function* () {
          const found = yield* runningPlace(input.preparation.placeId)
          if (Option.isNone(found))
            return yield* Effect.fail(
              yield* notRunning({
                spaceId: input.preparation.spaceId,
                placeId: input.preparation.placeId,
              }),
            )
          const place = found.value
          const processId = `joined-task:${yield* Effect.sync(() =>
            randomBytes(16).toString("hex"),
          )}`
          const takesOver =
            place.takesOverFolders &&
            (yield* liveJoinedPlaces(database).pipe(
              Effect.map((others) =>
                others.every(
                  (other) =>
                    other.instanceId === place.instanceId ||
                    other.workspaceRoot !== place.workspaceRoot,
                ),
              ),
              Effect.orElseSucceed(() => false),
            ))
          const handle = {
            instanceId: place.instanceId,
            processId,
            taskId: input.preparation.taskId,
            targets: input.workspace.hostBinding.mounts.map(
              (mount) => mount.targetPath,
            ),
          }
          preparingSessions.set(processId, {
            instanceId: place.instanceId,
            taskId: handle.taskId,
          })
          return yield* Effect.gen(function* () {
            yield* insertJoinedPlaceSession(database, {
              processId,
              instanceId: place.instanceId,
              taskId: handle.taskId,
              targetsJson: JSON.stringify(handle.targets),
              openedAtMillis: yield* Clock.currentTimeMillis,
            }).pipe(Effect.orDie)
            const prepared: PlaceDriverPrepared = {
              recoveryHandle: handle,
              value: handle,
              environmentDigest: sha256(
                canonicalJson({
                  instanceId: place.instanceId,
                  platform: place.platform,
                  architecture: place.architecture,
                  runtime: input.artifact.manifest.identity.sha256,
                }),
              ),
              processId,
              target: {
                endpoint: endpointOf(place),
                fence: fenceOf(place),
                workspaceBase: place.workspaceRoot,
                maxFrameBytes: MAX_FRAME_BYTES,
                guestPlatform: place.platform,
              },
              shareId: `joined:${processId}`,
            }
            const reask: Effect.Effect<ExecEndpointAnswer, PlaceError> =
              runningPlace(place.placeId).pipe(
                Effect.flatMap(
                  (current): Effect.Effect<ExecEndpointAnswer, PlaceError> =>
                    Option.isSome(current) &&
                    current.value.instanceId === place.instanceId
                      ? Effect.succeed({
                          kind: "endpoint" as const,
                          endpoint: endpointOf(place),
                        })
                      : awayNow(place).pipe(
                          Effect.flatMap((away) =>
                            away
                              ? Effect.fail(
                                  placeError({
                                    code: "shutdown",
                                    message: goneSentence(place.name, "away"),
                                  }),
                                )
                              : Effect.succeed({ kind: "gone" as const }),
                          ),
                        ),
                ),
              )
            const copiesWhenNeeded = input.guestPackCopiesWhenNeeded
            const copyRoots = copyRootsOf(place)
            let packsCopied: Deferred.Deferred<void, PlaceError> | undefined
            const sessionScope = yield* Effect.scope
            const packsReady = Effect.gen(function* () {
              if (copiesWhenNeeded === undefined) return
              let currentCopy = packsCopied
              if (currentCopy === undefined) {
                const copyDeferred = yield* Deferred.make<void, PlaceError>()
                packsCopied = copyDeferred
                currentCopy = copyDeferred
                yield* copiesWhenNeeded.pipe(
                  Effect.flatMap((copies) =>
                    copies.length === 0
                      ? Effect.void
                      : copyPacks(place, processId, copies),
                  ),
                  Effect.tapError((error) =>
                    Effect.logWarning(
                      "This computer's runtime packs were not copied into a joined place, so what needs them does not start there; its other calls run.",
                      {
                        code: "joined_place_packs_not_copied",
                        place: place.placeId,
                        message: error.message,
                      },
                    ),
                  ),
                  Effect.mapError((error) =>
                    placeError({
                      code: "launch_failed",
                      message: `${place.name} did not get this computer's runtime packs, so what needs them does not start there; its other calls run: ${error.message}`,
                    }),
                  ),
                  Effect.tapError(() =>
                    Effect.sync(() => {
                      if (packsCopied === copyDeferred) packsCopied = undefined
                    }),
                  ),
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      if (packsCopied === copyDeferred) packsCopied = undefined
                    }).pipe(
                      Effect.andThen(
                        Deferred.fail(
                          copyDeferred,
                          placeError({
                            code: "shutdown",
                            message: `${place.name} session closed before runtime packs finished copying.`,
                          }),
                        ).pipe(Effect.ignore),
                      ),
                    ),
                  ),
                  Deferred.into(copyDeferred),
                  Effect.forkIn(sessionScope),
                )
              }
              yield* Deferred.await(currentCopy)
            })
            const opened = yield* makeEndpointTaskPlace({
              preparation: input.preparation,
              place: input.place,
              artifact: input.artifact,
              runtimeAdmission: input.runtimeAdmission,
              workspace: input.workspace,
              content: input.content,
              prepared,
              reask,
              gone: goneSentence(place.name, "gone"),
              dialer: (endpoint) =>
                endpoint.path === endpointOf(place).path
                  ? joined.openStream(place.instanceId)
                  : undefined,
              close: Effect.void,
              unshare: () => Effect.void,
              leaving: leavingOf(place.instanceId),
              guestLaunch: guestLaunchOf(
                place,
                input.artifact.manifest.identity.sha256,
              ),
              readOnlyProcesses: "none",
              jobEnvironment: true,
              workspaceSession: TASK_FOLDER_SESSION,
              workspaceTaskId: taskOf(handle.taskId),
              reopensTaskFolders: place.reopensFolders ? true : undefined,
              keepsTaskFolders: place.reopensFolders ? true : undefined,
              takesOverTaskFolders:
                place.reopensFolders && takesOver ? true : undefined,
              keptToolServer: (key) => keeper.takeServer(place.instanceId, key),
              beforeProcess: (start) =>
                startNeedsGuestPacks(start, copyRoots)
                  ? packsReady
                  : Effect.void,
              instanceId: `${place.instanceId}:${handle.taskId}`,
              answerWithin: answerWithinOf(place),
              keep: keepFor(place.instanceId),
            }).pipe(Effect.provide(services))
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                openSessions.set(processId, {
                  instanceId: place.instanceId,
                  taskId: handle.taskId,
                  prepared: opened,
                })
                preparingSessions.delete(processId)
              }),
              () =>
                Effect.sync(() => openSessions.delete(processId)).pipe(
                  Effect.andThen(
                    unlessStoppingSilently(
                      runningPlace(place.placeId).pipe(
                        Effect.flatMap((current) =>
                          Option.isSome(current) &&
                          current.value.instanceId === place.instanceId
                            ? stopSessionRuntime(current.value, processId).pipe(
                                Effect.andThen(
                                  sweepFolders(current.value, false),
                                ),
                              )
                            : Effect.void,
                        ),
                        Effect.ignore,
                      ),
                    ),
                  ),
                ),
            )
            return opened
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                preparingSessions.delete(processId)
              }),
            ),
          )
        }),
      release: (input) =>
        Effect.gen(function* () {
          const handle = decodeRecoveryHandle(input.recoveryHandle)
          if (Option.isNone(handle)) return
          const running = yield* SubscriptionRef.get(joined.running)
          const place = running.get(handle.value.instanceId)
          if (place === undefined) return
          yield* stopSessionRuntime(place, handle.value.processId)
          yield* sweepFolders(place, false)
        }).pipe(Effect.as(null)),
    },
  }
  yield* drivers.holdCoreDriver(driver)

  const registered = new Map<string, string>()
  const provider = (place: JoinedPlace): PlaceProviderApi => ({
    capabilities: capabilityReport(place, computerId),
  })
  const follow = (running: ReadonlyMap<string, JoinedPlace>) =>
    Effect.gen(function* () {
      for (const [instanceId, registrationId] of registered)
        if (!running.has(instanceId)) {
          registered.delete(instanceId)
          yield* joined
            .ended(instanceId)
            .pipe(
              Effect.andThen(
                keeper.abandoned(instanceId, "its machine left Outer"),
              ),
              Effect.andThen(keeper.forgetServers(instanceId)),
              Effect.andThen(
                forgetPlaceProcesses(database, instanceId).pipe(Effect.ignore),
              ),
              Effect.forkIn(followScope),
            )
          yield* registry.unregister(registrationId).pipe(Effect.ignore)
        }
      for (const instanceId of copyPermits.keys())
        if (!running.has(instanceId)) copyPermits.delete(instanceId)
      for (const place of running.values()) {
        if (registered.has(place.instanceId)) continue
        yield* keeper.takeOver(keptInstanceOf(place))
        yield* keeper
          .reconnected(keptInstanceOf(place))
          .pipe(Effect.forkIn(followScope))
        yield* sweepFolders(place, false).pipe(Effect.forkIn(followScope))
        const registrationId = `${REGISTRATION_PREFIX}${place.instanceId}`
        yield* registry
          .register({
            registrationId,
            displayName: place.name,
            scopeKey: SCOPE_KEY,
            provider: provider(place),
            offerPermitted: true,
            presenceLive: true,
            capacityAvailable: true,
            joined: {
              spaceId: place.spaceId,
              placeId: place.placeId,
              labels: place.labels,
              state: "running",
            },
          })
          .pipe(
            Effect.tap(() =>
              Effect.sync(() =>
                registered.set(place.instanceId, registrationId),
              ),
            ),
            Effect.catch((cause) =>
              Effect.logWarning("A joined place could not be offered.", {
                place: place.placeId,
                cause: cause.message,
              }),
            ),
          )
      }
    })
  const followScope = yield* Effect.scope
  const sweepEvery = (
    every: Duration.Duration,
    sweep: (place: JoinedPlace, now: number) => Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const running = yield* SubscriptionRef.get(joined.running)
      for (const place of running.values())
        if (registered.has(place.instanceId)) yield* sweep(place, now)
    }).pipe(
      Effect.repeat(Schedule.spaced(every)),
      Effect.asVoid,
      Effect.forkScoped,
    )
  yield* sweepEvery(KEPT_SERVER_SWEEP, (place, now) =>
    keeper.expireServers(
      keptInstanceOf(place),
      now,
      Duration.toMillis(KEPT_SERVER_IDLE),
    ),
  )
  yield* sweepEvery(FOLDER_SWEEP, (place) => sweepFolders(place, false))
  yield* follow(yield* SubscriptionRef.get(joined.running))
  yield* SubscriptionRef.changes(joined.running).pipe(
    Stream.runForEach(follow),
    Effect.forkScoped,
  )
  const startedAt = yield* Clock.currentTimeMillis
  const awaited = (yield* liveJoinedPlaces(database)).flatMap((record) =>
    record.state === "away" &&
    startedAt - record.seenAtMillis <= Duration.toMillis(RUNNING_AT_STOP)
      ? [record.instanceId]
      : [],
  )
  if (awaited.length === 0) return
  const stillAwaited = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const running = yield* SubscriptionRef.get(joined.running)
    const records = yield* liveJoinedPlaces(database)
    return awaited.filter((instanceId) => {
      const record = records.find((row) => row.instanceId === instanceId)
      return (
        !running.has(instanceId) &&
        record !== undefined &&
        record.state === "away" &&
        now - record.seenAtMillis <
          Duration.toMillis(JOINED_PLACE_RESUME_WINDOW)
      )
    })
  })
  const waited = yield* Effect.timed(
    stillAwaited.pipe(
      Effect.repeat({
        until: (pending) => pending.length === 0,
        schedule: Schedule.spaced(RETURN_POLL),
      }),
      Effect.timeoutOption(RETURN_WAIT),
    ),
  )
  const running = yield* SubscriptionRef.get(joined.running)
  yield* Effect.logInfo(
    Option.isSome(waited[1])
      ? "Every joined place that was running when this computer stopped came back or is known gone, before its Tasks resumed."
      : `Not every joined place that was running when this computer stopped came back within ${Duration.format(RETURN_WAIT)}; its Tasks resume without the rest.`,
    {
      code: "joined_places_returned",
      awaited: awaited.length,
      back: awaited.filter((id) => running.has(id)).length,
      waitedMs: Duration.toMillis(waited[0]),
    },
  )
})
