import { execServerNotReached } from "@outermachines/visor/agent/socket-client"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  GatewayPlacesFolders,
  LOCAL_PLACES_SOCKET_NAME,
  LocalPlaceHub,
  localPlacesFolderCandidates,
  type LocalPlaceHubApi,
  type LocalPlaceInstance,
  type LocalPlaceRelayHandlers,
  type LocalPlaceRelayLaunch,
  type LocalPlaceExecLaunch,
  type LocalPlaceExecLaunchRestorer,
  type LocalPlaceRelayRestorer,
  observeLocalProcessBirth,
  observeLocalProcessSession,
  signalLocalProcess,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import {
  descendantsOf,
  openProcessTable,
  type ProcessRow,
  releaseProcessTreeAtExit,
} from "@outer/process-environment/process-tree"
import {
  placeDriverControlSocketName,
  placeError,
  placeErrorFromVisor,
  type PlaceError,
} from "@outer/services/place"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Ref,
  Schedule,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import { createHash, randomBytes } from "node:crypto"
import * as Net from "node:net"
import { placeServerHolderProcesses } from "#outer/execution-host/place-handles"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"
import {
  GATEWAY_PROCESS_STARTED_AT,
  recordedGatewayStartsMillis,
} from "#outer/runtime/gateway-start-record"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import {
  decodeJoinOpening,
  encodeJoinFrame,
  type JoinRelay,
  type JoinResume,
  type JoinStream,
} from "#outer/joined-places/join-wire"
import {
  installPlaceFence,
  makePlaceLink,
  type PlaceFence,
  type PlaceLink,
  readPlaceOpening,
  refuseConnection,
} from "#outer/joined-places/place-link"
import { nextPlaceSessionEpoch } from "#outer/joined-places/repository"
import { makeLocalPlaceKeeper, taskEnded } from "#outer/local-places/keeper"
import {
  closeDescriptor,
  type DescriptorHandover,
  openDescriptorHandover,
} from "#outer/local-places/descriptor-handover"
import {
  forgetGonePlaceInstances,
  forgetGonePlaceProcesses,
  forgetPlaceProcesses,
  heldPlaceProcesses,
  insertPlaceInstance,
  insertPlaceProcess,
  reownPlaceProcess,
  livePlaceInstances,
  type PlaceInstanceRecord,
  placeInstanceById,
  setPlaceInstanceFence,
  setPlaceInstanceProcess,
  setPlaceInstanceState,
  settlePlaceProcess,
} from "#outer/local-places/repository"
import { openPlaceSpool, placeOutputFolder } from "#outer/local-places/spool"
import {
  closeVmRelay,
  type AdoptedVmStream,
  openVmDialIn,
  ownSocketAt,
  serveVmRelay,
} from "#outer/local-places/vm-dial-in"
import {
  forgetOrphanPlaceRelays,
  forgetPlaceExecLaunch,
  forgetPlaceRelayLaunch,
  forgetPlaceRelaysOf,
  forgetUnusedPlaceRelays,
  insertPlaceExecLaunch,
  insertPlaceRelay,
  insertPlaceRelayLaunch,
  placeExecLaunchesOf,
  placeRelayById,
  placeRelayLaunchesOf,
  placeRelaysOf,
  unusedPlaceRelays,
} from "#outer/local-places/relay-repository"
import {
  placeRelaySealKey,
  sealPlaceRelayLaunch,
  unsealPlaceRelayLaunch,
} from "#outer/local-places/relay-seal"

const PLACE_SESSION_SCOPE = "local-places"
const LOCAL_PLACE_SPARES = 8
const UNIX_SOCKET_PATH_BYTES = 103
const INSTANCE_ID_PREFIX = "lp_"
const INSTANCE_ID_RANDOM_BYTES = 8
const LETTER_AND_INSTANCE_ID_BYTES =
  1 + INSTANCE_ID_PREFIX.length + Math.ceil((INSTANCE_ID_RANDOM_BYTES * 4) / 3)
const CONNECT_WAIT = Duration.seconds(10)
const VM_CONNECT_WAIT = Duration.minutes(3)
const RECONNECT_WINDOW = Duration.minutes(15)
const ADOPTED_IDLE = Duration.minutes(2)
const privateJob = (key: string | null | undefined) =>
  key?.startsWith("declared-job:") === true
const RETURN_WAIT = Duration.seconds(2)
const RELEASED_EXIT_WAIT = Duration.seconds(6)
const ENDED_PROCESSES_KEPT = Duration.minutes(10)
const TERMINATED_EXIT_WAIT = Duration.seconds(2)
const SWEEP_EVERY = Duration.seconds(5)
const RELAY_RESTORER_WAIT = Duration.seconds(30)
const EXEC_LAUNCH_RESTORE_WAIT = Duration.seconds(60)
const KEPT_LAUNCH_END_WAIT = Duration.seconds(30)
const RELAY_API_SUFFIX = ".api"
const RELAY_CAPABILITY = "relay"
const RELAY_HANDOVER_CAPABILITY = "relay-handover"
const SPARES_REFILL_CAPABILITY = "spares-refill"
const HANDOVER_SOCKET_NAME = "h"

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

const randomText = (bytes: number) =>
  Effect.sync(() => randomBytes(bytes).toString("base64url"))

const PlaceFenceSchema = Schema.Struct({
  leaseId: Schema.String,
  epoch: Schema.Number,
  tokenHash: Schema.String,
})

const decodeFence = Schema.decodeUnknownSync(
  Schema.fromJsonString(PlaceFenceSchema),
)

const notReached = (message: string) =>
  placeErrorFromVisor(execServerNotReached(new Error(message)))

const fitsSocket = (folder: string) =>
  Buffer.byteLength(folder) + 1 + LETTER_AND_INSTANCE_ID_BYTES <=
  UNIX_SOCKET_PATH_BYTES

const ownedBySelf = (info: FileSystem.File.Info) =>
  Option.getOrUndefined(info.uid) === process.getuid?.()

const stoppedPlaceSocket = (socketPath: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = Net.createConnection(socketPath)
    const finish = (stopped: boolean) => {
      socket.destroy()
      resume(Effect.succeed(stopped))
    }
    socket.once("connect", () => finish(false))
    socket.once("error", (cause: NodeJS.ErrnoException) =>
      finish(cause.code === "ECONNREFUSED"),
    )
    return Effect.sync(() => socket.destroy())
  }).pipe(
    Effect.timeoutOrElse({
      duration: "250 millis",
      orElse: () => Effect.succeed(false),
    }),
  )

const retirePlaceSocket = (fs: FileSystem.FileSystem, socketPath: string) =>
  Effect.gen(function* () {
    const info = yield* fs.lstat(socketPath)
    if (
      info.type !== "Socket" ||
      !ownedBySelf(info) ||
      (info.mode & 0o777) !== 0o600 ||
      Option.isNone(info.ino) ||
      !(yield* stoppedPlaceSocket(socketPath))
    )
      return
    const checked = yield* fs.lstat(socketPath)
    if (
      checked.type === "Socket" &&
      ownedBySelf(checked) &&
      checked.mode === info.mode &&
      checked.dev === info.dev &&
      Option.getOrUndefined(checked.ino) === info.ino.value
    )
      yield* fs.remove(socketPath)
  }).pipe(Effect.ignore)

const retireVmRelays = (folder: string, epoch: number) =>
  Effect.gen(function* () {
    if (epoch <= 1) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const name of yield* fs.readDirectory(folder)) {
      const old = /^[rj]([1-9][0-9]*)-[1-9][0-9]*$/u.exec(name)
      if (old && Number(old[1]) < epoch)
        yield* retirePlaceSocket(fs, path.join(folder, name))
    }
  }).pipe(Effect.ignore)

const privateFolder = (candidate: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const parent = path.dirname(candidate)
    yield* fs.makeDirectory(parent, { recursive: true, mode: 0o700 })
    const realParent = yield* fs.realPath(parent)
    const parentInfo = yield* fs.stat(realParent)
    if (parentInfo.type !== "Directory" || !ownedBySelf(parentInfo))
      return Option.none<string>()
    const folder = path.join(realParent, path.basename(candidate))
    yield* fs
      .makeDirectory(folder, { mode: 0o700 })
      .pipe(
        Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void),
      )
    const linked = yield* fs.readLink(folder).pipe(Effect.option)
    const info = yield* fs.stat(folder)
    const owner = Option.getOrUndefined(info.uid)
    if (Option.isSome(linked) || info.type !== "Directory")
      return yield* placeError({
        code: "policy_refused",
        message: `${folder}, where Outer keeps the socket this computer's places dial, is ${Option.isSome(linked) ? `a link to ${linked.value}` : "not a folder"}, so Outer does not listen there. Remove it and start Outer again.`,
      })
    if (!ownedBySelf(info))
      return yield* placeError({
        code: "policy_refused",
        message: `${folder}, where Outer keeps the socket this computer's places dial, belongs to another user${owner === undefined ? "" : ` (uid ${String(owner)})`}, so Outer does not listen there and no exec server can start. Remove it and start Outer again.`,
      })
    if ((info.mode & 0o777) !== 0o700) yield* fs.chmod(folder, 0o700)
    return Option.some(folder)
  })

const placesFolder = (runtimeRoot: string) =>
  Effect.gen(function* () {
    for (const candidate of yield* localPlacesFolderCandidates(runtimeRoot)) {
      if (!fitsSocket(candidate)) continue
      const real = yield* privateFolder(candidate)
      if (Option.isSome(real) && fitsSocket(real.value)) return real.value
    }
    return yield* placeError({
      code: "profile_unavailable",
      message: `No private folder for this computer's places is short enough for a Unix socket, so no exec server can reach Outer (runtime folder ${runtimeRoot}).`,
    })
  })

class LocalExecServerEnded extends Data.TaggedError("LocalExecServerEnded")<{
  readonly code: "ECONNREFUSED"
  readonly message: string
}> {}

export const LocalPlacesQuit = Context.Reference<
  Deferred.Deferred<{
    readonly quit: (reason: string) => Effect.Effect<void>
  }>
>("@outer/distro/LocalPlacesQuit", {
  defaultValue: () =>
    Deferred.makeUnsafe<{
      readonly quit: (reason: string) => Effect.Effect<void>
    }>(),
})

type Live = {
  readonly link: PlaceLink
  readonly credentialHash: string
  readonly relays: boolean
  readonly handover: boolean
}

type RelayUnit = {
  readonly handlers: LocalPlaceRelayHandlers
  readonly apiSocket: boolean
}

type PlaceTree = {
  readonly root: number
  readonly groups: ReadonlySet<number>
  readonly members: ReadonlyArray<{
    readonly pid: number
    readonly birthIdentity: string
  }>
}

type Adopted = {
  readonly instance: LocalPlaceInstance
  readonly since: number
}

export const startLocalPlaces = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scope = yield* Effect.scope
  const run = Effect.runForkWith(yield* Effect.context())
  const gatewayStartedAt = yield* Clock.currentTimeMillis
  const gatewayStarts = yield* recordedGatewayStartsMillis(database)
  const epoch = yield* nextPlaceSessionEpoch(database, PLACE_SESSION_SCOPE)
  const runtimeRoot = outerRuntimeRoots(path).root
  const folder = yield* placesFolder(runtimeRoot)
  yield* retireVmRelays(folder, epoch)
  const socketPath = path.join(folder, LOCAL_PLACES_SOCKET_NAME)
  const handover = yield* openDescriptorHandover(
    path.join(folder, HANDOVER_SOCKET_NAME),
  ).pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      Effect.logWarning(
        "Outer cannot be handed this computer's places' listeners, so their commands' connections reach it through each place's exec server.",
        { cause: cause.message },
      ).pipe(Effect.as(Option.none())),
    ),
  )
  const vmDialIn = yield* openVmDialIn({
    folder,
    onSocket: (socket, adopted) => onSocket(socket, adopted),
    onLost: (instanceId) => {
      const live = links.get(instanceId)
      if (live !== undefined) run(live.link.streamLost)
    },
    onVmEnded: (instanceId) => run(endInstance(instanceId, "its VM stopped")),
  }).pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      Effect.logWarning(
        "Outer cannot take this computer's VMs' connections, so no VM can reach it.",
        { cause: cause.message },
      ).pipe(Effect.as(Option.none())),
    ),
  )
  const vmRelays = new Map<
    string,
    { readonly scope: Scope.Closeable; readonly socketPath: string }
  >()
  let vmRelayCount = 0
  const links = new Map<string, Live>()
  const quietSince = new Map<string, number>()
  const arrivals = new Map<string, Deferred.Deferred<void>>()
  const admissions = new Map<string, Semaphore.Semaphore>()
  const minted = new Set<string>()
  const claimed = new Set<string>()
  const adopted = new Map<string, Adopted>()
  const ending = new Map<string, Deferred.Deferred<void>>()
  const unconfirmed = new Map<string, string>()
  const quitting = yield* Ref.make<string | null>(null)
  const quitStarted = Deferred.makeUnsafe<string>()
  const returning = new Set<string>()
  const returned = Deferred.makeUnsafe<void>()
  const noteReturned = (instanceId: string) => {
    returning.delete(instanceId)
    if (returning.size === 0) Deferred.doneUnsafe(returned, Exit.void)
  }
  let generation = 0
  const endsWhenFree = new Map<string, string>()
  const sealKeys = new Map<string, Buffer>()
  const relayUnits = new Map<string, RelayUnit>()
  const relayInstances = new Map<string, string>()
  const handedOn = new Map<string, PlaceLink>()
  const handoverTurns = new Map<string, Semaphore.Semaphore>()
  const restoringRelays = new Map<
    string,
    Deferred.Deferred<LocalPlaceRelayHandlers | undefined>
  >()
  const restoredScopes = new Map<string, Scope.Closeable>()
  const relayRestorer = Deferred.makeUnsafe<LocalPlaceRelayRestorer>()
  const execLaunchRestorer = Deferred.makeUnsafe<LocalPlaceExecLaunchRestorer>()
  const restoredExecLaunches = new Map<
    string,
    {
      readonly slot: string
      readonly scope: Scope.Closeable
      readonly launch: LocalPlaceExecLaunch
    }
  >()
  const restoredExecPorts = new Map<
    string,
    { readonly instanceId: string; readonly port: number }
  >()
  const restoredRelayLaunches = new Map<
    string,
    { readonly instanceId: string; readonly end: Effect.Effect<void> }
  >()
  const takenExecLaunches = new Map<string, string>()
  const launchesEnding = new Set<string>()
  const execEgressPorts = new Map<string, Set<number>>()
  const execLaunchesRestoring = new Map<string, Deferred.Deferred<void>>()
  const execEgressPortsHeld = (instanceId: string) => {
    let held = execEgressPorts.get(instanceId)
    if (held === undefined) {
      held = new Set<number>()
      execEgressPorts.set(instanceId, held)
    }
    return held
  }
  const execLaunchSlot = (input: {
    readonly instanceId: string
    readonly taskId: string
    readonly key: string
  }) => `${input.instanceId}\u0000${input.taskId}\u0000${input.key}`
  const endRestoredExecLaunches = (
    ending: (restored: { readonly slot: string }) => boolean,
  ) =>
    Effect.suspend(() => {
      const ended = [...restoredExecLaunches.entries()].filter(([, restored]) =>
        ending(restored),
      )
      for (const [launchId] of ended) restoredExecLaunches.delete(launchId)
      return Effect.forEach(
        ended,
        ([, restored]) => Scope.close(restored.scope, Exit.void),
        { discard: true },
      ).pipe(Effect.as(ended.map(([, restored]) => restored.launch)))
    })
  const endRestoredExecLaunchesOf = (instanceId: string) =>
    endRestoredExecLaunches((restored) =>
      restored.slot.startsWith(`${instanceId}\u0000`),
    )
  const forgetRestoredLaunchesOf = (instanceId: string) => {
    for (const [launchId, held] of restoredExecPorts)
      if (held.instanceId === instanceId) restoredExecPorts.delete(launchId)
    for (const [launchId, restored] of restoredRelayLaunches)
      if (restored.instanceId === instanceId)
        restoredRelayLaunches.delete(launchId)
    for (const [launchId, owner] of takenExecLaunches)
      if (owner === instanceId) takenExecLaunches.delete(launchId)
  }
  const keptBefore = (row: { readonly madeAtMillis: number }) =>
    row.madeAtMillis < gatewayStartedAt
  const gatewayRuns = [
    ...new Set([...gatewayStarts, GATEWAY_PROCESS_STARTED_AT]),
  ].toSorted((left, right) => left - right)
  const runOf = (atMillis: number) =>
    gatewayRuns.findLast((startedAt) => startedAt <= atMillis) ??
    Number.NEGATIVE_INFINITY
  type KeptWork = {
    readonly taskId: string | null
    readonly startedAtMillis: number
  }
  const keptWorkOf = (instanceId: string) =>
    heldPlaceProcesses(database, instanceId).pipe(
      Effect.map(
        (rows): ReadonlyArray<KeptWork> =>
          rows.filter(
            (row) =>
              row.role !== "command-host" &&
              row.role !== "bridge" &&
              row.role !== "runner",
          ),
      ),
      Effect.option,
    )
  const servesKeptWork = (
    launch: { readonly taskId: string; readonly madeAtMillis: number },
    work: Option.Option<ReadonlyArray<KeptWork>>,
    onlyItsRun: boolean,
  ) =>
    Option.match(work, {
      onNone: () => true,
      onSome: (held) =>
        held.some(
          (process) =>
            (process.taskId === null || process.taskId === launch.taskId) &&
            (!onlyItsRun ||
              (launch.madeAtMillis <= process.startedAtMillis &&
                runOf(launch.madeAtMillis) === runOf(process.startedAtMillis))),
        ),
    })
  const lapseReason = (ended: boolean) =>
    ended ? "the Task ended" : "none of the commands it served still runs"
  const endKeptExecLaunch = (
    instance: LocalPlaceInstance,
    row: {
      readonly launchId: string
      readonly taskId: string
      readonly restoreJson: string
    },
    othersKept: ReadonlyArray<string>,
    reason: string,
  ) =>
    Effect.gen(function* () {
      const restored = restoredExecLaunches.get(row.launchId)
      restoredExecLaunches.delete(row.launchId)
      if (restored !== undefined) yield* Scope.close(restored.scope, Exit.void)
      const held = restoredExecPorts.get(row.launchId)
      restoredExecPorts.delete(row.launchId)
      if (held !== undefined)
        execEgressPorts.get(held.instanceId)?.delete(held.port)
      const restorer = yield* Deferred.await(execLaunchRestorer)
      const ended = yield* Effect.exit(
        restorer
          .end({
            instance,
            restore: row.restoreJson,
            othersKept,
            egressPortsHeld: execEgressPortsHeld(instance.instanceId),
          })
          .pipe(Effect.timeout(KEPT_LAUNCH_END_WAIT)),
      )
      if (Exit.isFailure(ended)) {
        yield* Effect.logInfo(
          "Outer could not end the network a VM kept for a Task; it tries again while the VM is connected.",
          {
            instanceId: instance.instanceId,
            taskId: row.taskId,
            reason,
            cause: Cause.pretty(ended.cause),
          },
        )
        return
      }
      yield* forgetPlaceExecLaunch(database, row.launchId).pipe(Effect.ignore)
      yield* Effect.logInfo(
        `Outer ended the network a VM kept for Task ${row.taskId}: ${reason}.`,
        { instanceId: instance.instanceId, launchId: row.launchId },
      )
    })
  const endLapsedExecLaunches = <
    Row extends {
      readonly launchId: string
      readonly taskId: string
      readonly restoreJson: string
      readonly madeAtMillis: number
    },
  >(
    instance: LocalPlaceInstance,
    rows: ReadonlyArray<Row>,
  ) =>
    Effect.gen(function* () {
      const ended = new Map<string, boolean>()
      for (const row of rows)
        if (!ended.has(row.taskId))
          ended.set(row.taskId, yield* taskEnded(database, row.taskId))
      const work = rows.some(keptBefore)
        ? yield* keptWorkOf(instance.instanceId)
        : Option.none()
      const lapsed = (row: Row) =>
        keptBefore(row) &&
        (ended.get(row.taskId) === true ||
          (!takenExecLaunches.has(row.launchId) &&
            !servesKeptWork(row, work, false)))
      const live = rows.filter((row) => !lapsed(row))
      for (const row of rows)
        if (lapsed(row))
          yield* endKeptExecLaunch(
            instance,
            row,
            live.map((other) => other.restoreJson),
            lapseReason(ended.get(row.taskId) === true),
          )
      return live
    })
  const endKeptRelayLaunch = (
    row: {
      readonly launchId: string
      readonly relayId: string
      readonly taskId: string
    },
    reason: string,
  ) =>
    Effect.gen(function* () {
      const restored = restoredRelayLaunches.get(row.launchId)
      restoredRelayLaunches.delete(row.launchId)
      if (restored !== undefined) yield* restored.end
      yield* forgetPlaceRelayLaunch(database, row.launchId).pipe(Effect.ignore)
      yield* Effect.logInfo(
        `Outer ended the network a place kept for Task ${row.taskId}: ${reason}.`,
        { relayId: row.relayId, launchId: row.launchId },
      )
    })
  const endLapsedRelayLaunches = <
    Row extends {
      readonly launchId: string
      readonly relayId: string
      readonly taskId: string
      readonly madeAtMillis: number
    },
  >(
    instanceId: string,
    rows: ReadonlyArray<Row>,
  ) =>
    Effect.gen(function* () {
      const work = rows.some(keptBefore)
        ? yield* keptWorkOf(instanceId)
        : Option.none()
      const live: Array<Row> = []
      for (const row of rows) {
        if (!keptBefore(row)) {
          live.push(row)
          continue
        }
        const ended = yield* taskEnded(database, row.taskId)
        if (ended || !servesKeptWork(row, work, true))
          yield* endKeptRelayLaunch(row, lapseReason(ended))
        else live.push(row)
      }
      return live
    })
  const endLapsedLaunchesOf = (record: PlaceInstanceRecord) =>
    Effect.gen(function* () {
      const instanceId = record.instanceId
      if (launchesEnding.has(instanceId)) return
      launchesEnding.add(instanceId)
      yield* Effect.forkIn(
        endLapsedLaunchesNow(record).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              launchesEnding.delete(instanceId)
            }),
          ),
        ),
        scope,
      )
    })
  const endLapsedLaunchesNow = (record: PlaceInstanceRecord) =>
    Effect.gen(function* () {
      const instanceId = record.instanceId
      if (
        !execLaunchesRestoring.has(instanceId) &&
        Deferred.isDoneUnsafe(execLaunchRestorer)
      ) {
        const rows = yield* placeExecLaunchesOf(database, instanceId)
        if (rows.some(keptBefore))
          yield* endLapsedExecLaunches(instanceOf(record), rows)
      }
      for (const relay of yield* placeRelaysOf(database, instanceId)) {
        if (restoringRelays.has(relay.relayId)) continue
        const rows = yield* placeRelayLaunchesOf(database, relay.relayId)
        if (rows.some(keptBefore))
          yield* endLapsedRelayLaunches(instanceId, rows)
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Outer could not end the network a place kept.", {
          instanceId: record.instanceId,
          cause: Cause.pretty(cause),
        }),
      ),
    )
  const openExecLaunch = (
    instanceId: string,
    row: {
      readonly launchId: string
      readonly taskId: string
      readonly launchKey: string
      readonly sealed: string
      readonly restoreJson: string
    },
  ) =>
    Effect.gen(function* () {
      const key = sealKeys.get(instanceId)
      if (key === undefined) return Option.none<LocalPlaceExecLaunch>()
      const secret = yield* unsealPlaceRelayLaunch(key, row.sealed).pipe(
        Effect.option,
      )
      return Option.map(secret, (opened) => ({
        launchId: row.launchId,
        taskId: row.taskId,
        key: row.launchKey,
        secret: opened,
        restore: row.restoreJson,
      }))
    })
  const restoreExecLaunchesOf = (instance: LocalPlaceInstance) =>
    Effect.gen(function* () {
      const rows = yield* placeExecLaunchesOf(database, instance.instanceId)
      if (rows.length === 0) return
      const restorer = yield* Deferred.await(execLaunchRestorer).pipe(
        Effect.timeoutOrElse({
          duration: RELAY_RESTORER_WAIT,
          orElse: () =>
            Effect.fail(
              notReached(
                "Outer could not take over the network of a VM's kept commands.",
              ),
            ),
        }),
      )
      let restored = 0
      for (const row of yield* endLapsedExecLaunches(instance, rows)) {
        const launch = yield* openExecLaunch(instance.instanceId, row)
        if (Option.isNone(launch)) continue
        const slot = execLaunchSlot({
          instanceId: instance.instanceId,
          taskId: row.taskId,
          key: row.launchKey,
        })
        yield* endRestoredExecLaunches((restored) => restored.slot === slot)
        const launchScope = yield* Scope.fork(scope)
        restoredExecLaunches.set(row.launchId, {
          slot,
          scope: launchScope,
          launch: launch.value,
        })
        const bound = yield* restorer
          .restore({
            instance,
            launch: launch.value,
            holdPort: (port) => {
              execEgressPortsHeld(instance.instanceId).add(port)
              restoredExecPorts.set(row.launchId, {
                instanceId: instance.instanceId,
                port,
              })
            },
          })
          .pipe(
            Scope.provide(launchScope),
            Effect.as(true),
            Effect.catchCause((cause) =>
              Effect.logInfo(
                "A launch of a VM's kept commands was not taken over; its commands' new connections wait for the Task's next session.",
                {
                  instanceId: instance.instanceId,
                  taskId: row.taskId,
                  cause: Cause.pretty(cause),
                },
              ).pipe(
                Effect.andThen(
                  endRestoredExecLaunches((restored) => restored.slot === slot),
                ),
                Effect.as(false),
              ),
            ),
          )
        if (bound) restored += 1
      }
      if (restored > 0)
        yield* Effect.logInfo(
          "Outer took over the network of commands a VM kept running through a Gateway restart.",
          { instanceId: instance.instanceId, launches: restored },
        )
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer could not take over the network of a VM's kept commands.",
          { instanceId: instance.instanceId, cause: Cause.pretty(cause) },
        ),
      ),
    )

  const arrivalOf = (instanceId: string) => {
    let arrival = arrivals.get(instanceId)
    if (arrival === undefined) {
      arrival = Deferred.makeUnsafe<void>()
      arrivals.set(instanceId, arrival)
    }
    return arrival
  }

  const admissionOf = (instanceId: string) => {
    let admission = admissions.get(instanceId)
    if (admission === undefined) {
      admission = Semaphore.makeUnsafe(1)
      admissions.set(instanceId, admission)
    }
    return admission
  }

  const forget = (instanceId: string) => {
    links.delete(instanceId)
    arrivals.delete(instanceId)
    admissions.delete(instanceId)
    handoverTurns.delete(instanceId)
    minted.delete(instanceId)
    claimed.delete(instanceId)
    adopted.delete(instanceId)
    execEgressPorts.delete(instanceId)
    execLaunchesRestoring.delete(instanceId)
    forgetRestoredLaunchesOf(instanceId)
  }

  const openStreamOf = (instanceId: string) =>
    Effect.suspend(() => {
      const live = links.get(instanceId)
      return live === undefined
        ? notConnected(instanceId)
        : live.link.openStream
    })

  const instanceOf = (record: PlaceInstanceRecord): LocalPlaceInstance => {
    const fence = decodeFence(record.fenceJson)
    return {
      instanceId: record.instanceId,
      folder: record.folder,
      processId: record.processId ?? 0,
      birthIdentity: record.birthIdentity ?? "",
      executablePath: record.executablePath,
      instanceKey: record.instanceKey,
      fence: { leaseId: fence.leaseId, epoch: fence.epoch },
      openStream: openStreamOf(record.instanceId),
    }
  }

  const alive = (record: PlaceInstanceRecord) =>
    record.processId === null || record.birthIdentity === null
      ? Effect.succeed(false)
      : observeLocalProcessBirth(record.processId).pipe(
          Effect.map((birth) => birth === record.birthIdentity),
          Effect.orElseSucceed(() => false),
        )

  const notConnected = (instanceId: string) =>
    Effect.gen(function* () {
      const record = yield* placeInstanceById(database, instanceId).pipe(
        Effect.orElseSucceed(() => undefined),
      )
      const running =
        record !== undefined &&
        record.state !== "gone" &&
        (yield* alive(record))
      return yield* Effect.fail(
        running
          ? notReached("The place's exec server is not connected to Outer.")
          : placeErrorFromVisor(
              execServerNotReached(
                new LocalExecServerEnded({
                  code: "ECONNREFUSED",
                  message: "The place's exec server has ended.",
                }),
              ),
            ),
      )
    })

  const exited = (record: PlaceInstanceRecord, within: Duration.Duration) =>
    Effect.gen(function* () {
      while (yield* alive(record)) yield* Effect.sleep("50 millis")
    }).pipe(
      Effect.as(true),
      Effect.timeoutOrElse({
        duration: within,
        orElse: () => Effect.succeed(false),
      }),
    )

  const endByProcess = (record: PlaceInstanceRecord) =>
    Effect.gen(function* () {
      if (record.processId === null || !(yield* alive(record))) return
      yield* signalLocalProcess(record.processId, "SIGTERM").pipe(Effect.ignore)
      if (yield* exited(record, RELEASED_EXIT_WAIT)) return
      if (yield* alive(record))
        yield* signalLocalProcess(record.processId, "SIGKILL").pipe(
          Effect.ignore,
        )
      yield* exited(record, TERMINATED_EXIT_WAIT)
    })

  const processRows = Effect.acquireUseRelease(
    openProcessTable,
    (table) => Effect.sync(() => table.read() ?? []),
    (table) => table.close,
  )

  const bornAs = (processId: number, birthIdentity: string) =>
    observeLocalProcessBirth(processId).pipe(
      Effect.map((birth) => birth === birthIdentity),
      Effect.orElseSucceed(() => false),
    )

  const inSessionOf = (
    root: number,
    rows: ReadonlyArray<ProcessRow>,
    known: ReadonlySet<number>,
    groups?: ReadonlySet<number>,
  ) =>
    Effect.forEach(
      rows.filter(
        (row) =>
          row.pid > 1 &&
          row.pid !== root &&
          row.pid !== process.pid &&
          !known.has(row.pid) &&
          (groups === undefined || groups.has(row.pgid)),
      ),
      (row) =>
        observeLocalProcessSession(row.pid).pipe(
          Effect.map((session) => (session === root ? [row.pid] : [])),
        ),
    ).pipe(Effect.map((found) => found.flat()))

  const withBirths = (pids: ReadonlyArray<number>) =>
    Effect.forEach(pids, (pid) =>
      observeLocalProcessBirth(pid).pipe(
        Effect.map((birth) =>
          birth === null ? [] : [{ pid, birthIdentity: birth }],
        ),
        Effect.orElseSucceed(() => []),
      ),
    ).pipe(Effect.map((found) => found.flat()))

  const heldForServers = (rows: ReadonlyArray<ProcessRow>) =>
    Effect.gen(function* () {
      const held = new Set<number>()
      for (const holder of yield* placeServerHolderProcesses(database).pipe(
        Effect.orElseSucceed(() => []),
      ))
        if (yield* bornAs(holder.processId, holder.birthIdentity)) {
          held.add(holder.processId)
          for (const row of descendantsOf(rows, holder.processId))
            held.add(row.pid)
        }
      return held
    })

  const treeOf = (record: PlaceInstanceRecord) =>
    Effect.gen(function* () {
      if (record.processId === null || !(yield* alive(record))) return undefined
      const root = record.processId
      const rows = yield* processRows
      const held = yield* heldForServers(rows)
      const known = new Set(
        descendantsOf(rows, root)
          .map((row) => row.pid)
          .filter((pid) => !held.has(pid)),
      )
      for (const pid of yield* inSessionOf(
        root,
        rows,
        new Set([...known, ...held]),
      ))
        known.add(pid)
      const groups = new Set([
        root,
        ...rows.flatMap((row) => (known.has(row.pid) ? [row.pgid] : [])),
      ])
      groups.delete(process.pid)
      const tree: PlaceTree = {
        root,
        groups,
        members: yield* withBirths([...known]),
      }
      return tree
    }).pipe(Effect.orElseSucceed(() => undefined))

  const endTree = (tree: PlaceTree | undefined, instanceId: string) =>
    Effect.gen(function* () {
      if (tree === undefined) return
      const known = new Set(tree.members.map((member) => member.pid))
      const later = yield* withBirths(
        yield* inSessionOf(tree.root, yield* processRows, known, tree.groups),
      )
      const members = [...tree.members, ...later]
      const living = Effect.filter(members, (member) =>
        bornAs(member.pid, member.birthIdentity),
      )
      const signalled = yield* living
      for (const member of signalled)
        yield* signalLocalProcess(member.pid, "SIGTERM").pipe(Effect.ignore)
      yield* Effect.gen(function* () {
        while ((yield* living).length > 0) yield* Effect.sleep("50 millis")
      }).pipe(Effect.timeoutOption(TERMINATED_EXIT_WAIT))
      const stubborn = yield* living
      for (const member of stubborn)
        yield* signalLocalProcess(member.pid, "SIGKILL").pipe(Effect.ignore)
      if (signalled.length > 0)
        yield* Effect.logInfo(
          "Outer ended the processes a local place left behind when its exec server went.",
          {
            instanceId,
            ended: signalled.map((member) => member.pid),
            killed: stubborn.map((member) => member.pid),
          },
        )
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer could not end every process a local place left behind.",
          { instanceId, cause: Cause.pretty(cause) },
        ),
      ),
    )

  const endInstance = (
    instanceId: string,
    reason: string,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const running = ending.get(instanceId)
      if (running !== undefined) {
        yield* Deferred.await(running)
        return
      }
      const done = Deferred.makeUnsafe<void>()
      ending.set(instanceId, done)
      quietSince.delete(instanceId)
      yield* Effect.gen(function* () {
        const record = yield* placeInstanceById(database, instanceId)
        const live = links.get(instanceId)
        if (record !== undefined && record.state !== "gone")
          yield* Effect.logInfo("Outer ends a local place's exec server.", {
            instanceId,
            processId: record.processId,
            reason,
          })
        const tree =
          record !== undefined && record.state !== "gone"
            ? yield* treeOf(record)
            : undefined
        yield* keeper.abandoned(instanceId, `its place ended: ${reason}`)
        if (live !== undefined) yield* live.link.release(reason)
        if (record !== undefined && record.state !== "gone") {
          const left =
            live === undefined
              ? false
              : yield* exited(record, RELEASED_EXIT_WAIT)
          if (!left) yield* endByProcess(record)
          yield* endTree(tree, instanceId)
          if (privateJob(record.instanceKey) && record.processId !== null) {
            const stopped =
              record.birthIdentity !== null &&
              (yield* observeLocalProcessBirth(record.processId).pipe(
                Effect.map((birth) => birth !== record.birthIdentity),
                Effect.orElseSucceed(() => false),
              ))
            if (!stopped) {
              if (!unconfirmed.has(instanceId))
                yield* Effect.logWarning(
                  "Outer could not confirm the end of a private job's Place.",
                  { instanceId },
                )
              unconfirmed.set(instanceId, record.executablePath)
              return
            }
            if (
              instanceId.startsWith(INSTANCE_ID_PREFIX) &&
              path.basename(instanceId) === instanceId &&
              instanceId.length + 1 === LETTER_AND_INSTANCE_ID_BYTES
            )
              yield* retirePlaceSocket(
                fs,
                path.join(folder, placeDriverControlSocketName(instanceId)),
              )
          }
          yield* setPlaceInstanceState(database, {
            instanceId,
            state: "gone",
            atMillis: yield* Clock.currentTimeMillis,
            goneReason: reason,
          })
          yield* fs
            .remove(record.folder, { recursive: true })
            .pipe(Effect.ignore)
        }
        yield* Effect.forkIn(
          Effect.sleep(ENDED_PROCESSES_KEPT).pipe(
            Effect.andThen(forgetPlaceProcesses(database, instanceId)),
            Effect.ignore,
          ),
          scope,
        )
        yield* forgetRelaysOf(instanceId)
        yield* closeVmRelay(vmRelays, instanceId)
        yield* keeper.forgetServers(instanceId)
        yield* fs
          .remove(placeOutputFolder(path, runtimeRoot, instanceId), {
            recursive: true,
          })
          .pipe(Effect.ignore)
        endsWhenFree.delete(instanceId)
        unconfirmed.delete(instanceId)
        if (record?.processId != null)
          yield* releaseProcessTreeAtExit(record.processId)
        forget(instanceId)
        noteReturned(instanceId)
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A local place's exec server could not be ended.", {
            instanceId,
            cause: Cause.pretty(cause),
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            ending.delete(instanceId)
            Deferred.doneUnsafe(done, Exit.void)
          }),
        ),
      )
    })

  const forgetRelaysOf = (instanceId: string) =>
    Effect.gen(function* () {
      const restored = restoredScopes.get(instanceId)
      restoredScopes.delete(instanceId)
      if (restored !== undefined) yield* Scope.close(restored, Exit.void)
      forgetRestoredLaunchesOf(instanceId)
      yield* releaseRelaysOf(instanceId)
      for (const [relayId, owner] of relayInstances)
        if (owner === instanceId) {
          relayInstances.delete(relayId)
          relayUnits.delete(relayId)
        }
      sealKeys.delete(instanceId)
      yield* forgetPlaceRelaysOf(database, instanceId).pipe(Effect.ignore)
    })

  const releaseRelaysOf = (instanceId: string) =>
    Effect.suspend(() =>
      Effect.forEach(
        relaysOwnedBy(instanceId),
        (relayId) => {
          handedOn.delete(relayId)
          return relayUnits.get(relayId)?.handlers.release ?? Effect.void
        },
        { discard: true },
      ),
    )

  const handedDescriptor = (
    taker: DescriptorHandover,
    live: Live,
    relayId: string,
  ) =>
    Effect.gen(function* () {
      const nonce = yield* randomText(32)
      taker.expect(nonce)
      const handed = yield* Effect.exit(
        live.link.relayHandover({
          relayId,
          nonce,
          socket: taker.socketPath,
        }),
      )
      if (Exit.isFailure(handed)) {
        taker.forget(nonce)
        yield* Effect.logInfo(
          "A place kept its listener, so its commands' connections reach Outer through it.",
          { relayId, cause: Cause.pretty(handed.cause) },
        )
        return undefined
      }
      const descriptor = taker.take(nonce)
      if (Option.isSome(descriptor)) return descriptor.value
      yield* live.link.relayAccept(relayId)
      yield* Effect.logWarning(
        "A place said it handed Outer its listener and none arrived, so the place listens again itself.",
        { relayId },
      )
      return undefined
    })

  const handOverRelay = (instanceId: string, relayId: string) =>
    handoverTurnOf(instanceId).withPermits(1)(
      handOverRelayNow(instanceId, relayId),
    )

  const handoverTurnOf = (instanceId: string) => {
    const existing = handoverTurns.get(instanceId)
    if (existing !== undefined) return existing
    const made = Semaphore.makeUnsafe(1)
    handoverTurns.set(instanceId, made)
    return made
  }

  const handOverRelayNow = (instanceId: string, relayId: string) =>
    Effect.gen(function* () {
      const live = links.get(instanceId)
      const unit = relayUnits.get(relayId)
      if (
        Option.isNone(handover) ||
        live === undefined ||
        !live.handover ||
        unit === undefined ||
        handedOn.get(relayId) === live.link
      )
        return
      const egress = yield* handedDescriptor(handover.value, live, relayId)
      const apiRelayId = `${relayId}${RELAY_API_SUFFIX}`
      const api = unit.apiSocket
        ? yield* handedDescriptor(handover.value, live, apiRelayId)
        : undefined
      if (egress === undefined && api === undefined) return
      if (links.get(instanceId)?.link !== live.link) {
        if (egress !== undefined) closeDescriptor(egress)
        if (api !== undefined) closeDescriptor(api)
        return
      }
      const adopted = yield* Effect.exit(unit.handlers.adopt({ egress, api }))
      if (Exit.isSuccess(adopted)) handedOn.set(relayId, live.link)
      else {
        if (egress !== undefined) {
          closeDescriptor(egress)
          yield* live.link.relayAccept(relayId)
        }
        if (api !== undefined) {
          closeDescriptor(api)
          yield* live.link.relayAccept(apiRelayId)
        }
        yield* Effect.logWarning(
          "Outer could not accept on the listener a place handed it, so the place listens again itself.",
          { instanceId, relayId, cause: Cause.pretty(adopted.cause) },
        )
      }
    })

  const relaysOwnedBy = (instanceId: string) =>
    [...relayInstances.entries()].flatMap(([relayId, owner]) =>
      owner === instanceId ? [relayId] : [],
    )

  const handOverAll = (instanceId: string) =>
    Effect.suspend(() =>
      Effect.forEach(
        relaysOwnedBy(instanceId),
        (relayId) => handOverRelay(instanceId, relayId),
        { discard: true },
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Outer could not take a place's listeners.", {
          instanceId,
          cause: Cause.pretty(cause),
        }),
      ),
    )

  const restoredScopeOf = (instanceId: string) =>
    Effect.gen(function* () {
      const existing = restoredScopes.get(instanceId)
      if (existing !== undefined) return existing
      const made = yield* Scope.fork(scope)
      restoredScopes.set(instanceId, made)
      return made
    })

  const restoreRelay = (instanceId: string, relayId: string) =>
    Effect.gen(function* () {
      const record = yield* placeRelayById(database, relayId)
      const key = sealKeys.get(instanceId)
      if (
        record === undefined ||
        record.instanceId !== instanceId ||
        key === undefined
      )
        return undefined
      const rows = yield* endLapsedRelayLaunches(
        instanceId,
        yield* placeRelayLaunchesOf(database, relayId),
      )
      const launches: Array<LocalPlaceRelayLaunch> = []
      for (const row of rows) {
        const secret = yield* unsealPlaceRelayLaunch(key, row.sealed).pipe(
          Effect.option,
        )
        if (Option.isNone(secret)) continue
        launches.push({
          launchId: row.launchId,
          taskId: row.taskId,
          secret: secret.value,
          restore: row.restoreJson,
        })
      }
      if (launches.length === 0) return undefined
      const restorer = yield* Deferred.await(relayRestorer).pipe(
        Effect.timeoutOrElse({
          duration: RELAY_RESTORER_WAIT,
          orElse: () =>
            Effect.fail(
              notReached(
                "Outer could not take over the network of a place's kept commands.",
              ),
            ),
        }),
      )
      const restoredScope = yield* restoredScopeOf(instanceId)
      const { handlers, launches: restoredLaunches } = yield* restorer({
        relayId,
        port: record.port,
        socketPath: record.socketPath,
        launches,
      }).pipe(Scope.provide(restoredScope))
      for (const [launchId, end] of restoredLaunches)
        restoredRelayLaunches.set(launchId, { instanceId, end })
      relayUnits.set(relayId, {
        handlers,
        apiSocket: record.socketPath !== null,
      })
      relayInstances.set(relayId, instanceId)
      yield* Effect.logInfo(
        "Outer took over the network of commands a place kept running through a Gateway restart.",
        { instanceId, relayId, launches: launches.length },
      )
      return handlers
    })

  const restoreRelaysOf = (instanceId: string) =>
    placeRelaysOf(database, instanceId).pipe(
      Effect.flatMap((relays) =>
        Effect.forEach(relays, (relay) => relayOf(instanceId, relay.relayId), {
          discard: true,
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer could not read where a returning place listens.",
          { instanceId, cause: Cause.pretty(cause) },
        ),
      ),
    )

  const relayOf = (instanceId: string, relayId: string) =>
    Effect.gen(function* () {
      const known = relayUnits.get(relayId)
      if (known !== undefined) return known.handlers
      const running = restoringRelays.get(relayId)
      if (running !== undefined) return yield* Deferred.await(running)
      const done = Deferred.makeUnsafe<LocalPlaceRelayHandlers | undefined>()
      restoringRelays.set(relayId, done)
      return yield* restoreRelay(instanceId, relayId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Outer could not take over the network of a place's kept commands.",
            { instanceId, relayId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(undefined)),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (restoringRelays.get(relayId) === done)
              restoringRelays.delete(relayId)
            Deferred.doneUnsafe(
              done,
              Exit.succeed(Exit.isSuccess(exit) ? exit.value : undefined),
            )
          }),
        ),
      )
    })

  const keeper = yield* makeLocalPlaceKeeper({
    database,
    scope,
    startedAt: gatewayStartedAt,
    idle: (instanceId) =>
      Effect.gen(function* () {
        const pending = endsWhenFree.get(instanceId)
        if (pending !== undefined) {
          endsWhenFree.delete(instanceId)
          yield* Effect.forkIn(endInstance(instanceId, pending), scope)
          return
        }
        const entry = adopted.get(instanceId)
        if (entry !== undefined)
          adopted.set(instanceId, {
            ...entry,
            since: yield* Clock.currentTimeMillis,
          })
      }),
  })

  const admit = (resume: JoinResume) =>
    Effect.gen(function* () {
      const quitReason = yield* Ref.get(quitting)
      if (quitReason !== null) {
        yield* Effect.forkIn(
          endLateLaunch(resume.instanceId, quitReason),
          scope,
        )
        return {
          kind: "refused" as const,
          reason: `Outer is quitting (${quitReason}), so this place ends its work and exits.`,
        }
      }
      const record = yield* placeInstanceById(database, resume.instanceId)
      if (
        record === undefined ||
        record.credentialHash !== sha256(resume.credential)
      )
        return {
          kind: "refused" as const,
          reason:
            "This Gateway does not know that place, so it ends its work and exits.",
        }
      if (record.state === "gone")
        return {
          kind: "refused" as const,
          reason: `Outer ended this place${record.goneReason === null ? "" : `: ${record.goneReason}`}.`,
        }
      const fence = decodeFence(record.fenceJson)
      if (resume.fence !== null && resume.fence.leaseId !== fence.leaseId)
        return {
          kind: "refused" as const,
          reason: "The place holds a fence this Gateway did not give it.",
        }
      if (
        resume.fence !== null &&
        resume.fence.epoch > Math.max(epoch, fence.epoch)
      )
        return {
          kind: "refused" as const,
          reason: `The place took fence epoch ${String(resume.fence.epoch)} from a later Outer than this one, at epoch ${String(epoch)}.`,
        }
      sealKeys.set(resume.instanceId, placeRelaySealKey(resume.credential))
      return {
        kind: "admitted" as const,
        record,
        placeFence: resume.fence,
        relays: resume.capabilities?.includes(RELAY_CAPABILITY) === true,
        handover:
          Option.isSome(handover) &&
          resume.capabilities?.includes(RELAY_HANDOVER_CAPABILITY) === true,
        refillsItself:
          resume.capabilities?.includes(SPARES_REFILL_CAPABILITY) === true,
      }
    })

  const quitRefusal = (reason: string) =>
    placeError({
      code: "shutdown",
      message: `Outer is quitting (${reason}), so it starts no new place on this computer.`,
    })

  const refuseWhenQuitting = (instanceKey: string | null) =>
    Effect.gen(function* () {
      const reason = yield* Ref.get(quitting)
      if (reason !== null) {
        yield* Effect.logInfo(
          "Outer is quitting, so it refused to start a new place on this computer.",
          { instanceKey, reason },
        )
        yield* quitRefusal(reason)
      }
    })

  const endLateLaunch = (instanceId: string, reason: string) =>
    Effect.gen(function* () {
      yield* Effect.logInfo(
        "A place's exec server started or came back after Outer began to quit, so Outer ends it.",
        { instanceId, reason },
      )
      yield* endInstance(instanceId, reason)
      const record = yield* placeInstanceById(database, instanceId).pipe(
        Effect.orElseSucceed(() => undefined),
      )
      if (record === undefined || record.processId === null) return
      const tree = yield* treeOf(record)
      yield* endByProcess(record)
      yield* endTree(tree, instanceId)
      yield* releaseProcessTreeAtExit(record.processId)
    })

  const recordMinted = (input: {
    readonly folder: string
    readonly executablePath: string
    readonly instanceKey: string | null
  }) =>
    Effect.gen(function* () {
      const instanceId = `${INSTANCE_ID_PREFIX}${yield* randomText(INSTANCE_ID_RANDOM_BYTES)}`
      const credential = yield* randomText(32)
      const now = yield* Clock.currentTimeMillis
      const fence: PlaceFence = {
        leaseId: `local:${instanceId}`,
        epoch,
        tokenHash: `sha256:${sha256(yield* randomText(32))}`,
      }
      minted.add(instanceId)
      arrivalOf(instanceId)
      sealKeys.set(instanceId, placeRelaySealKey(credential))
      yield* insertPlaceInstance(database, {
        instanceId,
        credentialHash: sha256(credential),
        fenceJson: JSON.stringify(fence),
        folder: input.folder,
        executablePath: input.executablePath,
        instanceKey: input.instanceKey,
        processId: null,
        birthIdentity: null,
        state: "starting",
        madeAtMillis: now,
        seenAtMillis: now,
        goneAtMillis: null,
        goneReason: null,
      })
      return { instanceId, credential }
    }).pipe(
      Effect.mapError((cause) =>
        placeError({
          code: "transport_failed",
          message: "Outer could not record a new place in its store.",
          cause,
        }),
      ),
    )

  const untilQuit = Deferred.await(quitStarted).pipe(
    Effect.flatMap((reason) => quitRefusal(reason)),
  )

  const fenced = (record: PlaceInstanceRecord) =>
    Effect.gen(function* () {
      const fence = decodeFence(record.fenceJson)
      if (fence.epoch >= epoch) return { record, fence }
      const rotated: PlaceFence = {
        leaseId: fence.leaseId,
        epoch,
        tokenHash: `sha256:${sha256(yield* randomText(32))}`,
      }
      const fenceJson = JSON.stringify(rotated)
      yield* setPlaceInstanceFence(database, record.instanceId, fenceJson)
      return { record: { ...record, fenceJson }, fence: rotated }
    })

  const establish = (
    socket: Net.Socket,
    admitted: {
      readonly record: PlaceInstanceRecord
      readonly placeFence: { readonly epoch: number } | null
      readonly relays: boolean
      readonly handover: boolean
      readonly refillsItself: boolean
    },
    rest: Uint8Array,
  ) =>
    Effect.gen(function* () {
      const { record, fence } = yield* fenced(admitted.record)
      const instanceId = record.instanceId
      generation += 1
      const previous = links.get(instanceId)
      if (previous !== undefined) {
        yield* previous.link.replace
        yield* releaseRelaysOf(instanceId)
      }
      const link = yield* makePlaceLink({
        instanceId,
        generation,
        control: socket,
        spares: LOCAL_PLACE_SPARES,
        leftover: rest,
        refillsItself: admitted.refillsItself,
      })
      quietSince.delete(instanceId)
      links.set(instanceId, {
        link,
        credentialHash: record.credentialHash,
        relays: admitted.relays,
        handover: admitted.handover,
      })
      socket.resume()
      socket.write(
        encodeJoinFrame({
          kind: "welcome",
          instanceId,
          placeId: "",
          name: "",
          credential: undefined,
          spares: LOCAL_PLACE_SPARES,
          epoch,
          ...(admitted.refillsItself ? { refill: "place" as const } : {}),
        }),
      )
      if (admitted.placeFence === null || admitted.placeFence.epoch < epoch) {
        const installed = yield* Effect.exit(
          installPlaceFence({
            link,
            fence,
            name: "This computer's place",
          }),
        )
        if (Exit.isFailure(installed)) {
          yield* Effect.logWarning(
            "A local place's exec server could not be fenced, so Outer closes its connection and the place connects again.",
            { instanceId, epoch, cause: Cause.pretty(installed.cause) },
          )
          links.delete(instanceId)
          yield* link.replace
          return Option.none<PlaceLink>()
        }
      }
      yield* setPlaceInstanceState(database, {
        instanceId,
        state: "running",
        atMillis: yield* Clock.currentTimeMillis,
      })
      if (!minted.has(instanceId) && !claimed.has(instanceId)) {
        const current = yield* placeInstanceById(database, instanceId)
        if (current !== undefined)
          adopted.set(instanceId, {
            instance: instanceOf(current),
            since: yield* Clock.currentTimeMillis,
          })
        yield* Effect.logInfo(
          "A local place's exec server came back after a Gateway restart with its work still running; Outer keeps it for the place instance of its key.",
          { instanceId, instanceKey: current?.instanceKey ?? null, epoch },
        )
        if (current !== undefined) {
          const returned = instanceOf(current)
          const restoring = Deferred.makeUnsafe<void>()
          execLaunchesRestoring.set(instanceId, restoring)
          yield* Effect.forkIn(
            keeper.takeOver(returned).pipe(
              Effect.andThen(restoreExecLaunchesOf(returned)),
              Effect.ensuring(
                Effect.sync(() => {
                  Deferred.doneUnsafe(restoring, Exit.void)
                  if (execLaunchesRestoring.get(instanceId) === restoring)
                    execLaunchesRestoring.delete(instanceId)
                }),
              ),
            ),
            scope,
          )
        }
        yield* Effect.forkIn(
          restoreRelaysOf(instanceId).pipe(
            Effect.andThen(handOverAll(instanceId)),
          ),
          scope,
        )
      } else if (Deferred.isDoneUnsafe(arrivalOf(instanceId))) {
        const current = yield* placeInstanceById(database, instanceId)
        if (current !== undefined)
          yield* Effect.forkIn(keeper.reconnected(instanceOf(current)), scope)
        yield* Effect.forkIn(handOverAll(instanceId), scope)
      }
      Deferred.doneUnsafe(arrivalOf(instanceId), Exit.void)
      noteReturned(instanceId)
      return Option.some(link)
    })

  const linkEnded = (instanceId: string, link: PlaceLink) =>
    Effect.gen(function* () {
      const why = yield* Deferred.await(link.ended)
      yield* admissionOf(instanceId).withPermits(1)(
        Effect.gen(function* () {
          if (links.get(instanceId)?.link !== link) return
          quietSince.set(instanceId, Date.now() - link.quietForMs())
          links.delete(instanceId)
          arrivals.delete(instanceId)
          adopted.delete(instanceId)
          yield* releaseRelaysOf(instanceId)
          yield* endRestoredExecLaunchesOf(instanceId)
          if (why.kind === "replaced" || why.kind === "released") return
          if (why.kind === "left") {
            const record = yield* placeInstanceById(database, instanceId)
            if (privateJob(record?.instanceKey)) {
              yield* Effect.forkIn(
                endInstance(instanceId, "its private job server stopped"),
                scope,
              )
              return
            }
            yield* setPlaceInstanceState(database, {
              instanceId,
              state: "gone",
              atMillis: yield* Clock.currentTimeMillis,
              goneReason: `its exec server stopped: ${why.reason}`,
            })
            return
          }
          yield* setPlaceInstanceState(database, {
            instanceId,
            state: "away",
            atMillis: yield* Clock.currentTimeMillis,
          })
        }),
      )
    })

  const serveControl = (
    socket: Net.Socket,
    resume: JoinResume,
    rest: Uint8Array,
  ) =>
    Effect.gen(function* () {
      const admission = yield* admit(resume)
      if (admission.kind === "refused") {
        yield* Effect.logInfo(
          "A place of this computer came back and was refused, so it ends its work and exits.",
          { instanceId: resume.instanceId, reason: admission.reason },
        )
        yield* refuseConnection(socket, admission.reason)
        return
      }
      const established = yield* admissionOf(resume.instanceId).withPermits(1)(
        Effect.suspend(() =>
          socket.destroyed
            ? Effect.succeed(Option.none<PlaceLink>())
            : establish(socket, admission, rest),
        ),
      )
      if (Option.isSome(established))
        yield* linkEnded(resume.instanceId, established.value)
    })

  const serveStream = (
    socket: Net.Socket,
    stream: JoinStream,
    rest: Uint8Array,
  ) =>
    Effect.sync(() => {
      const live = links.get(stream.instanceId)
      if (
        live === undefined ||
        live.credentialHash !== sha256(stream.credential)
      ) {
        socket.destroy()
        return
      }
      if (rest.byteLength > 0) socket.unshift(rest)
      if (!live.link.streamArrived(stream.streamId, socket)) socket.destroy()
    })

  const serveRelay = (socket: Net.Socket, relay: JoinRelay, rest: Uint8Array) =>
    Effect.gen(function* () {
      const live = links.get(relay.instanceId)
      if (
        live === undefined ||
        live.credentialHash !== sha256(relay.credential)
      ) {
        socket.destroy()
        return
      }
      const api = relay.relayId.endsWith(RELAY_API_SUFFIX)
      const relayId = api
        ? relay.relayId.slice(0, -RELAY_API_SUFFIX.length)
        : relay.relayId
      const handlers = yield* relayOf(relay.instanceId, relayId)
      if (handlers === undefined || socket.destroyed) {
        socket.destroy()
        return
      }
      if (rest.byteLength > 0) socket.unshift(rest)
      if (api) handlers.api(socket)
      else handlers.egress(socket)
    })

  const onSocket = (
    socket: Net.Socket,
    adopted?: AdoptedVmStream,
    expectedInstance = adopted?.instanceId,
  ) => {
    let control = true
    let openingRead = false
    run(
      Effect.gen(function* () {
        const opened = yield* readPlaceOpening(socket)
        openingRead = true
        const opening = yield* decodeJoinOpening(opened.text).pipe(
          Effect.mapError(() =>
            placeError({
              code: "validation_failed",
              message:
                "The place's opening is not a resume or stream Outer reads.",
            }),
          ),
        )
        if (
          expectedInstance !== undefined &&
          opening.kind !== "hello" &&
          opening.instanceId !== expectedInstance
        )
          yield* placeError({
            code: "validation_failed",
            message:
              "A VM's connection spoke for another place instance than the one its host started it as, so Outer refused it.",
          })
        if (opening.kind === "stream") {
          control = false
          adopted?.served(opening.instanceId)
          yield* serveStream(socket, opening, opened.rest)
        } else if (opening.kind === "relay") {
          control = false
          yield* serveRelay(socket, opening, opened.rest)
        } else if (opening.kind === "hello")
          yield* refuseConnection(
            socket,
            "This socket takes only Outer's own places; a machine joins with a join token at the join port.",
          )
        else {
          adopted?.served(opening.instanceId)
          yield* serveControl(socket, opening, opened.rest)
        }
      }).pipe(
        Effect.catchCause((cause) =>
          (adopted !== undefined && !openingRead
            ? Effect.sync(() => adopted.lost())
            : control
              ? Effect.logWarning(
                  "A local place could not be taken now; Outer closes its connection and the place connects again.",
                  { cause: Cause.pretty(cause) },
                )
              : Effect.void
          ).pipe(Effect.andThen(Effect.sync(() => socket.destroy()))),
        ),
        Effect.forkIn(scope),
      ),
    )
  }

  const listen = Effect.callback<Net.Server, PlaceError>((resume) => {
    const server = Net.createServer(onSocket)
    server.once("error", (cause) =>
      resume(
        Effect.fail(
          placeError({
            code: "profile_unavailable",
            message: `Outer could not listen for this computer's places at ${socketPath}: ${cause.message}`,
            cause,
          }),
        ),
      ),
    )
    server.listen(socketPath, () => resume(Effect.succeed(server)))
  })

  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    for (const record of yield* livePlaceInstances(database)) {
      if (unconfirmed.has(record.instanceId)) {
        if (!ending.has(record.instanceId))
          yield* Effect.forkIn(
            endInstance(record.instanceId, "its private job ended"),
            scope,
          )
        continue
      }
      if (links.has(record.instanceId) && !ending.has(record.instanceId)) {
        yield* keeper.expireServers(
          instanceOf(record),
          now,
          Duration.toMillis(ADOPTED_IDLE),
        )
        yield* endLapsedLaunchesOf(record)
      }
      if (links.has(record.instanceId) || ending.has(record.instanceId))
        continue
      if (
        record.state !== "starting" &&
        record.processId !== null &&
        !(yield* alive(record))
      )
        yield* Effect.forkIn(
          endInstance(record.instanceId, "its exec server ended"),
          scope,
        )
      else if (now - record.seenAtMillis > Duration.toMillis(RECONNECT_WINDOW))
        yield* Effect.forkIn(
          endInstance(
            record.instanceId,
            `its exec server did not come back within ${Duration.format(RECONNECT_WINDOW)}`,
          ),
          scope,
        )
    }
    for (const [instanceId, entry] of adopted)
      if (
        !keeper.keeping(instanceId) &&
        now - entry.since > Duration.toMillis(ADOPTED_IDLE)
      ) {
        adopted.delete(instanceId)
        yield* Effect.forkIn(
          endInstance(
            instanceId,
            `no place needed it within ${Duration.format(ADOPTED_IDLE)} of the restart`,
          ),
          scope,
        )
      }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("This computer's places could not be swept.", {
        cause: Cause.pretty(cause),
      }),
    ),
  )

  const listenThrough = (
    live: Live,
    instanceId: string,
    relay: {
      readonly relayId: string
      readonly port: number
      readonly socketPath: string | null
    },
  ) =>
    Effect.gen(function* () {
      yield* insertPlaceRelay(database, {
        relayId: relay.relayId,
        instanceId,
        port: relay.port,
        socketPath: relay.socketPath,
        madeAtMillis: yield* Clock.currentTimeMillis,
      }).pipe(
        Effect.mapError((cause) =>
          placeError({
            code: "transport_failed",
            message: "Outer could not record where a place listens.",
            cause,
          }),
        ),
      )
      const retired = yield* unusedPlaceRelays(
        database,
        instanceId,
        gatewayStartedAt,
      ).pipe(
        Effect.map((records) =>
          records.filter(
            ({ relayId }) =>
              relayId !== relay.relayId &&
              !relayUnits.has(relayId) &&
              !restoringRelays.has(relayId),
          ),
        ),
        Effect.mapError((cause) =>
          placeError({
            code: "transport_failed",
            message:
              "Outer could not check which listeners this place still needs.",
            cause,
          }),
        ),
      )
      for (const old of retired) {
        yield* live.link.relayClose(old.relayId)
        if (old.socketPath !== null)
          yield* live.link.relayClose(`${old.relayId}${RELAY_API_SUFFIX}`)
      }
      yield* live.link.relayListen({
        relayId: relay.relayId,
        network: "tcp",
        address: String(relay.port),
      })
      if (retired.length > 0)
        yield* forgetUnusedPlaceRelays(
          database,
          instanceId,
          gatewayStartedAt,
          retired.map(({ relayId }) => relayId),
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "Outer could not forget retired place listeners.",
              {
                instanceId,
                cause,
              },
            ),
          ),
        )
      if (relay.socketPath !== null)
        yield* live.link
          .relayListen({
            relayId: `${relay.relayId}${RELAY_API_SUFFIX}`,
            network: "unix",
            address: relay.socketPath,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logInfo(
                "A place could not listen for its commands' Outer client on a socket; the client reaches Outer through the place's proxy instead.",
                { instanceId, socketPath: relay.socketPath, cause },
              ),
            ),
          )
      relayInstances.set(relay.relayId, instanceId)
      const unit = relayUnits.get(relay.relayId)
      if (unit !== undefined)
        relayUnits.set(relay.relayId, {
          ...unit,
          apiSocket: relay.socketPath !== null,
        })
    })

  const hubTakeAdopted = (instanceKey: string) =>
    Effect.gen(function* () {
      yield* Deferred.await(returned)
      if ((yield* Ref.get(quitting)) !== null)
        return Option.none<LocalPlaceInstance>()
      for (const [instanceId, entry] of adopted) {
        if (entry.instance.instanceKey !== instanceKey) continue
        adopted.delete(instanceId)
        if (!links.has(instanceId)) continue
        claimed.add(instanceId)
        yield* Effect.logInfo(
          "A place instance took the exec server its key held before the Gateway restarted, with the work it carried.",
          {
            instanceId,
            instanceKey,
            executablePath: entry.instance.executablePath,
          },
        )
        return Option.some(entry.instance)
      }
      return Option.none<LocalPlaceInstance>()
    })
  const serveRelayOf = (instanceId: string, jobSocket = false) =>
    Effect.gen(function* () {
      vmRelayCount += 1
      const suffix = String(epoch) + "-" + String(vmRelayCount)
      const relaySocketPath = path.join(folder, "r" + suffix)
      const jobSocketPath = jobSocket
        ? path.join(folder, "j" + suffix)
        : undefined
      const relayScope = yield* Scope.fork(scope)
      yield* serveVmRelay({
        socketPath: relaySocketPath,
        openStream: openStreamOf(instanceId),
        quietForMs: Effect.suspend(() => hub.quietForMs(instanceId)),
        run: (effect) => {
          run(effect)
        },
      }).pipe(
        Effect.andThen(
          jobSocketPath
            ? ownSocketAt(jobSocketPath, (socket) =>
                onSocket(socket, undefined, instanceId),
              )
            : Effect.void,
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Scope.provide(relayScope),
        Effect.onError(() => Scope.close(relayScope, Exit.void)),
        Effect.onInterrupt(() => Scope.close(relayScope, Exit.void)),
      )
      const previous = vmRelays.get(instanceId)
      vmRelays.set(instanceId, {
        scope: relayScope,
        socketPath: relaySocketPath,
      })
      if (previous !== undefined) yield* Scope.close(previous.scope, Exit.void)
      return { relaySocketPath, ...(jobSocketPath ? { jobSocketPath } : {}) }
    })
  const hub: LocalPlaceHubApi = {
    socketPath,
    quietForMs: (instanceId) =>
      Effect.sync(() => {
        const live = links.get(instanceId)
        if (live !== undefined) return live.link.quietForMs()
        const since = quietSince.get(instanceId)
        return since === undefined ? 0 : Date.now() - since
      }),
    serveRelays: (input) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          relayUnits.set(input.relayId, {
            handlers: input.handlers,
            apiSocket: false,
          })
        }),
        () =>
          Effect.sync(() => {
            relayUnits.delete(input.relayId)
          }),
      ),
    relayListen: (instanceId, relay) =>
      handoverTurnOf(instanceId).withPermits(1)(
        Effect.gen(function* () {
          const live = links.get(instanceId)
          if (live === undefined) yield* notConnected(instanceId)
          else if (live.relays) {
            yield* listenThrough(live, instanceId, relay)
            yield* handOverRelayNow(instanceId, relay.relayId)
          }
        }),
      ),
    keepRelayLaunch: (input) =>
      Effect.gen(function* () {
        const instanceId = relayInstances.get(input.relayId)
        const key =
          instanceId === undefined ? undefined : sealKeys.get(instanceId)
        if (key === undefined) return
        const sealed = yield* sealPlaceRelayLaunch(key, input.secret)
        yield* insertPlaceRelayLaunch(database, {
          launchId: input.launchId,
          relayId: input.relayId,
          taskId: input.taskId,
          sealed,
          restoreJson: input.restore,
          madeAtMillis: yield* Clock.currentTimeMillis,
        }).pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "transport_failed",
              message: "Outer could not record a place's launch.",
              cause,
            }),
          ),
        )
        yield* Effect.addFinalizer(() =>
          unlessStoppingSilently(
            forgetPlaceRelayLaunch(database, input.launchId).pipe(
              Effect.ignore,
            ),
          ),
        )
      }),
    keepExecLaunch: (input) =>
      Effect.gen(function* () {
        const key = sealKeys.get(input.instanceId)
        if (key === undefined) return
        const sealed = yield* sealPlaceRelayLaunch(key, input.secret)
        yield* insertPlaceExecLaunch(database, {
          launchId: input.launchId,
          instanceId: input.instanceId,
          taskId: input.taskId,
          launchKey: input.key,
          sealed,
          restoreJson: input.restore,
          madeAtMillis: yield* Clock.currentTimeMillis,
        }).pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "transport_failed",
              message: "Outer could not record a VM's launch.",
              cause,
            }),
          ),
        )
        yield* Effect.addFinalizer(() =>
          unlessStoppingSilently(
            forgetPlaceExecLaunch(database, input.launchId).pipe(Effect.ignore),
          ),
        )
      }),
    takeExecLaunch: (input) =>
      endRestoredExecLaunches(
        (restored) => restored.slot === execLaunchSlot(input),
      ).pipe(
        Effect.map((taken) => {
          for (const launch of taken) {
            restoredExecPorts.delete(launch.launchId)
            takenExecLaunches.set(launch.launchId, input.instanceId)
          }
          return Option.fromUndefinedOr(taken.at(-1))
        }),
      ),
    restoreExecLaunchesWith: (restorer) =>
      Effect.sync(() => {
        Deferred.doneUnsafe(execLaunchRestorer, Exit.succeed(restorer))
      }),
    execEgressPortsOf: (instanceId) =>
      Effect.gen(function* () {
        const restored = yield* Deferred.await(arrivalOf(instanceId)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const restoring = execLaunchesRestoring.get(instanceId)
              return restoring === undefined
                ? Effect.void
                : Deferred.await(restoring)
            }),
          ),
          Effect.timeoutOption(EXEC_LAUNCH_RESTORE_WAIT),
        )
        if (Option.isNone(restored))
          yield* Effect.logInfo(
            "A VM's exec server had not come back with its kept commands taken over in time, so a new session picks its egress port from the ports taken over so far.",
            { instanceId },
          )
        return execEgressPortsHeld(instanceId)
      }),
    restoreRelaysWith: (restorer) =>
      Effect.sync(() => {
        Deferred.doneUnsafe(relayRestorer, Exit.succeed(restorer))
      }),
    mint: (input) =>
      Effect.gen(function* () {
        yield* refuseWhenQuitting(input.instanceKey)
        const recorded = yield* recordMinted(input)
        const reason = yield* Ref.get(quitting)
        if (reason === null) return recorded
        yield* endLateLaunch(recorded.instanceId, reason)
        return yield* quitRefusal(reason)
      }),
    launched: (input) =>
      Effect.gen(function* () {
        yield* setPlaceInstanceProcess(database, input).pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "transport_failed",
              message: "Outer could not record a new place's exec server.",
              cause,
            }),
          ),
        )
        const reason = yield* Ref.get(quitting)
        if (reason !== null) {
          yield* endLateLaunch(input.instanceId, reason)
          yield* quitRefusal(reason)
        }
      }),
    connected: (instanceId) =>
      Effect.gen(function* () {
        const arrival = arrivals.get(instanceId)
        if (arrival === undefined)
          return yield* placeError({
            code: "transport_failed",
            message: "Outer does not know this place's exec server.",
          })
        yield* Deferred.await(arrival).pipe(
          Effect.raceFirst(untilQuit),
          Effect.timeoutOrElse({
            duration: CONNECT_WAIT,
            orElse: () =>
              Effect.fail(
                notReached(
                  `The place's exec server did not connect to Outer within ${Duration.format(CONNECT_WAIT)}.`,
                ),
              ),
          }),
        )
        const record = yield* placeInstanceById(database, instanceId).pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "transport_failed",
              message: "Outer could not read a place from its store.",
              cause,
            }),
          ),
        )
        if (record === undefined || !links.has(instanceId))
          return yield* Effect.fail(
            notReached("The place's exec server left as it connected."),
          )
        claimed.add(instanceId)
        return instanceOf(record)
      }),
    dialIn: (input) =>
      Effect.gen(function* () {
        if (Option.isNone(vmDialIn))
          return yield* placeError({
            code: "profile_unavailable",
            message:
              "Outer cannot take this computer's VMs' connections, so a VM cannot reach it.",
          })
        yield* refuseWhenQuitting(input.instanceKey)
        if (
          privateJob(input.instanceKey) &&
          [...unconfirmed.values()].includes(input.owner)
        )
          return yield* placeError({
            code: "resource_exhausted",
            message: "A previous private job's Place has not yet stopped.",
          })
        const instanceFolder = yield* fs
          .makeTempDirectory({ prefix: "vm-" })
          .pipe(
            Effect.mapError((cause) =>
              placeError({
                code: "transport_failed",
                message: "Outer could not make a folder for a VM's place.",
                cause,
              }),
            ),
          )
        const minted = yield* hub.mint({
          folder: instanceFolder,
          executablePath: input.owner,
          instanceKey: input.instanceKey,
        })
        const relay = yield* serveRelayOf(
          minted.instanceId,
          input.jobSocket && privateJob(input.instanceKey),
        )
        return {
          ...minted,
          handoverSocketPath: vmDialIn.value.handoverSocketPath,
          notifySocketPath: vmDialIn.value.notifySocketPath,
          ...relay,
        }
      }),
    retireJob: (reservationId) =>
      Effect.gen(function* () {
        if (!privateJob(reservationId)) return false
        const live = livePlaceInstances(database, reservationId)
        const records = yield* live
        for (const record of records)
          yield* endInstance(record.instanceId, "its private job ended")
        return records.length === 0 || (yield* live).length === 0
      }).pipe(Effect.orElseSucceed(() => false)),
    ownsJobRelay: ({ instanceId, reservationId, providerId, socketPath }) =>
      Effect.gen(function* () {
        const record = yield* placeInstanceById(database, instanceId)
        return (
          privateJob(reservationId) &&
          record?.instanceKey === reservationId &&
          record.executablePath === providerId &&
          record.state !== "gone" &&
          (record.processId === null || (yield* alive(record))) &&
          links.has(instanceId) &&
          vmRelays.get(instanceId)?.socketPath === socketPath
        )
      }).pipe(Effect.orElseSucceed(() => false)),
    resumeDialIn: (instanceKey) =>
      Effect.gen(function* () {
        const taken = yield* hubTakeAdopted(instanceKey)
        if (Option.isNone(taken)) return null
        const record = yield* placeInstanceById(
          database,
          taken.value.instanceId,
        ).pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "transport_failed",
              message: "Outer could not read a VM's place from its store.",
              cause,
            }),
          ),
        )
        if (record === undefined) return null
        const { relaySocketPath } = yield* serveRelayOf(taken.value.instanceId)
        return {
          instanceId: taken.value.instanceId,
          relaySocketPath,
          fence: decodeFence(record.fenceJson),
        }
      }),
    dialInConnected: (instanceId, within = VM_CONNECT_WAIT) =>
      Effect.gen(function* () {
        const arrival = arrivals.get(instanceId)
        if (arrival === undefined)
          return yield* placeError({
            code: "transport_failed",
            message: "Outer does not know this VM's exec server.",
          })
        const waitedFrom = yield* Clock.currentTimeMillis
        yield* Deferred.await(arrival).pipe(
          Effect.raceFirst(untilQuit),
          Effect.timeoutOrElse({
            duration: within,
            orElse: () =>
              Effect.logWarning(
                "A VM started, but its exec server never connected to Outer in the time its place gives it, so the call that needed it fails.",
                {
                  instanceId,
                  waitedMs: Duration.toMillis(within),
                },
              ).pipe(
                Effect.andThen(
                  Effect.fail(
                    placeError({
                      code: "launch_failed",
                      message: `The VM started, but its exec server never connected to Outer within ${String(Duration.toSeconds(within))} seconds.`,
                      retryable: false,
                    }),
                  ),
                ),
              ),
          }),
        )
        const waitedMs = (yield* Clock.currentTimeMillis) - waitedFrom
        if (waitedMs > Duration.toMillis(within) / 2)
          yield* Effect.logInfo(
            "A VM's exec server connected to Outer late in the time its place gives it.",
            { instanceId, waitedMs, withinMs: Duration.toMillis(within) },
          )
        const record = yield* placeInstanceById(database, instanceId).pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "transport_failed",
              message: "Outer could not read a VM's place from its store.",
              cause,
            }),
          ),
        )
        if (record === undefined || !links.has(instanceId))
          return yield* Effect.fail(
            notReached("The VM's exec server left as it connected."),
          )
        claimed.add(instanceId)
        return decodeFence(record.fenceJson)
      }),
    rotateDialIn: (instanceId) =>
      Effect.gen(function* () {
        const unread = (cause: unknown) =>
          placeError({
            code: "transport_failed",
            message: "Outer could not keep a VM's new fence in its store.",
            cause,
          })
        const record = yield* placeInstanceById(database, instanceId).pipe(
          Effect.mapError(unread),
        )
        if (record === undefined || !links.has(instanceId))
          return yield* Effect.fail(
            notReached("The VM's exec server is not connected to Outer."),
          )
        const rotated: PlaceFence = {
          leaseId: decodeFence(record.fenceJson).leaseId,
          epoch: yield* nextPlaceSessionEpoch(
            database,
            PLACE_SESSION_SCOPE,
          ).pipe(Effect.mapError(unread)),
          tokenHash: `sha256:${sha256(yield* randomText(32))}`,
        }
        yield* setPlaceInstanceFence(
          database,
          instanceId,
          JSON.stringify(rotated),
        ).pipe(Effect.mapError(unread))
        return rotated
      }),
    takeAdopted: (instanceKey) => hubTakeAdopted(instanceKey),
    takeKeptServer: (input) => keeper.takeServer(input.instanceId, input.key),
    end: (instanceId, reason) =>
      Effect.gen(function* () {
        if ((yield* gatewayIsStopping) && (yield* Ref.get(quitting)) === null) {
          const live = links.get(instanceId)
          const instance = yield* placeInstanceById(database, instanceId).pipe(
            Effect.orElseSucceed(() => undefined),
          )
          if (privateJob(instance?.instanceKey)) {
            yield* endInstance(instanceId, reason)
            return
          }
          if (live !== undefined) yield* live.link.replace
          return
        }
        if (keeper.keeping(instanceId)) {
          endsWhenFree.set(instanceId, reason)
          yield* Effect.logInfo(
            "A place instance ended while Outer still keeps commands of it that ran through a Gateway restart; its exec server ends once they do.",
            { instanceId, reason },
          )
          return
        }
        yield* endInstance(instanceId, reason)
      }),
    recordProcess: (record) =>
      Effect.gen(function* () {
        yield* insertPlaceProcess(database, {
          instanceId: record.instanceId,
          processRef: record.processRef,
          role: record.role,
          withinRef: record.withinRef,
          taskId: record.owner?.taskId ?? null,
          attemptId: record.owner?.attemptId ?? null,
          toolCallId: record.owner?.toolCallId ?? null,
          placeId: record.owner?.placeId ?? null,
          command: record.owner?.command ?? null,
          serverKey: record.serverKey ?? null,
          startedAtMillis: yield* Clock.currentTimeMillis,
          state: "running",
          exitJson: null,
          endedReason: null,
          delivery: null,
        })
      }).pipe(
        Effect.mapError((cause) =>
          placeError({
            code: "transport_failed",
            message: "Outer could not record a place's process in its store.",
            cause,
          }),
        ),
      ),
    reownProcess: (input) =>
      reownPlaceProcess(database, input).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Outer could not record that a place's process moved to another Task.",
            {
              instanceId: input.instanceId,
              processRef: input.processRef,
              cause: Cause.pretty(cause),
            },
          ),
        ),
      ),
    processSettled: (settled) =>
      settlePlaceProcess(database, {
        instanceId: settled.instanceId,
        processRef: settled.processRef,
        state: settled.state,
        exitJson:
          settled.exit === undefined ? null : JSON.stringify(settled.exit),
        endedReason: settled.reason ?? null,
      }).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Outer could not record that a place's process ended.",
            {
              instanceId: settled.instanceId,
              processRef: settled.processRef,
              cause: Cause.pretty(cause),
            },
          ),
        ),
      ),
    outputSpool: (input) =>
      openPlaceSpool({
        folder: placeOutputFolder(path, runtimeRoot, input.instanceId),
        processRef: input.processRef,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    owns: (input) =>
      livePlaceInstances(database).pipe(
        Effect.map((records) =>
          records.some(
            (record) =>
              record.processId === input.processId &&
              record.birthIdentity === input.birthIdentity,
          ),
        ),
        Effect.orElseSucceed(() => false),
      ),
  }

  yield* forgetGonePlaceProcesses(database)
  yield* forgetGonePlaceInstances(database)
  yield* forgetOrphanPlaceRelays(database)
  const startedAt = yield* Clock.currentTimeMillis
  for (const record of yield* livePlaceInstances(database)) {
    if (privateJob(record.instanceKey)) {
      yield* endInstance(
        record.instanceId,
        "the worker lost its private job on restart",
      )
      continue
    }
    yield* setPlaceInstanceState(database, {
      instanceId: record.instanceId,
      state: "away",
      atMillis: startedAt,
    })
    if (yield* alive(record)) returning.add(record.instanceId)
  }
  if (returning.size === 0) Deferred.doneUnsafe(returned, Exit.void)
  yield* Effect.sleep(RETURN_WAIT).pipe(
    Effect.andThen(Effect.sync(() => Deferred.doneUnsafe(returned, Exit.void))),
    Effect.forkIn(scope),
  )
  const stale = yield* fs.stat(socketPath).pipe(Effect.option)
  if (Option.isSome(stale) && stale.value.type === "Socket")
    yield* fs.remove(socketPath)
  const server = yield* listen
  yield* fs.chmod(socketPath, 0o600)
  yield* Scope.addFinalizer(
    scope,
    Effect.sync(() => {
      server.close()
      for (const live of links.values())
        Deferred.doneUnsafe(live.link.ended, Exit.succeed({ kind: "replaced" }))
    }),
  )
  yield* Ref.set(yield* GatewayPlacesFolders, [folder])
  yield* sweep.pipe(
    Effect.repeat(Schedule.spaced(SWEEP_EVERY)),
    Effect.forkIn(scope),
  )
  yield* Effect.logInfo("Outer listens for this computer's places.", {
    socket: socketPath,
    epoch,
  })
  yield* Deferred.succeed(yield* LocalPlaceHub, hub)
  yield* Deferred.succeed(yield* LocalPlacesQuit, {
    quit: (reason: string) =>
      Effect.gen(function* () {
        yield* Ref.set(quitting, reason)
        Deferred.doneUnsafe(quitStarted, Exit.succeed(reason))
        const records = yield* livePlaceInstances(database).pipe(
          Effect.orElseSucceed(() => []),
        )
        yield* Effect.forEach(
          records,
          (record) => endInstance(record.instanceId, reason),
          { concurrency: "unbounded", discard: true },
        )
      }),
  })
})
