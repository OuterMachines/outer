import {
  localPlaceHub,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import {
  makeEndpointTaskPlace,
  makeLocalExecEndpoint,
  placeContentsStore,
  type ExecFolderDisks,
  type ExecTaskPlaceCopying,
  type ExecProcessKeep,
} from "@outer/exec-server"
import type { ExecEndpointAnswer } from "@outermachines/visor/agent/endpoint"
import { makeExecWorkspaceTransfer } from "@outermachines/visor/agent/workspace-transfer"
import { streamingHashLayer } from "@outermachines/visor/shared/streaming-hash"
import { VisorError } from "@outermachines/visor/shared/errors"
import {
  placeError,
  placeErrorFromVisor,
  PlaceError,
  type ExecutionEnvironmentHostBrokerDriver,
  type PlaceDriverDeclaration,
  type PlaceDriverExecTarget,
  type PlaceDriverFailure,
  type PlaceDriverMethod,
  type PlaceDriverPrepared,
  type PlaceDriverReply,
  type PlaceDriverRequest,
  type PlaceHostKeptLaunch,
  type PlaceHostPreparation,
  type PlaceHostSpare,
  type PlaceHostSparePreparation,
  type PlaceHostValidatorBinding,
  type PlaceSparePrewarm,
  type PlaceSparePrewarmed,
  type PlaceVmSetup,
} from "@outer/services/place"
import type { ExecutionNetworkPosture } from "@outer/gate/contracts/execution-host"
import type { RuntimeExecutableResolvedTargetArtifact } from "@outer/services/runtime-executable"
import {
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Path,
  Ref,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
  type Types,
} from "effect"
import * as Crypto from "@outer/utils/crypto"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  placeDriverProcessEnded,
  type PlaceDriverClient,
} from "#outer/execution-host/place-driver-client"
import {
  placeDriverSetupDeadline,
  placeDriverSetupFailed,
  runPlaceDriverSetupSections,
} from "#outer/execution-host/place-driver-setup"
import {
  awaitingFirstVmCopy,
  untilNoVmCopies,
  whileNoVmCopies,
  whileVmCopying,
} from "#outer/place/vm-copies"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"

const RESTART_WAIT = "60 seconds"
const SETUP_ROUNDS = 8

const CLOSED: PlaceDriverFailure = {
  _tag: "PlaceError",
  code: "shutdown",
  message: "The Task's place closed.",
  retryable: false,
}

export type PlaceDriverConnection = {
  readonly pluginId: string
  readonly pluginName: string
  readonly declaration: PlaceDriverDeclaration
  readonly client: Effect.Effect<Option.Option<PlaceDriverClient>>
  readonly restarted: (
    after: PlaceDriverClient,
  ) => Effect.Effect<Option.Option<PlaceDriverClient>>
  readonly leaving: (recoveryHandle: Schema.Json) => Effect.Effect<void>
  readonly standingChanges: Stream.Stream<void>
  readonly opened: Stream.Stream<PlaceDriverClient>
  readonly artifact: Effect.Effect<
    RuntimeExecutableResolvedTargetArtifact,
    PlaceError
  >
}

type DriverServices = FileSystem.FileSystem | Path.Path | Crypto.Crypto

const resolvedArtifact = (
  artifact: RuntimeExecutableResolvedTargetArtifact,
) => ({
  manifest: artifact.manifest,
  executablePath: artifact.executablePath,
  execServer: artifact.execServer,
})

const driverPreparation = (
  input: PlaceHostPreparation,
): PlaceDriverRequest<"prepare.boot"> => {
  const request: Types.Mutable<PlaceDriverRequest<"prepare.boot">> = {
    binding: input.binding,
    preparation: input.preparation,
    place: input.place,
    artifact: resolvedArtifact(input.artifact),
    runtimeAdmission: input.runtimeAdmission,
    workspace: input.workspace,
    instanceFolder: input.instanceFolder,
  }
  if (input.guestPackCopies !== undefined)
    request.guestPackCopies = input.guestPackCopies
  if (input.holdsWhileShared !== undefined)
    request.holdsWhileShared = input.holdsWhileShared
  if (input.setup !== undefined)
    request.setup = {
      plan: input.setup.plan,
      ownerPrincipalRef: input.setup.ownerPrincipalRef,
      networkPosture: input.preparation.networkPosture,
    }
  return request
}

const driverSpare = (
  input: PlaceHostSparePreparation,
): PlaceDriverRequest<"spare"> => {
  const request: Types.Mutable<PlaceDriverRequest<"spare">> = {
    binding: input.binding,
    preparation: input.preparation,
    artifact: resolvedArtifact(input.artifact),
  }
  if (input.setupPlan !== undefined) request.setupPlan = input.setupPlan
  if (input.guestPackCopyDigests !== undefined)
    request.guestPackCopyDigests = input.guestPackCopyDigests
  if (input.runtimeAdmission !== undefined)
    request.runtimeAdmission = input.runtimeAdmission
  return request
}

const placeDriverStopped = (pluginName: string, what: string) =>
  placeError({
    code: "provider_unavailable",
    message: `The ${pluginName} plugin stopped and did not come back, so ${what} could not finish.`,
  })

export const placeDriverClientWithin =
  (
    pluginName: string,
    client: Effect.Effect<Option.Option<PlaceDriverClient>>,
  ) =>
  (what: string): Effect.Effect<PlaceDriverClient, PlaceError> =>
    client.pipe(
      Effect.timeoutOption(RESTART_WAIT),
      Effect.map(Option.flatten),
      Effect.flatMap((found) =>
        Option.isNone(found)
          ? Effect.fail(placeDriverStopped(pluginName, what))
          : Effect.succeed(found.value),
      ),
    )

const keptByHub = (instanceId: string): ExecProcessKeep => ({
  record: (started) =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) =>
        hub.recordProcess({
          instanceId,
          processRef: started.processRef,
          role:
            started.toolServer !== undefined
              ? "tool-server"
              : started.owner === undefined
                ? "other"
                : "command",
          withinRef: null,
          owner: started.owner,
          ...(started.toolServer === undefined
            ? {}
            : { serverKey: started.toolServer.key }),
        }),
      ),
      Effect.catch((cause) =>
        Effect.logWarning(
          "Outer could not record which Task holds a process of a VM.",
          { instanceId, processRef: started.processRef, cause: cause.message },
        ),
      ),
    ),
  spool: (processRef) =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) => hub.outputSpool({ instanceId, processRef })),
    ),
  settled: (ended) =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) => hub.processSettled({ instanceId, ...ended })),
      Effect.ignore,
    ),
  reown: (moved) =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) => hub.reownProcess({ instanceId, ...moved })),
      Effect.ignore,
    ),
})

const keptToolServerByHub =
  (instanceId: string) =>
  (key: string): Effect.Effect<Option.Option<string>> =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) => hub.takeKeptServer({ instanceId, key })),
      Effect.catch((cause) =>
        Effect.logInfo(
          "Outer could not ask which tool server a VM kept through a Gateway restart, so a new one starts.",
          { instanceId, cause: cause.message },
        ).pipe(Effect.as(Option.none<string>())),
      ),
    )

const keptLaunchByHub = (instanceId: string): PlaceHostKeptLaunch => ({
  keep: (input) =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) => hub.keepExecLaunch({ ...input, instanceId })),
    ),
  take: (input) =>
    localPlaceHub.pipe(
      Effect.flatMap((hub) => hub.takeExecLaunch({ ...input, instanceId })),
      Effect.orElseSucceed(() => Option.none<{ readonly secret: string }>()),
    ),
})

export const makePlaceDriverHostBrokerDriver = (
  connection: PlaceDriverConnection,
) =>
  Effect.gen(function* () {
    const services = (yield* Effect.context<DriverServices>()).pipe(
      Context.pick(FileSystem.FileSystem, Path.Path, Crypto.Crypto),
    )
    const declaration = connection.declaration
    const heldPorts = new Map<string, Set<number>>()
    const live = yield* SubscriptionRef.make(0)
    const retired = yield* Ref.make(false)
    const heldPlaces = new Map<string, number>()
    const unclaimedSpares = new Set<{ readonly drop: Effect.Effect<void> }>()
    const holding = Effect.acquireRelease(
      SubscriptionRef.update(live, (count) => count + 1),
      () => SubscriptionRef.update(live, (count) => count - 1),
    )
    const stopped = (what: string) =>
      placeDriverStopped(connection.pluginName, what)
    const clientFor = placeDriverClientWithin(
      connection.pluginName,
      connection.client,
    )
    const call = <M extends PlaceDriverMethod>(
      method: M,
      request: PlaceDriverRequest<M>,
    ): Effect.Effect<PlaceDriverReply<M>, PlaceError> =>
      clientFor(`its ${method} call`).pipe(
        Effect.flatMap((client) => client.call(method, request)),
      )
    const retriedOnce = <A, R>(
      what: string,
      attempt: (client: PlaceDriverClient) => Effect.Effect<A, PlaceError, R>,
    ): Effect.Effect<A, PlaceError, R> =>
      clientFor(what).pipe(
        Effect.flatMap((client) =>
          attempt(client).pipe(
            Effect.catch((failure: PlaceError) =>
              !placeDriverProcessEnded(failure)
                ? Effect.fail(failure)
                : Effect.logInfo(
                    `The ${connection.pluginName} plugin's process ended during ${what}; Outer asks once more when it is back.`,
                    {
                      code: "place_driver_call_retried",
                      providerId: declaration.providerId,
                    },
                  ).pipe(
                    Effect.andThen(connection.restarted(client)),
                    Effect.timeoutOption(RESTART_WAIT),
                    Effect.map(Option.flatten),
                    Effect.flatMap((next) =>
                      Option.isNone(next)
                        ? Effect.fail(stopped(what))
                        : attempt(next.value).pipe(
                            Effect.mapError((cause) =>
                              placeDriverProcessEnded(cause)
                                ? stopped(what)
                                : cause,
                            ),
                          ),
                    ),
                  ),
            ),
          ),
        ),
      )
    const reaskFor = (
      of: PlaceDriverRequest<"endpoint">["of"],
    ): Effect.Effect<ExecEndpointAnswer, PlaceError> => call("endpoint", { of })
    const gone = `This Task's VM is gone: the ${connection.pluginName} plugin no longer has it.`
    const copying: ExecTaskPlaceCopying = (copy) => whileVmCopying(copy)
    const folderVms = new Map<
      string,
      { readonly held: Set<number>; readonly turn: Semaphore.Semaphore }
    >()
    const sharedVms = new Set<string>()
    const folderVmOf = (vm: string) => {
      const found = folderVms.get(vm)
      if (found !== undefined) return found
      const made = { held: new Set<number>(), turn: Semaphore.makeUnsafe(1) }
      folderVms.set(vm, made)
      return made
    }
    const forgetFolderVm = (
      recoveryHandle: PlaceDriverPrepared["recoveryHandle"],
    ) =>
      Effect.sync(() => {
        const vm = canonicalJson(recoveryHandle)
        folderVms.delete(vm)
        sharedVms.delete(vm)
      })
    const folderDisksOf = (
      recoveryHandle: PlaceDriverPrepared["recoveryHandle"],
    ): ExecFolderDisks | undefined => {
      const slots = declaration.folderDisks?.slots
      if (slots === undefined) return undefined
      const vm = canonicalJson(recoveryHandle)
      const emptied = (slot: number) =>
        call("folderDisk.release", { recoveryHandle, slot }).pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning(
              "A VM's folder disk slot could not be emptied; it is tried again when a copy next needs a slot, and emptied when the VM ends.",
              {
                providerId: declaration.providerId,
                slot,
                cause: cause.message,
              },
            ).pipe(Effect.as(false)),
          ),
        )
      return {
        attach: (asked) =>
          Effect.gen(function* () {
            const folderVm = folderVmOf(vm)
            for (let slot = 1; slot <= slots; slot += 1) {
              if (folderVm.held.has(slot)) continue
              const ask = {
                recoveryHandle,
                slot,
                folderKey: asked.folderKey,
                want: asked.want,
              }
              let answer = yield* call("folderDisk.attach", ask)
              if (answer?.kind === "taken") {
                const serial =
                  answer.device?.kind === "block" ? answer.device.serial : null
                if (serial === null || !(yield* asked.letGo(serial))) continue
                if (!(yield* emptied(slot))) continue
                yield* Effect.logInfo(
                  "A VM's folder disk slot that no copy on this computer held was emptied after the VM let its disk go.",
                  { code: "folder_disk_slot_reclaimed", slot },
                )
                answer = yield* call("folderDisk.attach", ask)
              }
              if (answer === null) return null
              if (answer.kind === "taken") continue
              if (answer.device.kind !== "block") {
                yield* emptied(slot)
                return null
              }
              folderVm.held.add(slot)
              return {
                slot,
                serial: answer.device.serial,
                image: answer.image,
              }
            }
            yield* Effect.logInfo(
              "A Task's copy of a Folder was laid out file by file: every folder disk slot of its VM is in use.",
              { code: "folder_image_unavailable", reason: "slots_full" },
            )
            return null
          }).pipe(Semaphore.withPermit(folderVmOf(vm).turn)),
        release: (slot) =>
          emptied(slot).pipe(
            Effect.andThen(
              Effect.sync(() => {
                folderVmOf(vm).held.delete(slot)
              }),
            ),
            Semaphore.withPermit(folderVmOf(vm).turn),
          ),
        forget: (slot) =>
          Effect.sync(() => {
            folderVmOf(vm).held.delete(slot)
          }).pipe(Semaphore.withPermit(folderVmOf(vm).turn)),
        save: (asked) =>
          sharedVms.has(vm)
            ? Effect.logInfo(
                "A Folder's prewarmed disk was not saved: another Task shared the VM it was built in.",
                { code: "folder_image_not_kept", reason: "vm_shared" },
              ).pipe(Effect.as(null))
            : call("folderImage.save", {
                recoveryHandle,
                slot: asked.slot,
                folderKey: asked.folderKey,
                label: asked.label,
              }),
      }
    }
    const egressPortsHeldOf = (prepared: PlaceDriverPrepared) =>
      Effect.gen(function* () {
        if (prepared.shareId === undefined) return undefined
        const instanceId = prepared.instanceId
        const portsKey = canonicalJson(prepared.value)
        const held =
          instanceId === undefined
            ? (heldPorts.get(portsKey) ?? new Set<number>())
            : yield* localPlaceHub.pipe(
                Effect.flatMap((hub) => hub.execEgressPortsOf(instanceId)),
                Effect.orElseSucceed(
                  () => heldPorts.get(portsKey) ?? new Set<number>(),
                ),
              )
        for (const port of prepared.execEgressPorts ?? []) held.add(port)
        heldPorts.set(portsKey, held)
        return held
      })
    const closeHandle = (recoveryHandle: Schema.Json) =>
      retriedOnce("the close of this Place", (client) =>
        client.call("close", { recoveryHandle, reason: CLOSED }),
      ).pipe(Effect.asVoid, Effect.ensuring(forgetFolderVm(recoveryHandle)))
    const closePrepared = (recoveryHandle: Schema.Json) =>
      unlessStoppingSilently(closeHandle(recoveryHandle)).pipe(
        Effect.catch((cause) =>
          Effect.flatMap(gatewayIsStopping, (stopping) =>
            stopping
              ? Effect.logDebug(
                  "A place driver closed for the Gateway's stop before this Task's place closed; the driver's own close ended the VM.",
                  {
                    providerId: declaration.providerId,
                    cause: cause.message,
                  },
                )
              : Effect.logWarning(
                  "A place driver did not close its place cleanly.",
                  {
                    providerId: declaration.providerId,
                    cause: cause.message,
                  },
                ),
          ),
        ),
      )
    type PreparedLease = {
      readonly prepared: PlaceDriverPrepared
      readonly close: Effect.Effect<void>
      readonly retireJob?: Effect.Effect<boolean>
      handedOff: boolean
    }
    const acquirePrepared = (
      take: Effect.Effect<PlaceDriverPrepared, PlaceError>,
    ) =>
      Effect.acquireRelease(
        Effect.gen(function* (): Effect.fn.Return<PreparedLease, PlaceError> {
          const prepared = yield* take
          if (prepared.disposableJob) {
            let closed = false
            const retireJob = Effect.gen(function* () {
              if (!closed)
                closed = yield* closeHandle(prepared.recoveryHandle).pipe(
                  Effect.isSuccess,
                )
              return closed
            })
            const close = yield* Effect.cached(retireJob.pipe(Effect.asVoid))
            return { prepared, close, retireJob, handedOff: false }
          }
          const close = yield* Effect.cached(
            closePrepared(prepared.recoveryHandle),
          )
          return { prepared, close, handedOff: false }
        }),
        (lease) => (lease.handedOff ? Effect.void : lease.close),
      )
    const placeOf = (input: PlaceHostPreparation, lease: PreparedLease) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const { prepared, close } = lease
          const recoveryHandle = prepared.recoveryHandle
          const job = input.preparation.disposableJob
          if (
            prepared.disposableJob !== job?.reservationId ||
            (job &&
              (!lease.retireJob ||
                prepared.target.guestPlatform !== "linux" ||
                prepared.target.endpoint.link !== "local" ||
                prepared.target.endpoint.openingBase64 !== undefined ||
                prepared.target.runtimeHandOff !== undefined ||
                prepared.sharedHostFolder !== undefined ||
                prepared.shareId !== undefined ||
                prepared.networkCard !== undefined ||
                prepared.execEgressPorts?.length ||
                prepared.workspacePathBindings?.length ||
                !prepared.instanceId ||
                !(yield* (yield* localPlaceHub).ownsJobRelay({
                  instanceId: prepared.instanceId,
                  reservationId: job.reservationId,
                  providerId: input.binding.provider.providerId,
                  socketPath: prepared.target.endpoint.path,
                }))))
          )
            return yield* placeError({
              code: "validation_failed",
              message:
                "The prepared Place did not provide the reserved private job environment.",
            })
          yield* holding
          const slot = job?.reservationId ?? input.place.taskId
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              heldPlaces.set(slot, (heldPlaces.get(slot) ?? 0) + 1)
            }),
            () =>
              Effect.sync(() => {
                const count = (heldPlaces.get(slot) ?? 1) - 1
                if (count <= 0) heldPlaces.delete(slot)
                else heldPlaces.set(slot, count)
              }),
          )
          const firstCopied = yield* restore(awaitingFirstVmCopy)
          const held = yield* restore(egressPortsHeldOf(prepared))
          const keep =
            job || prepared.instanceId === undefined
              ? undefined
              : keptByHub(prepared.instanceId)
          const place = yield* restore(
            makeEndpointTaskPlace({
              preparation: input.preparation,
              place: input.place,
              artifact: input.artifact,
              runtimeAdmission: input.runtimeAdmission,
              workspace: input.workspace,
              content: input.content,
              preparationEgress: input.preparationEgress,
              prepared,
              reask: reaskFor({ kind: "prepared", recoveryHandle }),
              gone,
              close,
              folderDisks: folderDisksOf(recoveryHandle),
              share: (joining) =>
                Effect.sync(() =>
                  sharedVms.add(canonicalJson(recoveryHandle)),
                ).pipe(
                  Effect.andThen(
                    call("share", {
                      recoveryHandle,
                      taskId: joining.taskId,
                      workspace: joining.workspace,
                      ...(joining.guestPackCopies === undefined
                        ? {}
                        : { guestPackCopies: joining.guestPackCopies }),
                    }),
                  ),
                ),
              unshare: (shareId) =>
                call("unshare", { shareId }).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "A place driver did not release a Task's shares cleanly.",
                      {
                        providerId: declaration.providerId,
                        cause: cause.message,
                      },
                    ),
                  ),
                ),
              sample:
                declaration.samples === true
                  ? call("sample", { recoveryHandle })
                  : undefined,
              copying: (copy) =>
                copying(copy).pipe(Effect.ensuring(firstCopied)),
              leaving: connection.leaving(recoveryHandle),
              egressPortsHeld: held,
              runtimeUpload: true,
              reopensTaskFolders: true,
              keep,
              keptToolServer:
                job || prepared.instanceId === undefined
                  ? undefined
                  : keptToolServerByHub(prepared.instanceId),
            }),
          )
          lease.handedOff = true
          if (job && lease.retireJob)
            return { ...place, retireJob: lease.retireJob }
          const instanceId = prepared.instanceId
          const carded =
            prepared.networkCard === undefined
              ? place
              : { ...place, networkCard: prepared.networkCard }
          return instanceId === undefined
            ? carded
            : {
                ...carded,
                keptLaunch: keptLaunchByHub(instanceId),
              }
        }),
      )
    const reportReady = (
      setup: PlaceVmSetup,
      snapshot: PlaceDriverReply<"vmSetup.commit">,
      reused: boolean,
      log: { readonly log: string; readonly logTruncated: boolean },
    ) =>
      setup.report({
        _tag: "ready",
        planDigest: setup.plan.planDigest,
        snapshotRef: snapshot.snapshotRef,
        reused,
        builtAtEpochMs: snapshot.createdAtEpochMs,
        ...log,
      })
    const packageCacheOnly =
      declaration.vmSetup?.setupEgress === "package-cache"
    const setupTimed = (fields: {
      readonly key: string
      readonly bootMs: number
      readonly sectionsMs: number
      readonly commitMs: number | null
      readonly outcome: string
    }) =>
      Effect.logInfo(
        "A VM setup build ended: the VM's boot, its sections and the snapshot each took this long.",
        {
          code: "vm_setup_timed",
          providerId: declaration.providerId,
          ...fields,
        },
      )
    const buildSetup = (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly setup: PlaceVmSetup
      readonly networkPosture: ExecutionNetworkPosture
    }) =>
      Effect.gen(function* () {
        const setup = input.setup
        const fit = {
          plan: setup.plan,
          ownerPrincipalRef: setup.ownerPrincipalRef,
          networkPosture: input.networkPosture,
        }
        const artifact = resolvedArtifact(yield* connection.artifact)
        const { key } = yield* call("vmSetup.key", {
          binding: input.binding,
          ...fit,
        })
        return yield* setup.joinBuild(
          key,
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const [booted, begun] = yield* restore(
                Effect.timed(
                  call("vmSetup.begin", {
                    binding: input.binding,
                    key,
                    artifact,
                    ...fit,
                  }),
                ),
              )
              if (begun.kind === "ready") {
                yield* restore(
                  reportReady(setup, begun.snapshot, true, {
                    log: "",
                    logTruncated: false,
                  }),
                )
                return true
              }
              const abort = call("vmSetup.abort", { key }).pipe(Effect.ignore)
              let finished = false
              let reported = false
              return yield* restore(
                Effect.gen(function* () {
                  yield* setup.report({
                    _tag: "building",
                    planDigest: setup.plan.planDigest,
                    snapshotRef: null,
                  })
                  const [sectionsRan, ran] = yield* Effect.timed(
                    runPlaceDriverSetupSections({
                      target: begun.target,
                      reask: reaskFor({ kind: "build", key }),
                      setup,
                      packageCacheOnly,
                      processIdPrefix: `setup:${key}`,
                      deadlineEpochMs: begun.deadlineEpochMs,
                    }),
                  )
                  const outcome = ran.outcome
                  const timings = {
                    key,
                    bootMs: Duration.toMillis(booted),
                    sectionsMs: Duration.toMillis(sectionsRan),
                  }
                  if (outcome._tag !== "completed") {
                    yield* setupTimed({
                      ...timings,
                      commitMs: null,
                      outcome: outcome._tag,
                    })
                    finished = true
                    yield* abort
                    const log = ran.log.finish()
                    if (outcome._tag === "deadline") {
                      reported = true
                      yield* setup.report({
                        _tag: "aborted",
                        planDigest: setup.plan.planDigest,
                        message: placeDriverSetupDeadline(outcome.section),
                        ...log,
                      })
                      return yield* Effect.fail(
                        placeError({
                          code: "launch_failed",
                          message: placeDriverSetupDeadline(outcome.section),
                          retryable: true,
                        }),
                      )
                    }
                    reported = true
                    yield* setup.report({
                      _tag: "failed",
                      planDigest: setup.plan.planDigest,
                      section: outcome.section,
                      ...log,
                    })
                    return yield* Effect.fail(
                      placeError({
                        code: "launch_failed",
                        message: placeDriverSetupFailed(outcome.section),
                      }),
                    )
                  }
                  const [committed, snapshot] = yield* Effect.timed(
                    call("vmSetup.commit", {
                      key,
                      harnessInstalls: outcome.harnessInstalls,
                    }),
                  )
                  finished = true
                  yield* setupTimed({
                    ...timings,
                    commitMs: Duration.toMillis(committed),
                    outcome:
                      snapshot.incomplete === true ? "incomplete" : "completed",
                  })
                  if (snapshot.incomplete === true) return false
                  reported = true
                  yield* reportReady(setup, snapshot, false, ran.log.finish())
                  return true
                }),
              ).pipe(
                Effect.onError((cause) =>
                  finished
                    ? Effect.void
                    : Effect.gen(function* () {
                        finished = true
                        yield* abort
                        if (!reported) {
                          reported = true
                          const squashed = Cause.squash(cause)
                          yield* setup
                            .report({
                              _tag: "aborted",
                              planDigest: setup.plan.planDigest,
                              message: Cause.hasInterruptsOnly(cause)
                                ? "VM setup was interrupted."
                                : squashed instanceof Error
                                  ? squashed.message
                                  : String(squashed),
                            })
                            .pipe(Effect.ignore)
                        }
                      }),
                ),
              )
            }),
          ).pipe(
            Effect.repeat({
              until: (finished) => finished,
              times: SETUP_ROUNDS,
            }),
            Effect.asVoid,
            Effect.mapError((cause) => failedAs(cause)),
          ),
        )
      })
    const failedAs = (cause: unknown) =>
      cause instanceof PlaceError || cause instanceof VisorError
        ? placeErrorFromVisor(cause)
        : placeError({
            code: "launch_failed",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          })
    const bootAndTake = (
      client: PlaceDriverClient,
      input: PlaceHostPreparation,
    ) =>
      Effect.gen(function* () {
        const request = driverPreparation(input)
        const taken = yield* Ref.make(false)
        const [bootedIn, booted] = yield* Effect.acquireRelease(
          Effect.timed(client.call("prepare.boot", request)),
          ([, acquired]) =>
            Ref.get(taken).pipe(
              Effect.flatMap((done) =>
                done
                  ? Effect.void
                  : client
                      .call("prepare.abort", { bootId: acquired.bootId })
                      .pipe(Effect.ignore),
              ),
            ),
        )
        if (booted.setup === "needed" && input.preparation.disposableJob)
          return yield* placeError({
            code: "validation_failed",
            message:
              "A disposable job needs a ready environment without Task setup.",
          })
        if (booted.setup === "needed" && input.setup !== undefined) {
          const [sectionsRan, ran] = yield* Effect.timed(
            runPlaceDriverSetupSections({
              target: booted.target,
              reask: reaskFor({ kind: "boot", bootId: booted.bootId }),
              setup: input.setup,
              packageCacheOnly,
              processIdPrefix: `setup:${booted.bootId}`,
              deadlineEpochMs: input.preparation.expiresAtEpochMs,
            }),
          )
          const timings = {
            key: booted.bootId,
            bootMs: Duration.toMillis(bootedIn),
            sectionsMs: Duration.toMillis(sectionsRan),
          }
          if (ran.outcome._tag !== "completed") {
            yield* setupTimed({
              ...timings,
              commitMs: null,
              outcome: ran.outcome._tag,
            })
            return yield* Effect.fail(
              placeError({
                code: "launch_failed",
                message:
                  ran.outcome._tag === "deadline"
                    ? placeDriverSetupDeadline(ran.outcome.section)
                    : placeDriverSetupFailed(ran.outcome.section),
                retryable: ran.outcome._tag === "deadline",
              }),
            )
          }
          const [committed] = yield* Effect.timed(
            client.call("prepare.setupDone", {
              bootId: booted.bootId,
              harnessInstalls: ran.outcome.harnessInstalls,
            }),
          )
          yield* setupTimed({
            ...timings,
            commitMs: Duration.toMillis(committed),
            outcome: "completed",
          })
        }
        return yield* acquirePrepared(
          client
            .call("prepare.take", {
              bootId: booted.bootId,
            })
            .pipe(Effect.tap(() => Ref.set(taken, true))),
        )
      }).pipe(Effect.mapError(failedAs))
    const spareOf = (
      input: PlaceHostSparePreparation,
      held: {
        readonly spareId: string
        readonly target: PlaceDriverExecTarget
      },
    ) =>
      Effect.gen(function* () {
        const counted = yield* Ref.make(true)
        const uncount = Ref.getAndSet(counted, false).pipe(
          Effect.flatMap((was) =>
            was
              ? SubscriptionRef.update(live, (count) => count - 1)
              : Effect.void,
          ),
        )
        yield* Effect.acquireRelease(
          SubscriptionRef.update(live, (count) => count + 1),
          () => uncount,
        )
        const claimed = yield* Ref.make(false)
        const use = yield* Semaphore.make(1)
        const prewarming = yield* Ref.make<
          Fiber.Fiber<PlaceSparePrewarmed, PlaceError> | undefined
        >(undefined)
        const spareScope = yield* Effect.scope
        const drop = use.withPermits(1)(
          Ref.getAndSet(claimed, true).pipe(
            Effect.flatMap((done) =>
              done
                ? Effect.void
                : Ref.getAndSet(prewarming, undefined).pipe(
                    Effect.flatMap((sending) =>
                      sending === undefined
                        ? Effect.void
                        : Fiber.interrupt(sending),
                    ),
                    Effect.andThen(
                      call("spare.drop", { spareId: held.spareId }).pipe(
                        Effect.ignore,
                      ),
                    ),
                  ),
            ),
          ),
        )
        const unclaimed = { drop: drop.pipe(Effect.andThen(uncount)) }
        unclaimedSpares.add(unclaimed)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => unclaimedSpares.delete(unclaimed)).pipe(
            Effect.andThen(drop),
          ),
        )
        const prewarm = (given: PlaceSparePrewarm) =>
          Effect.gen(function* () {
            const running = yield* use.withPermits(1)(
              Effect.gen(function* () {
                if (yield* Ref.get(claimed)) return undefined
                const previous = yield* Ref.getAndSet(prewarming, undefined)
                if (previous !== undefined) yield* Fiber.interrupt(previous)
                if (yield* Ref.get(claimed)) return undefined
                const fiber = yield* prewarmSpare({
                  target: held.target,
                  reask: reaskFor({ kind: "spare", spareId: held.spareId }),
                  spaceId: input.preparation.spaceId,
                  prewarm: given,
                }).pipe(Effect.provide(services), Effect.forkIn(spareScope))
                yield* Ref.set(prewarming, fiber)
                return fiber
              }),
            )
            if (running === undefined) return null
            const ended = yield* Fiber.await(running).pipe(
              Effect.onInterrupt(() => Fiber.interrupt(running)),
              Effect.ensuring(
                Ref.update(prewarming, (current) =>
                  current === running ? undefined : current,
                ),
              ),
            )
            if (Exit.isSuccess(ended)) return ended.value
            if (Cause.hasInterruptsOnly(ended.cause)) return null
            return yield* Effect.fail(failedAs(Cause.squash(ended.cause)))
          })
        const spare: PlaceHostSpare = {
          claim: (task) =>
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const sending = yield* use.withPermits(1)(
                  Ref.getAndSet(claimed, true).pipe(
                    Effect.flatMap((before) =>
                      Ref.getAndSet(prewarming, undefined).pipe(
                        Effect.map((fiber) => ({ before, fiber })),
                      ),
                    ),
                  ),
                )
                if (sending.before) return null
                unclaimedSpares.delete(unclaimed)
                const dropOnAbort = call("spare.drop", {
                  spareId: held.spareId,
                }).pipe(Effect.ignore)
                if (sending.fiber !== undefined)
                  yield* restore(Fiber.interrupt(sending.fiber)).pipe(
                    Effect.onError(() => dropOnAbort),
                  )
                const prepared = yield* restore(
                  retriedOnce("this Task's VM", (client) =>
                    client.call("spare.claim", {
                      spareId: held.spareId,
                      preparation: driverPreparation(task),
                    }),
                  ),
                ).pipe(Effect.onInterrupt(() => dropOnAbort))
                if (prepared === null) return null
                return yield* placeOf(
                  task,
                  yield* acquirePrepared(Effect.succeed(prepared)),
                )
              }),
            ).pipe(Effect.provide(services)),
          prewarm,
        }
        return spare
      })
    const place: Types.Mutable<
      NonNullable<ExecutionEnvironmentHostBrokerDriver["place"]>
    > = {
      capacity: (input) =>
        retriedOnce("this VM's capacity check", (client) =>
          client.call("capacity", input),
        ),
      prepare: (input) =>
        Effect.gen(function* () {
          if (
            input.setup !== undefined &&
            input.setup.plan.setupSections.length > 0 &&
            declaration.vmSetup !== undefined
          ) {
            const setup = input.setup
            yield* retriedOnce("this Space's VM setup", () =>
              buildSetup({
                binding: input.binding,
                setup,
                networkPosture: input.preparation.networkPosture,
              }),
            )
          }
          const lease = yield* retriedOnce("this Task's VM", (client) =>
            bootAndTake(client, input),
          )
          return yield* placeOf(input, lease)
        }).pipe(Effect.provide(services)),
      release: (input) =>
        retriedOnce("the release of this Task's VM", (client) =>
          client.call("release", {
            preparation: input.preparation,
            recoveryHandle: Schema.decodeUnknownSync(Schema.Json)(
              input.recoveryHandle,
            ),
            ...(input.returnsToTask === true ? { returnsToTask: true } : {}),
          }),
        ),
    }
    if (declaration.spares === true)
      place.spare = (input) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (yield* Ref.get(retired)) return null
            const asking = yield* Effect.forkDetach(
              call("spare", driverSpare(input)),
            )
            const held = yield* restore(Fiber.join(asking)).pipe(
              Effect.onInterrupt(() =>
                Fiber.await(asking).pipe(
                  Effect.flatMap((asked) =>
                    Exit.isSuccess(asked) && asked.value !== null
                      ? call("spare.drop", { spareId: asked.value.spareId })
                      : Effect.void,
                  ),
                  Effect.ignore,
                ),
              ),
            )
            if (held === null) return null
            if (yield* Ref.get(retired)) {
              yield* call("spare.drop", { spareId: held.spareId }).pipe(
                Effect.ignore,
              )
              return null
            }
            return yield* spareOf(input, held)
          }),
        )
    const standing = declaration.standing
    const lastKeep = yield* Ref.make<
      PlaceDriverRequest<"standing.keep"> | undefined
    >(undefined)
    if (standing !== undefined)
      yield* connection.opened.pipe(
        Stream.runForEach((client) =>
          Ref.get(lastKeep).pipe(
            Effect.flatMap((kept) =>
              kept === undefined
                ? Effect.void
                : client.call("standing.keep", kept).pipe(
                    Effect.tap(() =>
                      Effect.logInfo(
                        "A place plugin's process started again; Outer told it which Spaces keep VMs.",
                        {
                          code: "standing_keep_resent",
                          providerId: declaration.providerId,
                          spaces: kept.spaces.length,
                        },
                      ),
                    ),
                    Effect.catch((cause) =>
                      Effect.logWarning(
                        "A place plugin's process started again and could not be told which Spaces keep VMs.",
                        {
                          providerId: declaration.providerId,
                          cause: cause.message,
                        },
                      ),
                    ),
                  ),
            ),
          ),
        ),
        Effect.forkScoped,
      )
    if (standing !== undefined)
      place.standing = {
        maximum: standing.maximum,
        keep: (input) =>
          Ref.set(lastKeep, input).pipe(
            Effect.andThen(
              retriedOnce("keeping this Space's VMs", (client) =>
                client.call("standing.keep", input),
              ),
            ),
          ),
        reset: (input) =>
          retriedOnce("resetting this Space's VM", (client) =>
            client.call("standing.reset", input),
          ),
        vms: (input) =>
          call("standing.vms", input).pipe(Effect.orElseSucceed(() => [])),
        wait: (input) =>
          call(
            "standing.wait",
            input.taskId === undefined
              ? { spaceId: input.spaceId }
              : { spaceId: input.spaceId, taskId: input.taskId },
          ).pipe(Effect.orElseSucceed(() => null)),
        changes: connection.standingChanges,
      }
    const vmSetup = declaration.vmSetup
    const driver: ExecutionEnvironmentHostBrokerDriver = {
      place,
      providerId: declaration.providerId,
      validatorFingerprint: declaration.validatorFingerprint,
      inspect: () =>
        call("inspect", {}).pipe(
          Effect.map((inspected) =>
            Schema.decodeUnknownSync(Schema.Json)(inspected),
          ),
        ),
      attempt: {
        ...(declaration.execEgress === undefined
          ? {}
          : { execEgress: declaration.execEgress }),
        artifact: connection.artifact,
      },
      ...(vmSetup === undefined
        ? {}
        : {
            vmSetup: {
              setupEgress:
                vmSetup.setupEgress === "direct" ? "direct" : "brokered",
              prebuild: (input) =>
                buildSetup({
                  binding: input.binding,
                  setup: input.setup,
                  networkPosture: input.networkPosture,
                }),
              snapshot: (input) =>
                call(
                  "vmSetup.snapshot",
                  input.fit === undefined
                    ? { binding: input.binding, snapshotRef: input.snapshotRef }
                    : {
                        binding: input.binding,
                        snapshotRef: input.snapshotRef,
                        fit: input.fit,
                      },
                ),
              attachedSpaces: (input) => call("vmSetup.attachedSpaces", input),
            },
          }),
      accepts: (binding) =>
        declaration.accepts.profileIds.includes(binding.profileId) &&
        binding.requirement.kind === declaration.accepts.requirement,
    }
    const dropSpares = Effect.suspend(() =>
      Effect.forEach(
        [...unclaimedSpares],
        (spare) =>
          Effect.sync(() => unclaimedSpares.delete(spare)).pipe(
            Effect.andThen(spare.drop),
          ),
        { discard: true },
      ),
    )
    return {
      driver,
      retire: Ref.set(retired, true).pipe(
        Effect.andThen(dropSpares),
        Effect.andThen(SubscriptionRef.get(live)),
      ),
      heldPlaces: Effect.sync(
        (): ReadonlySet<string> => new Set(heldPlaces.keys()),
      ),
      idle: SubscriptionRef.changes(live).pipe(
        Stream.filter((count) => count === 0),
        Stream.runHead,
        Effect.asVoid,
      ),
    }
  })

const prewarmSpare = (input: {
  readonly target: PlaceDriverExecTarget
  readonly reask: Effect.Effect<ExecEndpointAnswer, PlaceError>
  readonly spaceId: string
  readonly prewarm: PlaceSparePrewarm
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const endpoint = yield* makeLocalExecEndpoint({
        endpoint: input.target.endpoint,
        reask: input.reask,
        gone: "The spare VM is gone.",
      })
      const folders = (yield* Effect.forEach(input.prewarm.folders, (folder) =>
        whileNoVmCopies(folder.contents).pipe(
          Effect.map((read) =>
            read === null
              ? []
              : [
                  {
                    folderId: folder.folderId,
                    contents: read.contents,
                    workingBytes: read.workingBytes,
                  },
                ],
          ),
        ),
      )).flat()
      const transfer = yield* makeExecWorkspaceTransfer({
        fence: input.target.fence,
        workspaceBase: input.target.workspaceBase,
        maxFrameBytes: input.target.maxFrameBytes,
        exchange: (request) => endpoint.exchange(request),
        exchangeBatch: (requests) => endpoint.exchangeBatch(requests),
      }).pipe(Effect.provide(streamingHashLayer))
      return yield* transfer
        .keep(placeContentsStore(input.spaceId), folders, {
          content: input.prewarm.content.readChunk,
          pause: untilNoVmCopies,
        })
        .pipe(Effect.ensuring(transfer.close))
    }),
  ).pipe(
    Effect.mapError((cause) =>
      cause instanceof PlaceError || cause instanceof VisorError
        ? placeErrorFromVisor(cause)
        : placeError({
            code: "transport_failed",
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
    ),
  )
