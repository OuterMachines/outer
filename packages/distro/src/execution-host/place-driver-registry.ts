import {
  PlaceDriverDeclarationSchema,
  placeError,
  type ExecutionEnvironmentHostBrokerDriver,
  type PlaceDriverDeclaration,
  type PlaceHostBrokerAdmission,
  type PlaceProvisioner,
} from "@outer/services/place"
import { RuntimeExecutableTargetArtifacts } from "@outer/services/runtime-executable"
import { StreamingHash } from "@outer/services/streaming-hash"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import { EXEC_FENCE_PROTOCOL_VERSION } from "@outermachines/visor/agent/protocol"
import {
  LocalPlacesStopping,
  localPlaceHub,
  observeLocalProcessBirth,
} from "@outer/services/host-process"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Redacted,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
  type Types,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  hostPersonPluginAccountSecrets,
  hostPersonPluginOptions,
} from "#outer/fleet/provider-credentials"
import {
  openPlaceDriverClient,
  type PlaceDriverClient,
} from "#outer/execution-host/place-driver-client"
import {
  makePlaceDriverHostBrokerDriver,
  placeDriverClientWithin,
  type PlaceDriverConnection,
} from "#outer/execution-host/place-driver-host"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import {
  isBuiltInPluginArtifact,
  validatePluginArtifact,
} from "#outer/plugins/artifact-validator"
import {
  PluginContributionIndex,
  type PluginArtifactRecord,
} from "#outer/plugins/contribution-index"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import {
  openPluginHostAdapter,
  pluginHostKey,
  pluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import { durableRuntimePathSegment } from "#outer/runtime/services/plugin-runtime/runtime-paths"

const decodeDeclaration = Schema.decodeUnknownOption(
  PlaceDriverDeclarationSchema,
)

const RESTART_PAUSE = "1 second"
const RESTARTS_BEFORE_GIVING_UP = 5
const ADMISSION_WAIT = "30 seconds"
const CLOSE_FOR_STOP_BOUND = "30 seconds"
const STOPPING_NOTICE_BOUND = "2 seconds"

const packGrant = (pack: {
  readonly packId: string
  readonly entrypoint: string
}) => `place-driver-pack:${pack.packId}:${pack.entrypoint}`

type ActivePlaceDriver = {
  readonly declaration: PlaceDriverDeclaration
  readonly metadata: unknown
  readonly artifact: PluginArtifactRecord
}

type HeldDriver = {
  readonly key: string
  readonly pluginId: string
  readonly scope: Scope.Closeable
  readonly driver: ExecutionEnvironmentHostBrokerDriver
  readonly provisioners: ReadonlyArray<PlaceProvisioner>
  readonly idle: Effect.Effect<void>
  readonly retire: Effect.Effect<number>
  readonly heldPlaces: Effect.Effect<ReadonlySet<string>>
  readonly stoppedSince: (since: number) => Effect.Effect<string | null>
  readonly stopping: (how: "silent" | "quit") => Effect.Effect<void>
}

export type PlaceDriverRetiring = {
  readonly providerId: string
  readonly heldPlaces: Effect.Effect<ReadonlySet<string>>
  readonly idle: Effect.Effect<void>
}

export class PlaceDriverRegistry extends Context.Service<
  PlaceDriverRegistry,
  {
    readonly drivers: Effect.Effect<
      ReadonlyArray<ExecutionEnvironmentHostBrokerDriver>
    >
    readonly driversForPlace: (
      placeId: string,
    ) => Effect.Effect<ReadonlyArray<ExecutionEnvironmentHostBrokerDriver>>
    readonly standingChanges: Stream.Stream<void>
    readonly loadedChanges: Stream.Stream<void>
    readonly retiring: Stream.Stream<PlaceDriverRetiring>
    readonly provisioners: Effect.Effect<ReadonlyArray<PlaceProvisioner>>
    readonly admitted: (
      pluginId: string,
      admission: PlaceHostBrokerAdmission,
    ) => Effect.Effect<void>
    readonly placeStopped: (input: {
      readonly placeId: string
      readonly since: number
    }) => Effect.Effect<string | null>
    readonly closeForStop: Effect.Effect<void>
    readonly holdCoreDriver: (
      driver: ExecutionEnvironmentHostBrokerDriver,
    ) => Effect.Effect<void, never, Scope.Scope>
  }
>()("@outer/distro/PlaceDriverRegistry") {}

const hostArchitecture = (): "arm64" | "x64" =>
  process.arch === "arm64" ? "arm64" : "x64"

export const placeDriverRegistryLayer = Layer.effect(
  PlaceDriverRegistry,
  Effect.gen(function* () {
    const index = yield* Effect.serviceOption(PluginContributionIndex)
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const targetArtifacts = yield* Effect.serviceOption(
      RuntimeExecutableTargetArtifacts,
    )
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const credentialFor = yield* hostPersonPluginAccountSecrets
    const settingsFor = yield* hostPersonPluginOptions
    const services = Context.pick(
      FileSystem.FileSystem,
      Path.Path,
      Crypto.Crypto,
      StreamingHash,
    )(
      yield* Effect.context<
        FileSystem.FileSystem | Path.Path | Crypto.Crypto | StreamingHash
      >(),
    )
    const path = yield* Path.Path
    const dataRoot = (yield* resolveOuterRuntimeRoots).dataRoot
    const layerScope = yield* Effect.scope
    const standingChanged = yield* PubSub.unbounded<void>()
    const loadedChanged = yield* PubSub.unbounded<void>()
    const retiringDrivers = yield* PubSub.unbounded<PlaceDriverRetiring>()
    const admissions = new Map<string, PlaceHostBrokerAdmission>()
    const admittedAgain = yield* PubSub.unbounded<string>()
    const admit = (pluginId: string, admission: PlaceHostBrokerAdmission) =>
      Effect.sync(() => admissions.set(pluginId, admission)).pipe(
        Effect.andThen(PubSub.publish(admittedAgain, pluginId)),
        Effect.asVoid,
      )
    const admissionOf = (pluginId: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(admittedAgain)
          const known = admissions.get(pluginId)
          if (known !== undefined) return Option.some(known)
          yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter((admitted) => admitted === pluginId),
            Stream.runHead,
            Effect.timeoutOption(ADMISSION_WAIT),
          )
          return Option.fromNullishOr(admissions.get(pluginId))
        }),
      )
    const held = yield* Ref.make<ReadonlyMap<string, HeldDriver>>(new Map())
    const coreDrivers = yield* Ref.make<
      ReadonlyArray<ExecutionEnvironmentHostBrokerDriver>
    >([])
    const retiring = new Set<HeldDriver>()
    const lock = yield* Semaphore.make(1)
    const computerId = Option.isSome(localComputer)
      ? localComputer.value.current().pipe(
          Effect.map((computer) => computer.computerId),
          Effect.orElseSucceed(() => "gateway"),
        )
      : Effect.succeed("gateway")

    const activeDrivers = Option.isNone(index)
      ? Effect.succeed<ReadonlyArray<ActivePlaceDriver>>([])
      : Effect.gen(function* () {
          const artifacts = yield* index.value.listActiveArtifacts()
          const contributions = yield* index.value.listContributions({
            contributionKind: "place_driver",
          })
          return contributions.flatMap((contribution) => {
            const artifact = artifacts.find(
              (candidate) =>
                candidate.artifactKey === contribution.artifactKey &&
                candidate.pluginKey === contribution.pluginKey,
            )
            const declaration = decodeDeclaration(contribution.metadata)
            return artifact === undefined || Option.isNone(declaration)
              ? []
              : [
                  {
                    declaration: declaration.value,
                    metadata: contribution.metadata,
                    artifact,
                  },
                ]
          })
        })

    const runtimeArtifact = (declaration: PlaceDriverDeclaration) =>
      Option.isNone(targetArtifacts)
        ? Effect.fail(
            placeError({
              code: "provider_unavailable",
              message:
                "The native guest runtime target artifact is unavailable.",
            }),
          )
        : targetArtifacts.value
            .resolve({
              platform: declaration.runtimeTarget.platform,
              architecture:
                declaration.runtimeTarget.architecture === "host"
                  ? hostArchitecture()
                  : declaration.runtimeTarget.architecture,
              compatibilityTier: declaration.runtimeTarget.compatibilityTier,
            })
            .pipe(
              Effect.mapError((cause) =>
                placeError({
                  code: "provider_unavailable",
                  message:
                    "The native guest runtime target artifact is unavailable.",
                  cause,
                }),
              ),
            )

    const openDriver = (active: ActivePlaceDriver, scope: Scope.Scope) =>
      Effect.gen(function* () {
        const pluginId = active.artifact.pluginId
        const declaration = active.declaration
        const name = `${pluginId} (${declaration.providerId})`
        const read = yield* readPluginArtifact({
          artifactRoot: active.artifact.artifactRoot,
        }).pipe(
          Effect.flatMap((artifact) =>
            validatePluginArtifact(artifact, {
              builtIn: Option.exists(distribution, (configured) =>
                isBuiltInPluginArtifact({
                  plugins: configured.plugins,
                  artifactFingerprint: artifact.integrity.artifactFingerprint,
                }),
              ),
            }),
          ),
        )
        const expected = canonicalJson(active.metadata)
        if (
          !(read.contributions.contributes.placeDrivers ?? []).some(
            (candidate) => canonicalJson(candidate) === expected,
          )
        )
          return yield* Effect.fail(
            new Error(
              `The prepared artifact of ${name} does not declare this place driver, so it is not loaded.`,
            ),
          )
        const modulePath = path.resolve(read.rootPath, read.manifest.entrypoint)
        const target = { kind: "built" as const, modulePath }
        const fingerprint = read.integrity.artifactFingerprint
        const privateStateRoot = path.join(
          dataRoot,
          "native-host-brokers",
          yield* durableRuntimePathSegment(pluginId, "native-host-broker"),
        )
        const runtimePacks = (read.manifest.runtimePacks ?? []).map((pack) => ({
          packId: pack.packId,
          entrypoint: pack.entrypoint,
          grantRef: packGrant(pack),
        }))
        const readinessChanged = yield* PubSub.unbounded<string>()
        const leaving = new Map<string, Deferred.Deferred<void>>()
        const leavingOf = (recoveryHandle: Schema.Json) => {
          const key = canonicalJson(recoveryHandle)
          const found = leaving.get(key)
          if (found !== undefined) return found
          const made = Deferred.makeUnsafe<void>()
          leaving.set(key, made)
          return made
        }
        const resolved = yield* runtimeArtifact(declaration).pipe(Effect.option)
        const opening = {
          ...(Option.isNone(resolved)
            ? {}
            : {
                artifact: {
                  manifest: resolved.value.manifest,
                  executablePath: resolved.value.executablePath,
                  execServer: resolved.value.execServer,
                },
              }),
          providerId: declaration.providerId,
          pluginId,
          pluginKey: active.artifact.pluginKey,
          artifactFingerprint: fingerprint,
          artifactRoot: read.rootPath,
          principalFingerprint: active.artifact.pluginKey,
          computerId: yield* computerId,
          dataRoot,
          privateStateRoot,
          runtimePacks,
        }
        const open = (clientScope: Scope.Scope) =>
          Effect.gen(function* () {
            const adapter = yield* Effect.acquireRelease(
              openPluginHostAdapter({
                key: pluginHostKey({
                  target,
                  artifactFingerprint: fingerprint,
                }),
                pluginId,
                placement: pluginHostPlacement({
                  distribution,
                  pluginId,
                  artifactFingerprint: fingerprint,
                  target,
                }),
                adapter: {
                  kind: "place-driver",
                  modulePath: path.resolve(read.rootPath, declaration.module),
                  exportName: declaration.exportName,
                  opening,
                },
              }),
              (opened) => opened.close,
            ).pipe(Scope.provide(clientScope))
            return yield* openPlaceDriverClient({
              providerId: declaration.providerId,
              adapter,
              host: {
                event: (event) =>
                  event.kind === "leaving"
                    ? Deferred.succeed(
                        leavingOf(event.recoveryHandle),
                        undefined,
                      ).pipe(Effect.asVoid)
                    : event.kind === "standing-changed"
                      ? PubSub.publish(standingChanged, undefined).pipe(
                          Effect.asVoid,
                        )
                      : PubSub.publish(readinessChanged, event.placeId).pipe(
                          Effect.asVoid,
                        ),
                executeRuntimePack: (request) =>
                  Effect.gen(function* () {
                    const admission = Option.getOrUndefined(
                      yield* admissionOf(pluginId),
                    )
                    const pack = runtimePacks.find(
                      (candidate) => candidate.grantRef === request.grantRef,
                    )
                    const grant = admission?.runtimePacks.find(
                      (candidate) =>
                        pack !== undefined &&
                        candidate.packId === pack.packId &&
                        candidate.entrypoint === pack.entrypoint,
                    )
                    if (admission === undefined || grant === undefined)
                      return yield* Effect.fail(
                        placeError({
                          code: "provider_unavailable",
                          message: `${name} asked for a runtime pack before Outer admitted one for it.`,
                          retryable: true,
                        }),
                      )
                    return yield* admission
                      .executeRuntimePack({
                        ...request,
                        grantRef: grant.grantRef,
                      })
                      .pipe(
                        Effect.mapError((cause) =>
                          placeError({
                            code: "provider_unavailable",
                            message: cause.message,
                            cause,
                          }),
                        ),
                      )
                  }),
                accountSecret: credentialFor(
                  pluginId,
                  declaration.account,
                ).pipe(
                  Effect.map((secret) =>
                    Option.match(secret, {
                      onNone: () => null,
                      onSome: (value) => Redacted.value(value),
                    }),
                  ),
                ),
                accountSettings: settingsFor(pluginId).pipe(
                  Effect.map((options) =>
                    Option.match(options, {
                      onNone: () => null,
                      onSome: (value) =>
                        Option.getOrNull(
                          Schema.decodeUnknownOption(
                            Schema.Record(Schema.String, Schema.Json),
                          )(value),
                        ),
                    }),
                  ),
                ),
                dialIn: (request) =>
                  localPlaceHub.pipe(
                    Effect.flatMap((hub) =>
                      hub.dialIn({
                        ...request,
                        owner: declaration.providerId,
                      }),
                    ),
                  ),
                dialInConnected: (request) =>
                  localPlaceHub.pipe(
                    Effect.flatMap((hub) =>
                      hub.dialInConnected(
                        request.instanceId,
                        request.withinMs === undefined
                          ? undefined
                          : Duration.millis(request.withinMs),
                      ),
                    ),
                    Effect.map((fence) => ({
                      fence: {
                        protocol: EXEC_FENCE_PROTOCOL_VERSION,
                        ...fence,
                      },
                    })),
                  ),
                rotateDialIn: (request) =>
                  localPlaceHub.pipe(
                    Effect.flatMap((hub) =>
                      hub.rotateDialIn(request.instanceId),
                    ),
                    Effect.map((fence) => ({
                      fence: {
                        protocol: EXEC_FENCE_PROTOCOL_VERSION,
                        ...fence,
                      },
                    })),
                  ),
                endDialIn: (request) =>
                  localPlaceHub.pipe(
                    Effect.flatMap((hub) =>
                      hub.end(request.instanceId, request.reason),
                    ),
                  ),
                dialInLaunched: (request) =>
                  observeLocalProcessBirth(request.processId).pipe(
                    Effect.mapError((cause) =>
                      placeError({
                        code: "transport_failed",
                        message:
                          "Outer could not see the process that hosts a VM.",
                        cause,
                      }),
                    ),
                    Effect.flatMap((birthIdentity) =>
                      birthIdentity === null
                        ? Effect.fail(
                            placeError({
                              code: "transport_failed",
                              message:
                                "The process that hosts a VM ended as it started.",
                            }),
                          )
                        : localPlaceHub.pipe(
                            Effect.flatMap((hub) =>
                              hub.launched({ ...request, birthIdentity }),
                            ),
                          ),
                    ),
                  ),
                resumeDialIn: (request) =>
                  localPlaceHub.pipe(
                    Effect.flatMap((hub) =>
                      hub.resumeDialIn(request.instanceKey),
                    ),
                    Effect.map((resumed) =>
                      resumed === null
                        ? null
                        : {
                            instanceId: resumed.instanceId,
                            relaySocketPath: resumed.relaySocketPath,
                            fence: {
                              protocol: EXEC_FENCE_PROTOCOL_VERSION,
                              ...resumed.fence,
                            },
                          },
                    ),
                  ),
              },
            }).pipe(Scope.provide(clientScope))
          })
        const current = yield* Ref.make(
          Option.none<{
            readonly client: PlaceDriverClient
            readonly scope: Scope.Closeable
          }>(),
        )
        const replaced = yield* PubSub.unbounded<PlaceDriverClient>()
        const down = yield* Deferred.make<void>()
        const endedAt = yield* Ref.make<number | null>(null)
        const keep = Effect.gen(function* () {
          let failures = 0
          while (failures < RESTARTS_BEFORE_GIVING_UP) {
            if (yield* gatewayIsStopping) break
            const clientScope = yield* Scope.fork(scope)
            const opened = yield* open(clientScope).pipe(Effect.result)
            if (opened._tag === "Failure") {
              yield* Scope.close(clientScope, Exit.void)
              if (yield* gatewayIsStopping) break
              failures += 1
              yield* Effect.logWarning(
                `${name} could not open its place driver.`,
                opened.failure.message,
              )
              yield* Effect.sleep(RESTART_PAUSE)
              continue
            }
            failures = 0
            const ended = yield* Ref.get(endedAt)
            if (ended !== null)
              yield* Effect.logInfo(
                `${name}'s place driver is open again after its process ended.`,
                {
                  code: "place_driver_reopened",
                  pluginId,
                  providerId: declaration.providerId,
                  afterEndMs: (yield* Clock.currentTimeMillis) - ended,
                },
              )
            yield* Ref.set(
              current,
              Option.some({ client: opened.success, scope: clientScope }),
            )
            yield* PubSub.publish(replaced, opened.success)
            yield* opened.success.ended
            yield* Ref.set(current, Option.none())
            yield* Ref.set(endedAt, yield* Clock.currentTimeMillis)
            if (
              (yield* Ref.get(held)).get(declaration.providerId)?.scope ===
              scope
            )
              admissions.delete(pluginId)
            yield* Scope.close(clientScope, Exit.void)
            if (yield* gatewayIsStopping) break
            yield* Effect.logWarning(
              `${name}'s process ended; Outer opens its place driver again.`,
            )
            yield* Effect.sleep(RESTART_PAUSE)
          }
          yield* Deferred.succeed(down, undefined)
          if (yield* gatewayIsStopping) return
          yield* Effect.logWarning(
            `${name} stopped and did not come back after ${String(RESTARTS_BEFORE_GIVING_UP)} tries to open its place driver; its places fail with that until the plugin changes or Outer starts again.`,
            {
              code: "place_driver_gave_up",
              pluginId,
              providerId: declaration.providerId,
            },
          )
        })
        yield* keep.pipe(Effect.forkIn(scope))
        const client = Effect.gen(function* () {
          while (true) {
            const now = yield* Ref.get(current)
            if (Option.isSome(now)) return Option.some(now.value.client)
            if (yield* Deferred.isDone(down))
              return Option.none<PlaceDriverClient>()
            yield* Effect.sleep("100 millis")
          }
        })
        const clientFor = placeDriverClientWithin(
          active.artifact.pluginId,
          client,
        )
        const connection: PlaceDriverConnection = {
          pluginId,
          pluginName: active.artifact.pluginId,
          declaration,
          client,
          restarted: (after) =>
            Effect.scoped(
              Effect.gen(function* () {
                const subscription = yield* PubSub.subscribe(replaced)
                const now = yield* Ref.get(current)
                if (Option.isSome(now) && now.value.client !== after)
                  return Option.some(now.value.client)
                if (yield* Deferred.isDone(down))
                  return Option.none<PlaceDriverClient>()
                return yield* Stream.fromSubscription(subscription).pipe(
                  Stream.filter((next) => next !== after),
                  Stream.runHead,
                  Effect.raceFirst(
                    Deferred.await(down).pipe(
                      Effect.as(Option.none<PlaceDriverClient>()),
                    ),
                  ),
                )
              }),
            ),
          leaving: (recoveryHandle) =>
            Deferred.await(leavingOf(recoveryHandle)),
          standingChanges: Stream.fromPubSub(standingChanged),
          opened: Stream.fromPubSub(replaced),
          artifact: runtimeArtifact(declaration),
        }
        const made = yield* makePlaceDriverHostBrokerDriver(connection).pipe(
          Scope.provide(scope),
        )
        const driver = made.driver
        const inspect = driver.inspect
        const admitting: ExecutionEnvironmentHostBrokerDriver = {
          ...driver,
          ...(inspect === undefined
            ? {}
            : {
                inspect: (admission) =>
                  admit(pluginId, admission).pipe(
                    Effect.andThen(inspect(admission)),
                  ),
              }),
        }
        const provisioners = declaration.places.map((declared) => {
          const provisioner: Types.Mutable<PlaceProvisioner> = {
            pluginId,
            place: declared.place,
            runtimePacks: read.manifest.runtimePacks ?? [],
            ready: clientFor("its readiness check").pipe(
              Effect.flatMap((current) =>
                current.call("provisioner.ready", {
                  placeId: declared.place.placeId,
                }),
              ),
              Effect.catch((cause) =>
                Effect.succeed({
                  ready: false as const,
                  reason: cause.message,
                }),
              ),
            ),
          }
          if (declared.readinessChanges === true)
            provisioner.readinessChanges = Stream.fromPubSub(
              readinessChanged,
            ).pipe(
              Stream.filter((placeId) => placeId === declared.place.placeId),
              Stream.as(undefined),
            )
          if (declared.notSupported !== undefined)
            provisioner.notSupported = declared.notSupported
          if (declared.credential !== undefined)
            provisioner.credential = declared.credential
          const placeId = declared.place.placeId
          if (declared.installedPart === true)
            provisioner.installedPart = ({ packFeed }) =>
              clientFor("its installed part check").pipe(
                Effect.flatMap((current) =>
                  current.call("provisioner.installedPart", {
                    placeId,
                    packFeed,
                  }),
                ),
                Effect.orElseSucceed(() => ({ kind: "unknown" as const })),
              )
          const localBuild = declared.localBuild
          if (localBuild !== undefined)
            provisioner.localBuild = {
              tools: localBuild.tools,
              built: clientFor("its local build check").pipe(
                Effect.flatMap((current) =>
                  current.call("provisioner.built", { placeId }),
                ),
                Effect.orElseSucceed(() => false),
              ),
              toolsUnavailable: clientFor("its build tools check").pipe(
                Effect.flatMap((current) =>
                  current.call("provisioner.toolsUnavailable", { placeId }),
                ),
                Effect.catch((cause) => Effect.succeed(cause.message)),
              ),
              run: ({ toolPath, progress }) =>
                clientFor("its local build").pipe(
                  Effect.flatMap((current) =>
                    current.call(
                      "provisioner.build",
                      { placeId, toolPath },
                      { progress },
                    ),
                  ),
                ),
              remove: clientFor("the removal of its place's files").pipe(
                Effect.flatMap((current) =>
                  current.call("provisioner.remove", { placeId }),
                ),
                Effect.catch((cause) =>
                  Effect.logWarning(
                    `${name} could not take its place's files off this computer.`,
                    cause.message,
                  ),
                ),
                Effect.asVoid,
              ),
            }
          const administrator = declared.administrator
          const administratorSha256 =
            administrator === undefined
              ? undefined
              : read.integrity.files[administrator.module]?.sha256
          if (administrator !== undefined && administratorSha256 !== undefined)
            provisioner.administrator = {
              command: administrator.command,
              module: {
                pluginRoot: read.rootPath,
                path: administrator.module,
                sha256: administratorSha256,
                exportName: administrator.exportName,
              },
              arguments: (input) =>
                clientFor("its administrator arguments").pipe(
                  Effect.flatMap((current) =>
                    current.call("provisioner.administratorArguments", {
                      placeId,
                      ...input,
                    }),
                  ),
                ),
              ...(administrator.busyRefusal === undefined
                ? {}
                : { busyRefusal: administrator.busyRefusal }),
            }
          return provisioner
        })
        const stoppedSince = (since: number) =>
          Effect.gen(function* () {
            const plugin = active.artifact.pluginId
            if (yield* Deferred.isDone(down))
              return `The ${plugin} plugin stopped and did not come back, so this Task's place could not be prepared.`
            const ended = yield* Ref.get(endedAt)
            return Option.isNone(yield* Ref.get(current)) ||
              (ended !== null && ended >= since)
              ? `The ${plugin} plugin's process ended while this Task's place was being prepared; Outer starts the plugin again, so the next call can reach the place.`
              : null
          })
        return {
          driver: admitting,
          idle: made.idle,
          retire: made.retire,
          heldPlaces: made.heldPlaces,
          provisioners,
          stoppedSince,
          stopping: (how: "silent" | "quit") =>
            Ref.get(current).pipe(
              Effect.flatMap((now) =>
                Option.isNone(now)
                  ? Effect.void
                  : now.value.client.call("stopping", { how }),
              ),
              Effect.timeout(STOPPING_NOTICE_BOUND),
              Effect.ignore,
            ),
        }
      })

    const loadAll = lock.withPermits(1)(
      Effect.gen(function* () {
        if (yield* gatewayIsStopping) return
        const active = yield* activeDrivers
        const previous = yield* Ref.get(held)
        const next = new Map<string, HeldDriver>()
        const toRetire: Array<HeldDriver> = []
        for (const entry of active) {
          const providerId = entry.declaration.providerId
          const key = canonicalJson([
            entry.artifact.artifactKey,
            entry.artifact.artifactFingerprint,
            entry.metadata,
          ])
          const before = previous.get(providerId)
          if (before?.key === key) {
            next.set(providerId, before)
            continue
          }
          const scope = yield* Scope.fork(layerScope)
          const opened = yield* openDriver(entry, scope).pipe(Effect.result)
          if (opened._tag === "Failure") {
            yield* Scope.close(scope, Exit.void)
            yield* Effect.logWarning(
              `The place driver of ${entry.artifact.pluginId} was not loaded.`,
              opened.failure instanceof Error
                ? opened.failure.message
                : String(opened.failure),
            )
            if (before !== undefined) next.set(providerId, before)
            continue
          }
          if (before !== undefined) toRetire.push(before)
          next.set(providerId, {
            key,
            pluginId: entry.artifact.pluginId,
            scope,
            ...opened.success,
          })
          yield* Effect.logInfo("A plugin's place driver is loaded.", {
            code: "place_driver_loaded",
            pluginId: entry.artifact.pluginId,
            providerId,
          })
        }
        for (const [providerId, before] of previous)
          if (!next.has(providerId)) toRetire.push(before)
        yield* Ref.set(held, next)
        if (
          previous.size !== next.size ||
          [...next].some(
            ([providerId, entry]) => previous.get(providerId) !== entry,
          )
        )
          yield* PubSub.publish(loadedChanged, undefined)
        for (const old of toRetire) {
          retiring.add(old)
          yield* old.retire.pipe(
            Effect.tap((live) =>
              Effect.logInfo(
                "A replaced or unloaded place driver makes no more spare VMs and dropped its unclaimed ones; its process ends once nothing it holds is in use.",
                {
                  code: "place_driver_retiring",
                  pluginId: old.pluginId,
                  providerId: old.driver.providerId,
                  live,
                },
              ),
            ),
            Effect.andThen(
              PubSub.publish(retiringDrivers, {
                providerId: old.driver.providerId,
                heldPlaces: old.heldPlaces,
                idle: old.idle,
              }),
            ),
            Effect.andThen(old.idle),
            Effect.andThen(Scope.close(old.scope, Exit.void)),
            Effect.andThen(
              Effect.logInfo("A replaced or unloaded place driver closed.", {
                code: "place_driver_retired",
                pluginId: old.pluginId,
                providerId: old.driver.providerId,
              }),
            ),
            Effect.ensuring(Effect.sync(() => retiring.delete(old))),
            Effect.forkIn(layerScope),
          )
        }
      }).pipe(
        Effect.provide(services),
        Effect.catchCause((cause) =>
          Effect.logWarning("Place drivers could not be loaded.", cause),
        ),
      ),
    )

    const closeForStop = Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis
      const closing = yield* Ref.getAndSet(held, new Map())
      const retiringNow = [...retiring]
      retiring.clear()
      const drivers = [...closing.values(), ...retiringNow]
      if (drivers.length === 0) return
      const how =
        (yield* Ref.get(yield* LocalPlacesStopping)) === "quit"
          ? "quit"
          : "silent"
      yield* Effect.forEach(drivers, (entry) => entry.stopping(how), {
        concurrency: "unbounded",
        discard: true,
      })
      const closed = yield* Effect.forEach(
        drivers,
        (entry) => Scope.close(entry.scope, Exit.void),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.timeoutOption(CLOSE_FOR_STOP_BOUND))
      const durationMs = (yield* Clock.currentTimeMillis) - startedAt
      yield* Option.isSome(closed)
        ? Effect.logInfo(
            "The Gateway is stopping, so it closed its place drivers before their plugins' processes end: each ended the setup builds and spare VMs it held.",
            {
              code: "place_drivers_closed_for_stop",
              plugins: drivers.map((entry) => entry.pluginId),
              durationMs,
            },
          )
        : Effect.logWarning(
            `The Gateway is stopping and its place drivers did not all close within ${CLOSE_FOR_STOP_BOUND}, so it stops without them; what they held ends with their plugins' processes.`,
            {
              code: "place_drivers_closed_for_stop",
              plugins: drivers.map((entry) => entry.pluginId),
              durationMs,
            },
          )
    })

    const firstLoaded = yield* Deferred.make<void>()
    const plugins = yield* Effect.serviceOption(LoadedPlugins)
    yield* Effect.gen(function* () {
      const changes = Option.isNone(plugins)
        ? Stream.empty
        : yield* plugins.value.subscribeChanges.pipe(Scope.provide(layerScope))
      yield* loadAll
      yield* Deferred.succeed(firstLoaded, undefined)
      yield* changes.pipe(Stream.runForEach(() => loadAll))
    }).pipe(Effect.forkIn(layerScope))
    const loaded = Deferred.await(firstLoaded).pipe(
      Effect.andThen(Ref.get(held)),
    )

    return PlaceDriverRegistry.of({
      drivers: loaded.pipe(
        Effect.flatMap((entries) =>
          Ref.get(coreDrivers).pipe(
            Effect.map((core) => [
              ...[...entries.values()].map((entry) => entry.driver),
              ...core,
            ]),
          ),
        ),
      ),
      driversForPlace: (placeId) =>
        loaded.pipe(
          Effect.flatMap((entries) =>
            Ref.get(coreDrivers).pipe(
              Effect.map((core) => [
                ...[...entries.values()]
                  .filter((entry) =>
                    entry.provisioners.some(
                      (provisioner) => provisioner.place.placeId === placeId,
                    ),
                  )
                  .map((entry) => entry.driver),
                ...core,
              ]),
            ),
          ),
        ),
      holdCoreDriver: (driver) =>
        Effect.acquireRelease(
          Ref.update(coreDrivers, (current) => [...current, driver]),
          () =>
            Ref.update(coreDrivers, (current) =>
              current.filter((candidate) => candidate !== driver),
            ),
        ),
      standingChanges: Stream.fromPubSub(standingChanged),
      loadedChanges: Stream.fromPubSub(loadedChanged),
      retiring: Stream.fromPubSub(retiringDrivers),
      provisioners: loaded.pipe(
        Effect.map((entries) =>
          [...entries.values()].flatMap((entry) => entry.provisioners),
        ),
      ),
      admitted: admit,
      closeForStop,
      placeStopped: (input) =>
        loaded.pipe(
          Effect.flatMap((entries) => {
            const holding = [...entries.values()].find((entry) =>
              entry.provisioners.some(
                (provisioner) => provisioner.place.placeId === input.placeId,
              ),
            )
            return holding === undefined
              ? Effect.succeed(null)
              : holding.stoppedSince(input.since)
          }),
        ),
    })
  }),
)
