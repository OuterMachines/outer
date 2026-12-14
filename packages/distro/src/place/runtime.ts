import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { OfferedPlace } from "@outer/gate/contracts/space-places"
import type {
  McpServerNetwork,
  TaskPlaceSessionAttachment,
  TaskPlaceSessionOpen,
} from "#outer/place/session-attach"
import type {
  AttemptRuntimePackBinding,
  AttemptRuntimePackBindingError,
} from "#outer/task/invocation/runtime/runtime-pack-binding"
import type { ModelEndpointListener } from "@outer/invocation-runtime/host/model-transport-endpoint"
import {
  makePlaceCapacity,
  makePlaceLifecycle,
  type PlaceBeingPrepared,
  type PlaceCapacityCharge,
  type PlaceCapacityPriority,
  type PlacePoolPreparationInput,
  type PlacePreparationInput,
  type PlaceProfile,
  type PlaceResource,
  type PlaceError,
  type PlaceHostPrepared,
} from "@outer/services/place"
import type { HostProcessPlacePayload } from "@outer/services/host-process"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import type { ExecutorWorker, ExecutorWorkerLoss } from "#outer/place/worker"
import type { SharedCellEgressListener } from "#outer/egress/cell-egress-broker"
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  PubSub,
  Queue,
  Scope,
  Semaphore,
  Stream,
} from "effect"

export type PreparedTaskExecution = {
  readonly physical: Omit<PlaceResource, "request">
  readonly launchPayload: HostProcessPlacePayload
  readonly worker: ExecutorWorker
  readonly slot?: PlacePoolPreparationInput
  readonly commandPath?: string
}

export type SharedInstanceEndpoints = {
  readonly modelEndpoint: ModelEndpointListener | null
  readonly egress: SharedCellEgressListener | null
  readonly relayId: string | null
  readonly hostPorts: ReadonlyArray<number>
  readonly free: Set<number>
  readonly bindServers: (network: McpServerNetwork) => Effect.Effect<void>
}

export type PlaceInstance = PreparedTaskExecution & {
  readonly slot: PlacePoolPreparationInput
  readonly endpoints?: SharedInstanceEndpoints
  readonly native?: PlaceHostPrepared
  readonly execEgressHeld?: Set<number>
  readonly egress?: SharedCellEgressListener
}

const SUPERSEDED_INSTANCE_RETENTION = Duration.minutes(2)
const SPARE_ROOM_LOOKED_AT_WITHOUT_HOST = Duration.seconds(15)

type InstanceGeneration = {
  readonly lineage: string
  readonly generation: string
  readonly taskId: string
  readonly followedRules?: string
  readonly profile?: string
  readonly packs?: { readonly processor: string; readonly digest: string }
  readonly standIn?: true
}

type TaskGeneration = {
  readonly generation: string
  readonly followedRules: string | undefined
  readonly profile: string | undefined
  readonly packs: InstanceGeneration["packs"]
  readonly standIn: boolean
}

type InstanceEntry = {
  readonly key: string
  readonly generation: InstanceGeneration | undefined
  readonly scope: Scope.Closeable
  readonly ready: Deferred.Deferred<PlaceInstance, Error>
  readonly stopped: Deferred.Deferred<void>
  holders: number
  idle:
    | {
        readonly lease: Scope.Closeable
        readonly expiry: Fiber.Fiber<void>
      }
    | undefined
  closed: boolean
  retired: boolean
  cutShort: boolean
  readonly spaceId: string | undefined
  readonly plugins: Set<string>
  readonly endedPlugins: Set<string>
}

export type TaskPlaceSpareTeacher = {
  readonly sessionId: string
  readonly digest: string
  readonly holds: "one" | "many" | undefined
} & SpareTeach

export type SpareTeach = {
  readonly by: "work" | "warm"
  readonly attempts: number
  readonly foldersOfItsOwn: boolean
}

export type PreparedTaskPlace = {
  readonly binding: TaskPlaceBinding
  readonly spaceId: string
  readonly selection: PlacePreparationInput
  readonly defaultPlace: {
    readonly name: string
    readonly computer: string | null
    readonly declaration: OfferedPlace | null
  } | null
  readonly processorPluginId: string | null
  readonly apiContextPath: string
  readonly identity: string
  readonly workspace: {
    readonly primaryDir: string
    readonly processorDir: string
    readonly extraDir: string
  }
  readonly instanceDir: string
  readonly profile: PlaceProfile
  readonly packs: {
    readonly binding: AttemptRuntimePackBinding
    readonly broker: RuntimePackPluginCellBrokerApi
    readonly keep: Effect.Effect<
      void,
      AttemptRuntimePackBindingError,
      Scope.Scope
    >
    readonly share: (
      preparation: PlacePreparationInput,
    ) => Effect.Effect<void, AttemptRuntimePackBindingError, Scope.Scope>
  }
  readonly execution: Effect.Effect<PreparedTaskExecution | null>
  readonly workerLostDuring: (
    attemptId: string,
  ) => Effect.Effect<ExecutorWorkerLoss | null>
  readonly spares?: (opened: TaskPlaceSpareTeacher) => Effect.Effect<void>
  readonly unreachableServices?: Effect.Effect<ReadonlyArray<string>>
  readonly native?: true
  readonly fromSpare: boolean
  readonly openSession: (
    open: TaskPlaceSessionOpen,
  ) => Effect.Effect<TaskPlaceSessionAttachment, PlaceError, Scope.Scope>
  readonly openPlace?: (place: {
    readonly taskId: string
    readonly key: string
    readonly readPaths: ReadonlyArray<string>
    readonly writePaths: ReadonlyArray<string>
    readonly taskFolder?: string
  }) => Effect.Effect<
    {
      readonly execution: PreparedTaskExecution
      readonly environment: Readonly<Record<string, string>>
      readonly egressAuthority: string | undefined
      readonly openEgress: OpenPlaceEgress
      readonly ownShell: boolean
    },
    PlaceError,
    Scope.Scope
  >
  readonly openPlaceEgress?: OpenPlaceEgress
  readonly leaving?: Effect.Effect<void>
}

export type OpenPlaceEgress = (place: {
  readonly taskId: string
  readonly key: string
}) => Effect.Effect<PlaceEgress | undefined, PlaceError, Scope.Scope>

export type PlaceEgress = {
  readonly environment: Readonly<Record<string, string>>
  readonly authority: string
}

type PlaceOwner = Effect.Success<
  ReturnType<typeof makePlaceLifecycle<PreparedTaskPlace>>
>
export type TaskPlaceHandle = Effect.Success<ReturnType<PlaceOwner["ensure"]>>

export type TaskPlaceRecipe = {
  readonly taskId: string
  readonly placeId: string
  readonly identity: string
  readonly keeps?: string | undefined
  readonly retain: boolean
  readonly idleTimeout: Duration.Input
  readonly capacity: {
    readonly host: string
    readonly active?: number | undefined
    readonly charge?: PlaceCapacityCharge
    readonly source?: string
  }
  readonly prepare: Effect.Effect<
    PreparedTaskPlace,
    Error,
    Scope.Scope | PlaceBeingPrepared
  >
}

function makeTaskPlaceRuntime() {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const permit = yield* Semaphore.make(1)
    const placesGone = yield* PubSub.unbounded<string>()
    const roomWanted = yield* Queue.unbounded<void>()
    const hosts = new Map<
      string,
      {
        readonly capacity: Effect.Success<ReturnType<typeof makePlaceCapacity>>
        readonly places: PlaceOwner
      }
    >()
    const tasks = new Map<
      string,
      {
        readonly host: string
        readonly owner: PlaceOwner
        readonly handle: TaskPlaceHandle
        skillsFolder: string | null
      }
    >()
    const commandSessions = new WeakMap<
      PreparedTaskPlace,
      {
        readonly folder: string
        readonly environment: Readonly<Record<string, string>>
      }
    >()
    const recordedPlaces = new WeakMap<PreparedTaskPlace, PreparedTaskPlace>()
    const recordingCommandSession = (place: PreparedTaskPlace) => {
      const known = recordedPlaces.get(place)
      if (known !== undefined) return known
      const recorded: PreparedTaskPlace = {
        ...place,
        openSession: (open) =>
          place.openSession(open).pipe(
            Effect.tap((attachment) =>
              Effect.sync(() =>
                commandSessions.set(recorded, {
                  folder:
                    open.workspace.hostBinding.cwd ??
                    place.workspace.primaryDir,
                  environment: attachment.sessionEnvironment ?? {},
                }),
              ),
            ),
          ),
      }
      recordedPlaces.set(place, recorded)
      return recorded
    }
    const skillFolders = yield* makePermitsInTurn(1)
    const cells = new Map<string, PreparedTaskPlace>()
    const instances = new Map<string, InstanceEntry>()
    const newestGenerations = new Map<string, string>()
    const generationTasks = new Map<string, Map<string, TaskGeneration>>()
    const heldGeneration = (lineage: string, generation: string) =>
      [...(generationTasks.get(lineage)?.values() ?? [])].some(
        (task) => !task.standIn && task.generation === generation,
      )
    const isSuperseded = (entry: InstanceEntry) =>
      entry.generation !== undefined &&
      newestGenerations.get(entry.generation.lineage) !==
        entry.generation.generation &&
      !heldGeneration(entry.generation.lineage, entry.generation.generation)
    const staleBeside = (opened: InstanceGeneration) =>
      [...(generationTasks.get(opened.lineage) ?? [])].flatMap(
        ([taskId, task]) => {
          const sameProcessor =
            task.packs === undefined ||
            opened.packs === undefined ||
            task.packs.processor === opened.packs.processor
          return taskId !== opened.taskId &&
            !task.standIn &&
            task.generation !== opened.generation &&
            sameProcessor &&
            ((task.profile !== undefined &&
              opened.profile !== undefined &&
              task.profile !== opened.profile) ||
              (task.followedRules !== undefined &&
                opened.followedRules !== undefined &&
                task.followedRules !== opened.followedRules) ||
              (task.packs !== undefined &&
                opened.packs !== undefined &&
                task.packs.digest !== opened.packs.digest))
            ? [taskId]
            : []
        },
      )
    const pluginHolds = new Map<
      string,
      { readonly pluginId: string; readonly reclaim: Effect.Effect<void> }
    >()
    const instancePermit = yield* Semaphore.make(1)
    const hostFor = (capacity: TaskPlaceRecipe["capacity"]) =>
      Effect.gen(function* () {
        let host = hosts.get(capacity.host)
        if (host === undefined) {
          host = yield* Effect.gen(function* () {
            const owned = yield* makePlaceCapacity({
              roomWanted: Queue.offer(roomWanted, undefined).pipe(
                Effect.asVoid,
              ),
            })
            const places = yield* makePlaceLifecycle<PreparedTaskPlace>({
              capacity: owned,
              idleTimeout: "30 minutes",
            })
            return { capacity: owned, places }
          }).pipe(Scope.provide(scope))
          hosts.set(capacity.host, host)
        }
        if (capacity.source !== undefined)
          yield* host.capacity.setKindLimit(capacity.source, {
            places: capacity.active,
          })
        return host
      })
    const ensure = (recipe: TaskPlaceRecipe, priority: PlaceCapacityPriority) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const previous = tasks.get(recipe.taskId)
          if (
            previous !== undefined &&
            previous.host !== recipe.capacity.host
          ) {
            const state = yield* previous.handle.state
            if (
              state === "active" ||
              state === "attaching" ||
              state === "detaching"
            )
              return yield* Effect.fail(
                new Error(
                  "An attached Task cannot move to another place host.",
                ),
              )
            yield* previous.handle.close
          }
          const host = yield* hostFor(recipe.capacity)
          const handle = yield* host.places.ensure({
            selection: {
              taskId: recipe.taskId,
              placeId: recipe.placeId,
              identity: recipe.identity,
              source: recipe.capacity.source,
              charge: recipe.capacity.charge,
            },
            priority,
            keeps: recipe.keeps,
            retain: recipe.retain,
            idleTimeout: recipe.idleTimeout,
            prepare: recipe.prepare,
          })
          const owned = {
            host: recipe.capacity.host,
            owner: host.places,
            handle,
            skillsFolder: tasks.get(recipe.taskId)?.skillsFolder ?? null,
          }
          tasks.set(recipe.taskId, owned)
          yield* handle.closed.pipe(
            Effect.catchCause(() => Effect.void),
            Effect.ensuring(
              Effect.suspend(() => {
                if (tasks.get(recipe.taskId) !== owned) return Effect.void
                tasks.delete(recipe.taskId)
                return forgetTaskGenerations(recipe.taskId).pipe(
                  Effect.andThen(PubSub.publish(placesGone, recipe.taskId)),
                )
              }),
            ),
            Effect.forkIn(scope),
          )
          return handle
        }),
      )
    const prepare = (
      recipe: TaskPlaceRecipe,
      priority: PlaceCapacityPriority,
    ) =>
      ensure(
        {
          ...recipe,
          prepare: recipe.prepare.pipe(
            Effect.tap((place) =>
              Effect.acquireRelease(
                Effect.sync(() => cells.set(place.binding.placeId, place)),
                () =>
                  Effect.sync(() => {
                    if (cells.get(place.binding.placeId) === place)
                      cells.delete(place.binding.placeId)
                  }),
              ),
            ),
            Effect.map(recordingCommandSession),
          ),
        },
        priority,
      )
    const hold = (input: {
      readonly id: string
      readonly capacity: TaskPlaceRecipe["capacity"]
      readonly reclaim: Effect.Effect<void>
      readonly reclaimed?: "first"
      readonly endsWithPlugin?: string
    }) =>
      Effect.gen(function* () {
        const host = yield* permit.withPermits(1)(hostFor(input.capacity))
        const lease = yield* host.capacity.acquire({
          id: input.id,
          taskId: input.id,
          source: input.capacity.source,
          charge: input.capacity.charge,
          priority: "prewarm",
          room: "free",
        })
        yield* lease.park(input.reclaim, input.reclaimed)
        const pluginId = input.endsWithPlugin
        if (pluginId === undefined) return
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            pluginHolds.set(input.id, { pluginId, reclaim: input.reclaim }),
          ),
          () => Effect.sync(() => pluginHolds.delete(input.id)),
        )
      })
    const finishClosing = (entry: InstanceEntry, idle: InstanceEntry["idle"]) =>
      Scope.close(entry.scope, Exit.void).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (instances.get(entry.key) === entry) instances.delete(entry.key)
          }).pipe(
            Effect.andThen(
              Deferred.fail(
                entry.ready,
                new Error("The place instance closed before it was ready."),
              ).pipe(Effect.ignore),
            ),
            Effect.andThen(Deferred.succeed(entry.stopped, undefined)),
            Effect.andThen(
              idle === undefined
                ? Effect.void
                : Fiber.interrupt(idle.expiry).pipe(
                    Effect.forkIn(scope),
                    Effect.andThen(Scope.close(idle.lease, Exit.void)),
                  ),
            ),
          ),
        ),
      )
    const closeInstanceEntry = (
      entry: InstanceEntry,
      when: "idle" | "always",
    ) =>
      Effect.suspend(() => {
        let finish: Effect.Effect<void> = Effect.void
        return instancePermit
          .withPermits(1)(
            Effect.sync(() => {
              if (entry.closed) return Deferred.await(entry.stopped)
              if (when === "idle" && entry.holders > 0) return Effect.void
              finish = finishClosing(entry, entry.idle)
              entry.closed = true
              entry.idle = undefined
              return Effect.void
            }),
          )
          .pipe(Effect.ensuring(Effect.suspend(() => finish)), Effect.flatten)
      })
    const retireSuperseded = (lineage: string) =>
      Effect.forEach(
        [...instances.values()].filter(
          (entry) =>
            entry.generation?.lineage === lineage &&
            !entry.cutShort &&
            isSuperseded(entry),
        ),
        (entry) =>
          Effect.gen(function* () {
            const idle = entry.idle
            if (idle === undefined) return
            entry.cutShort = true
            yield* Fiber.interrupt(idle.expiry)
            entry.idle = {
              lease: idle.lease,
              expiry: yield* Effect.sleep(SUPERSEDED_INSTANCE_RETENTION).pipe(
                Effect.andThen(closeInstanceEntry(entry, "idle")),
                Effect.forkIn(scope),
              ),
            }
          }),
        { discard: true },
      )
    const idleTasksOf = (taskIds: ReadonlyArray<string>) =>
      Effect.filter(taskIds, (taskId) => {
        const task = tasks.get(taskId)
        return task === undefined
          ? Effect.succeed(false)
          : task.handle.state.pipe(Effect.map((state) => state === "ready"))
      })
    const shortenStaleTasks = (taskIds: ReadonlyArray<string>) =>
      Effect.forEach(
        taskIds,
        (taskId) =>
          tasks
            .get(taskId)
            ?.owner.shortenIdle(taskId, SUPERSEDED_INSTANCE_RETENTION) ??
          Effect.void,
        { discard: true },
      )
    const followRules = (taskId: string, followedRules: string) =>
      Effect.sync(() => {
        for (const lineageTasks of generationTasks.values()) {
          const task = lineageTasks.get(taskId)
          if (task !== undefined && task.followedRules !== undefined)
            lineageTasks.set(taskId, { ...task, followedRules })
        }
      })
    const forgetTaskGenerations = (taskId: string) =>
      Effect.suspend(() => {
        const lineages: string[] = []
        for (const [lineage, lineageTasks] of generationTasks) {
          if (!lineageTasks.delete(taskId)) continue
          lineages.push(lineage)
          if (lineageTasks.size === 0) generationTasks.delete(lineage)
        }
        for (const lineage of newestGenerations.keys())
          if (
            !generationTasks.has(lineage) &&
            ![...instances.values()].some(
              (entry) => !entry.closed && entry.generation?.lineage === lineage,
            )
          )
            newestGenerations.delete(lineage)
        return instancePermit.withPermits(1)(
          Effect.forEach(lineages, retireSuperseded, { discard: true }),
        )
      })
    const instanceClosing = (entry: InstanceEntry) =>
      entry.closed || !Deferred.isDoneUnsafe(entry.ready)
        ? Effect.succeed(entry.closed)
        : Deferred.await(entry.ready).pipe(
            Effect.flatMap((opened) => opened.worker.hasFailed),
            Effect.orElseSucceed(() => true),
          )
    const instance = (input: {
      readonly key: string
      readonly generation?: InstanceGeneration
      readonly hosts?: {
        readonly pluginId: string | null
        readonly spaceId: string
      }
      readonly retainFor: Effect.Effect<Duration.Duration>
      readonly capacity: TaskPlaceRecipe["capacity"]
      readonly open: Effect.Effect<PlaceInstance, Error, Scope.Scope>
    }) =>
      Effect.gen(function* () {
        const host = yield* permit.withPermits(1)(hostFor(input.capacity))
        const acquire = instancePermit.withPermits(1)(
          Effect.gen(function* () {
            const current = instances.get(input.key)
            if (current !== undefined && (yield* instanceClosing(current)))
              return { waitingFor: current.stopped }
            if (input.generation !== undefined) {
              const opened = input.generation
              const { lineage, generation, taskId } = opened
              if (opened.standIn !== true)
                newestGenerations.set(lineage, generation)
              else if (!newestGenerations.has(lineage))
                newestGenerations.set(lineage, generation)
              const stale = staleBeside(opened)
              const lineageTasks =
                generationTasks.get(lineage) ??
                new Map<string, TaskGeneration>()
              lineageTasks.set(taskId, {
                generation,
                followedRules: opened.followedRules,
                profile: opened.profile,
                packs: opened.packs,
                standIn: opened.standIn === true,
              })
              generationTasks.set(lineage, lineageTasks)
              yield* retireSuperseded(lineage)
              const idleStale = yield* idleTasksOf(stale)
              if (idleStale.length > 0) {
                yield* Effect.logInfo(
                  "A Task opened in this Space with rules, a place profile or runtime packs of the same harness that the idle Tasks beside it no longer have, so their next turns open anew and their idle places close within two minutes.",
                  {
                    code: "idle_places_stale",
                    openedBy: taskId,
                    stale: idleStale,
                  },
                )
                yield* shortenStaleTasks(idleStale).pipe(Effect.forkIn(scope))
              }
            }
            if (current !== undefined) {
              current.holders += 1
              current.cutShort = false
              if (input.hosts?.pluginId != null)
                current.plugins.add(input.hosts.pluginId)
              const idle = current.idle
              current.idle = undefined
              if (idle !== undefined) {
                yield* Fiber.interrupt(idle.expiry)
                yield* Scope.close(idle.lease, Exit.void)
              }
              return current
            }
            const created: InstanceEntry = {
              key: input.key,
              generation: input.generation,
              scope: yield* Scope.fork(scope),
              ready: yield* Deferred.make<PlaceInstance, Error>(),
              stopped: yield* Deferred.make<void>(),
              holders: 1,
              idle: undefined,
              closed: false,
              retired: false,
              cutShort: false,
              spaceId: input.hosts?.spaceId,
              plugins: new Set(
                input.hosts?.pluginId == null ? [] : [input.hosts.pluginId],
              ),
              endedPlugins: new Set(),
            }
            instances.set(input.key, created)
            yield* input.open.pipe(
              Scope.provide(created.scope),
              Effect.tap((opened) =>
                Effect.forEach(
                  [...created.endedPlugins],
                  (pluginId) => {
                    created.endedPlugins.delete(pluginId)
                    return opened.worker.endPlugin(pluginId).pipe(Effect.ignore)
                  },
                  { discard: true },
                ).pipe(
                  Effect.andThen(
                    opened.worker.failedAndLetGo.pipe(
                      Effect.catch(() => closeInstanceEntry(created, "always")),
                      Effect.forkIn(created.scope),
                    ),
                  ),
                ),
              ),
              Effect.onExit((exit) =>
                Deferred.done(created.ready, exit).pipe(
                  Effect.andThen(
                    Exit.isFailure(exit) && !created.closed
                      ? closeInstanceEntry(created, "always").pipe(
                          Effect.forkIn(scope),
                          Effect.asVoid,
                        )
                      : Effect.void,
                  ),
                ),
              ),
              Effect.ignore,
              Effect.forkIn(created.scope),
            )
            return created
          }),
        )
        const entry = yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            let selected = yield* acquire
            while ("waitingFor" in selected) {
              yield* restore(Deferred.await(selected.waitingFor))
              selected = yield* acquire
            }
            const acquired = selected
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                const retainFor = yield* input.retainFor
                const closes = yield* instancePermit.withPermits(1)(
                  Effect.gen(function* () {
                    acquired.holders -= 1
                    if (acquired.holders > 0) return false
                    if (
                      acquired.closed ||
                      acquired.retired ||
                      Duration.isZero(retainFor)
                    )
                      return true
                    const lease = yield* Scope.fork(scope)
                    const counted = yield* host.capacity
                      .acquire({
                        id: `instance:${acquired.key}`,
                        taskId: `instance:${acquired.key}`,
                        source: input.capacity.source,
                        charge: input.capacity.charge,
                        priority: "prewarm",
                        room: "occupied",
                      })
                      .pipe(
                        Effect.flatMap((held) =>
                          held.park(closeInstanceEntry(acquired, "idle")),
                        ),
                        Scope.provide(lease),
                        Effect.orElseSucceed(() => false),
                      )
                    if (!counted) {
                      yield* Scope.close(lease, Exit.void)
                      return true
                    }
                    const superseded = isSuperseded(acquired)
                    acquired.cutShort = superseded
                    const expiry = yield* Effect.sleep(
                      superseded
                        ? Duration.min(retainFor, SUPERSEDED_INSTANCE_RETENTION)
                        : retainFor,
                    ).pipe(
                      Effect.andThen(closeInstanceEntry(acquired, "idle")),
                      Effect.forkIn(scope),
                    )
                    acquired.idle = { lease, expiry }
                    return false
                  }),
                )
                if (closes) yield* closeInstanceEntry(acquired, "idle")
              }),
            )
            return acquired
          }),
        )
        return yield* Deferred.await(entry.ready)
      })
    const endPlugin = (pluginId: string) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...pluginHolds.values()].filter(
            (held) => held.pluginId === pluginId,
          ),
          (held) => held.reclaim,
          { discard: true },
        ).pipe(
          Effect.andThen(
            Effect.forEach(
              [...instances.values()].filter((entry) => !entry.closed),
              (entry) =>
                Deferred.isDoneUnsafe(entry.ready)
                  ? Deferred.await(entry.ready).pipe(
                      Effect.flatMap((opened) =>
                        opened.worker.endPlugin(pluginId),
                      ),
                      Effect.ignore,
                    )
                  : Effect.sync(() => {
                      entry.endedPlugins.add(pluginId)
                    }),
              { discard: true },
            ),
          ),
        ),
      )
    const retireInstances = (input: {
      readonly pluginId: string
      readonly spaceId: string
    }) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...instances.values()].filter(
            (entry) =>
              !entry.closed &&
              entry.spaceId === input.spaceId &&
              entry.plugins.has(input.pluginId),
          ),
          (entry) =>
            Effect.gen(function* () {
              yield* instancePermit.withPermits(1)(
                Effect.sync(() => {
                  entry.retired = true
                }),
              )
              if (Deferred.isDoneUnsafe(entry.ready))
                yield* Deferred.await(entry.ready).pipe(
                  Effect.flatMap((opened) =>
                    opened.worker.endPlugin(input.pluginId),
                  ),
                  Effect.ignore,
                )
              else entry.endedPlugins.add(input.pluginId)
              yield* closeInstanceEntry(entry, "idle")
            }),
          { discard: true },
        ),
      )
    const closeInstance = (key: string) =>
      Effect.suspend(() => {
        const entry = instances.get(key)
        return entry === undefined
          ? Effect.void
          : closeInstanceEntry(entry, "idle")
      })
    const instanceOpen = (key: string) =>
      Effect.suspend(() => {
        const entry = instances.get(key)
        return entry === undefined
          ? Effect.succeed(false)
          : instanceClosing(entry).pipe(Effect.map((closing) => !closing))
      })
    return {
      prepare,
      recordingCommandSession,
      acquireJob: (id: string, capacity: TaskPlaceRecipe["capacity"]) =>
        Effect.gen(function* () {
          const host = yield* permit.withPermits(1)(hostFor(capacity))
          const lease = yield* host.capacity.acquire({
            id,
            taskId: id,
            source: capacity.source,
            charge: capacity.charge,
            priority: "work",
            room: "reclaim",
          })
          return yield* lease.activate
        }),
      hold,
      instance,
      instanceOpen,
      endPlugin,
      retireInstances,
      closeInstance,
      reclaimIdle: (
        host: string,
        source: string,
        except?: "first",
        only?: ReadonlySet<string>,
      ) =>
        Effect.suspend(
          () =>
            hosts.get(host)?.capacity.reclaimIdle(source, except, only) ??
            Effect.succeed(false),
        ),
      roomWanted: Queue.takeAll(roomWanted).pipe(Effect.asVoid),
      roomFreed: (host: string) =>
        Effect.suspend(
          () =>
            hosts.get(host)?.capacity.roomFreed ??
            Effect.sleep(SPARE_ROOM_LOOKED_AT_WITHOUT_HOST),
        ),
      letKeepsGo: (host: string) =>
        Effect.suspend(
          () => hosts.get(host)?.capacity.letKeepsGo ?? Effect.void,
        ),
      cell: (cellId: string) =>
        Effect.gen(function* () {
          const place = cells.get(cellId)
          if (place === undefined) return null
          const current = tasks.get(place.selection.taskId)
          if (current === undefined) return null
          const state = yield* current.handle.state
          return state === "ready" ||
            state === "active" ||
            state === "attaching" ||
            state === "detaching"
            ? { place, handle: current.handle }
            : null
        }),
      liveSession: (taskId: string) =>
        Effect.gen(function* () {
          const current = tasks.get(taskId)
          if (current === undefined) return null
          const state = yield* current.handle.state
          if (
            state !== "ready" &&
            state !== "active" &&
            state !== "attaching" &&
            state !== "detaching"
          )
            return null
          const place = yield* current.handle.ready
          const session = commandSessions.get(place)
          const execution = yield* place.execution
          return execution === null || session === undefined
            ? null
            : { physical: execution.physical, ...session }
        }).pipe(Effect.orElseSucceed(() => null)),
      current: (taskId: string) =>
        Effect.gen(function* () {
          const current = tasks.get(taskId)
          if (current === undefined) return null
          const state = yield* current.handle.state
          if (state === "closed" || state === "failed") {
            if (tasks.get(taskId) === current) {
              tasks.delete(taskId)
              yield* forgetTaskGenerations(taskId)
              yield* PubSub.publish(placesGone, taskId)
            }
            return null
          }
          return current.handle
        }),
      close: (taskId: string) =>
        Effect.suspend(() => tasks.get(taskId)?.handle.close ?? Effect.void),
      letGo: (taskId: string) =>
        Effect.suspend(() => tasks.get(taskId)?.handle.letGo ?? Effect.void),
      gone: Stream.fromPubSub(placesGone),
      followRules,
      setRetention: (
        taskId: string,
        retain: boolean,
        idleTimeout?: Duration.Input,
      ) =>
        Effect.suspend(
          () =>
            tasks
              .get(taskId)
              ?.owner.setRetention(taskId, retain, idleTimeout) ?? Effect.void,
        ),
      invalidate: (taskId: string) =>
        Effect.suspend(() => {
          const current = tasks.get(taskId)
          return current === undefined
            ? Effect.void
            : current.owner.invalidate(taskId)
        }),
      invalidateWhere: (matches: (place: PreparedTaskPlace) => boolean) =>
        Effect.suspend(() =>
          Effect.forEach(
            [...cells.values()].filter(matches),
            (place) =>
              tasks
                .get(place.binding.taskId)
                ?.owner.invalidate(place.binding.taskId) ?? Effect.void,
            { discard: true },
          ),
        ),
      startsOnSkills: (taskId: string, folder: string) =>
        skillFolders.withPermits(1)(
          Effect.suspend(() => {
            const current = tasks.get(taskId)
            if (current === undefined)
              return Effect.fail(
                new Error(
                  `Task ${taskId} has no live place to record its skills folder on, so a later start would remove the folder under it.`,
                ),
              )
            current.skillsFolder = folder
            return Effect.void
          }),
        ),
      pruneSkills: <E, R>(
        prune: (inUse: ReadonlySet<string>) => Effect.Effect<void, E, R>,
      ) =>
        skillFolders.withPermits(1)(
          Effect.suspend(() =>
            prune(
              new Set(
                [...tasks.values()].flatMap(({ skillsFolder }) =>
                  skillsFolder === null ? [] : [skillsFolder],
                ),
              ),
            ),
          ),
        ),
      snapshot: Effect.suspend(() =>
        Effect.forEach([...hosts], ([host, owner]) =>
          Effect.all({
            host: Effect.succeed(host),
            capacity: owner.capacity.snapshot,
            places: owner.places.snapshot,
          }),
        ),
      ),
    }
  })
}

export class TaskPlaceRuntime extends Context.Service<
  TaskPlaceRuntime,
  Effect.Success<ReturnType<typeof makeTaskPlaceRuntime>>
>()("@outer/distro/TaskPlaceRuntime") {}

export const taskPlaceRuntimeLayer = Layer.effect(
  TaskPlaceRuntime,
  makeTaskPlaceRuntime(),
)
