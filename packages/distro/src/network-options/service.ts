import { managedPluginDenial } from "@outer/gate/contracts/managed-policy"
import { noticeComputerStatusChanged } from "#outer/fleet/computer-status"
import type { ComputerPluginSetupEntry } from "@outer/gate/contracts/computer-setup"
import type { AccountPluginSetting } from "@outer/gate/contracts/plugin-folders"
import type { ComputerNetworkAnswer } from "@outer/fleet-computer-provider"
import {
  NETWORK_OPTION_SPOOL_ENV,
  NETWORK_OPTIONS_ENV,
  type NetworkOptionChange,
  type NetworkOptionSettingValue,
  type NetworkOptionState,
  type NetworkOptionsView,
  NetworkOptionsOverrideSchema,
  type NetworkOptionView,
  networkOptionSettingValueFits,
  type PluginNetworkOption,
} from "@outer/gate/contracts/network-option"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import { GatewayFrontDoor, GatewayListeners } from "@outer/gate/http"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  NetworkOptionError,
  type NetworkOptionAddress,
  type NetworkOptionDial,
  type NetworkOptionSession,
  type NetworkOptionStatus,
} from "@outer/services/network-option"
import { PlacesPeerLink } from "#outer/execution-host/places-peer-link"
import { TaskPlaces } from "#outer/execution-host/task-places"
import {
  type ForwardedPortsApi,
  makeForwardedPorts,
} from "#outer/network-options/forwarded-ports"
import {
  makeServedPortExposure,
  type ServedPortExposureApi,
} from "#outer/network-options/served-ports"
import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import {
  Cause,
  Clock,
  Config,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Queue,
  Redacted,
  Ref,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { PeerDial } from "#outer/fleet/peer-dial"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import {
  type ComputerTls,
  makeComputerTls,
} from "#outer/network-options/certificate"
import {
  makeListenEntrances,
  openForwardEntrance,
  servedAddresses,
} from "#outer/network-options/entrances"
import {
  readNetworkOptionSettings,
  type StoredNetworkOptionSettings,
  writeNetworkOptionSettings,
} from "#outer/network-options/settings-repository"
import {
  type NetworkOptionSource,
  NetworkOptionProcessHost,
  networkOptionSources,
  spawnNetworkOptionHelper,
} from "#outer/network-options/sources"
import {
  type ComputerAddress,
  type ComputerAddressFeed,
  ComputerAddresses,
} from "#outer/computers/computer-addresses"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { isLoopbackHostname } from "#outer/computers/network-address"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { managedPluginFacts } from "#outer/plugins/product-plugin-role"
import { createRuntimeEvent } from "#outer/runtime/events"
import { AccountSettingsReader } from "#outer/users/account-files"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { optionDeviceIdentity } from "#outer/network-options/device-identity"

const STATUS_EVERY = Duration.seconds(2)
const STATUS_DEADLINE = Duration.seconds(10)
const FORWARDS_REFRESH = Duration.seconds(10)
const OPEN_DEADLINE = Duration.seconds(60)
const FIRST_RESTART = Duration.seconds(1)
const LAST_RESTART = Duration.seconds(30)
const READY_HELD_FOR = Duration.seconds(60)
const SECRET_NAME = "state"
const UNIX_SOCKET_PATH_BYTES = 103
const SOCKET_NAME_BYTES = 16
const SHORT_SOCKET_PARENT = "/tmp"
const OPTION_DIRECTORY_PREFIX = "outer-net-"

export class NetworkOptionsRefused extends Data.TaggedError(
  "NetworkOptionsRefused",
)<{ readonly message: string }> {}

const refuse = (message: string) => new NetworkOptionsRefused({ message })

type LiveAddress = NetworkOptionAddress & {
  readonly certificateSha256: string | null
}

type Live = {
  readonly state: Exclude<NetworkOptionState, "off">
  readonly message: string | null
  readonly link: string | null
  readonly renewBy: string | null
  readonly addresses: ReadonlyArray<LiveAddress>
  readonly actions: ReadonlyArray<string> | null
}

type Running = {
  readonly session: NetworkOptionSession
  readonly permit: Semaphore.Semaphore
}

type OptionRuntime = {
  readonly source: NetworkOptionSource
  readonly live: Ref.Ref<Live | null>
  readonly wake: Queue.Queue<void>
  readonly running: Ref.Ref<Running | null>
  readonly credential: Ref.Ref<Redacted.Redacted | null>
  readonly accountWants: Ref.Ref<boolean | undefined>
}

type Held = {
  readonly options: ReadonlyMap<string, OptionRuntime>
  readonly stored: Ref.Ref<ReadonlyMap<string, StoredNetworkOptionSettings>>
  readonly tls: ComputerTls
}

type NetworkOptionsApi = {
  readonly held: Deferred.Deferred<Held>
  readonly changed: PubSub.PubSub<void>
  readonly servedPorts: ServedPortExposureApi
  readonly forwardedPorts: ForwardedPortsApi
}

export class NetworkOptions extends Context.Service<
  NetworkOptions,
  NetworkOptionsApi
>()("@outer/distro/NetworkOptions") {}

export const networkOptionsLayer = Layer.effect(
  NetworkOptions,
  Effect.gen(function* () {
    return NetworkOptions.of({
      held: yield* Deferred.make<Held>(),
      changed: yield* PubSub.sliding<void>(1),
      servedPorts: yield* makeServedPortExposure,
      forwardedPorts: yield* makeForwardedPorts,
    })
  }),
)

const decodeOverride = Schema.decodeUnknownEffect(
  Schema.fromJsonString(NetworkOptionsOverrideSchema),
)

const serveTaskPorts = (input: {
  readonly optionId: string
  readonly session: NetworkOptionSession
  readonly ready: ReadyStatus | null
  readonly exposure: ServedPortExposureApi
  readonly permit: Semaphore.Semaphore
}) =>
  Effect.gen(function* () {
    const servePorts = input.session.servePorts
    if (servePorts === undefined || input.ready === null) return
    const wanted = yield* input.exposure.wanted
    if (
      (yield* input.exposure.optionApplied(input.optionId)) ===
      wanted.generation
    )
      return
    const answers = yield* input.permit
      .withPermits(1)(servePorts(wanted.ports))
      .pipe(
        Effect.catch((failure) =>
          Effect.succeed(
            wanted.ports.map((port) => ({
              port: port.port,
              served: false,
              reason: failure.message,
            })),
          ),
        ),
      )
    const encrypted = input.ready.addresses.find((address) =>
      address.url.startsWith("https://"),
    )
    yield* input.exposure.optionServed({
      optionId: input.optionId,
      host:
        encrypted === undefined || !URL.canParse(encrypted.url)
          ? null
          : new URL(encrypted.url).hostname,
      generation: wanted.generation,
      ports: wanted.ports,
      answers,
    })
  })

const forwardHeldPorts = (input: {
  readonly optionId: string
  readonly optionLabel: string
  readonly session: NetworkOptionSession
  readonly ready: ReadyStatus | null
  readonly forwarded: ForwardedPortsApi
  readonly permit: Semaphore.Semaphore
}) =>
  Effect.gen(function* () {
    const forwardPorts = input.session.forwardPorts
    const holds = yield* input.forwarded.optionHolds({
      optionId: input.optionId,
      optionLabel: input.optionLabel,
      hosts:
        forwardPorts === undefined || input.ready === null
          ? []
          : (input.ready.hosts ?? []),
    })
    if (forwardPorts === undefined) return
    const now = yield* Clock.currentTimeMillis
    const applied = holds.applied
    if (applied === undefined && holds.forwards.length === 0) return
    if (
      applied !== undefined &&
      applied.sent === holds.sent &&
      (holds.forwards.length === 0 ||
        now - applied.atMillis < Duration.toMillis(FORWARDS_REFRESH))
    )
      return
    const answers = yield* input.permit
      .withPermits(1)(forwardPorts(holds.forwards))
      .pipe(
        Effect.catch((failure) =>
          Effect.succeed(
            holds.forwards.map((forward) => ({
              host: forward.host,
              port: forward.port,
              listening: false,
              reason: failure.message,
            })),
          ),
        ),
      )
    yield* input.forwarded.optionAnswered({
      optionId: input.optionId,
      sent: holds.sent,
      atMillis: now,
      answers,
    })
  })

const STARTING: Live = {
  state: "starting",
  message: null,
  link: null,
  renewBy: null,
  addresses: [],
  actions: [],
}

function settingsProblem(
  declaration: PluginNetworkOption,
  settings: Readonly<Record<string, NetworkOptionSettingValue>>,
) {
  for (const [key, value] of Object.entries(settings)) {
    const setting = declaration.settings.find(
      (candidate) => candidate.key === key,
    )
    if (setting === undefined)
      return `${declaration.label} has no setting ${key}.`
    if (!networkOptionSettingValueFits(setting, value))
      return setting.type === "select"
        ? `${declaration.label}'s ${setting.label} is one of ${(setting.options ?? []).map((option) => option.value).join(", ")}.`
        : `${declaration.label}'s ${setting.label} takes a ${setting.type === "switch" ? "true or false" : setting.type === "number" ? "number" : "text"} value.`
  }
  return undefined
}

function effectiveSettings(
  declaration: PluginNetworkOption,
  stored: StoredNetworkOptionSettings | undefined,
): Readonly<Record<string, NetworkOptionSettingValue>> {
  return Object.fromEntries(
    declaration.settings.map((setting) => [
      setting.key,
      stored?.settings[setting.key] ?? setting.default,
    ]),
  )
}

function chosenOn(
  declaration: PluginNetworkOption,
  stored: StoredNetworkOptionSettings | undefined,
  accountWants: boolean | undefined,
) {
  return stored?.on ?? accountWants ?? declaration.onByDefault
}

export function networkOptionAccountWants(
  setupComputers: AccountPluginSetting["setupComputers"],
  computerId: string,
) {
  if (setupComputers === undefined) return undefined
  return setupComputers === "every" || setupComputers.includes(computerId)
}

const lockOf = (source: NetworkOptionSource) =>
  Effect.gen(function* () {
    const managed = yield* Effect.serviceOption(ManagedPolicy)
    if (Option.isNone(managed)) return null
    const resolved = yield* managed.value.forGateway
    if (resolved.policy === null) return null
    return (
      managedPluginDenial(
        resolved.policy,
        managedPluginFacts(source.pluginId, source.plugin),
      ) ?? null
    )
  })

function liveOfStatus(
  status: NetworkOptionStatus,
  addresses: ReadonlyArray<LiveAddress>,
  notes: ReadonlyArray<string>,
): Live {
  const actions = status.actions ?? null
  if (status.state === "starting")
    return { ...STARTING, message: status.message ?? null, actions }
  if (status.state === "needs_you")
    return {
      state: "needs_you",
      message: status.message,
      link: status.url,
      renewBy: null,
      addresses: [],
      actions,
    }
  if (status.state === "failed")
    return {
      state: "failed",
      message: status.reason,
      link: null,
      renewBy: null,
      addresses: [],
      actions,
    }
  const said = [...(status.notes ?? []), ...notes]
  return {
    state: "ready",
    message: said.length === 0 ? null : said.join(" "),
    link: null,
    renewBy: status.renewBy ?? null,
    addresses,
    actions,
  }
}

function applicableActions(
  declaration: PluginNetworkOption,
  live: Live | null,
) {
  if (live === null) return []
  const applicable = live.actions
  return (declaration.actions ?? []).filter(
    (action) => applicable === null || applicable.includes(action.id),
  )
}

const ADVERTISED_TRUSTS: ReadonlySet<NetworkOptionAddress["trust"]> = new Set([
  "public-certificate",
  "pinned-certificate",
])

function computerAddressOf(
  optionId: string,
  address: LiveAddress,
): ComputerAddress {
  return {
    url: address.url,
    label: address.label,
    trust: address.trust,
    routeKind: address.routeKind,
    advertised: address.advertised ?? ADVERTISED_TRUSTS.has(address.trust),
    optionId,
    certificateSha256: address.certificateSha256,
  }
}

const withCertificates = (
  tls: ComputerTls,
  addresses: ReadonlyArray<NetworkOptionAddress>,
) =>
  Effect.gen(function* () {
    if (!addresses.some((address) => address.trust === "pinned-certificate"))
      return addresses.map((address) => ({
        ...address,
        certificateSha256: null,
      }))
    const certificate = yield* tls.certificate.pipe(Effect.option)
    return addresses.flatMap((address): ReadonlyArray<LiveAddress> => {
      if (address.trust !== "pinned-certificate")
        return [{ ...address, certificateSha256: null }]
      return Option.isSome(certificate)
        ? [{ ...address, certificateSha256: certificate.value.sha256 }]
        : []
    })
  })

const tlsPortOf = (source: NetworkOptionSource, tls: ComputerTls) =>
  source.declaration.serving === "listen"
    ? tls.port.pipe(
        Effect.map((port) => ({ port, notes: [] })),
        Effect.catch((failure) =>
          Effect.succeed({
            port: null,
            notes: [
              `Outer has no port for encrypted connections: ${failure.message}`,
            ],
          }),
        ),
      )
    : Effect.succeed({ port: null, notes: [] })

const announce = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(NetworkOptions)
  if (Option.isSome(service))
    yield* PubSub.publish(service.value.changed, undefined)
  const bus = yield* Effect.serviceOption(GatewayEventBus)
  if (Option.isNone(bus)) return
  const owner = yield* (yield* SpacePlaceAttachments).hostOwner
  if (owner === null) return
  const computer = yield* (yield* LocalComputerIdentity).current()
  yield* noticeComputerStatusChanged({ plugins: true })
  const publish = bus.value.publishTransient ?? bus.value.publish
  yield* publish(
    createRuntimeEvent({
      personId: owner.contextIdentityId,
      type: RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED,
      source: "network-options",
      properties: { computerId: computer.computerId },
    }),
  )
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(
          "A network option changed but the change was not announced; the Computers page shows it on its next read.",
          cause,
        ),
  ),
)

const optionSpool = Config.String(NETWORK_OPTION_SPOOL_ENV).pipe(
  Config.option,
  Effect.map(Option.filter((value) => value.trim() !== "")),
  Effect.orElseSucceed(() => Option.none<string>()),
)

const joinedAddress = (addresses: ReadonlyArray<LiveAddress>) =>
  (
    addresses.find((address) => address.trust === "public-certificate") ??
    addresses.find((address) => address.trust !== "none") ??
    addresses[0]
  )?.url

function answerOf(label: string, live: Live | null): ComputerNetworkAnswer {
  if (live === null)
    return {
      state: "failed",
      reason: `${label} is off on this computer, so nothing makes it reachable.`,
    }
  if (live.state === "needs_you" && live.link !== null)
    return {
      state: "needs_you",
      url: live.link,
      message: live.message ?? `${label} needs you.`,
    }
  if (live.state === "failed")
    return {
      state: "failed",
      reason: live.message ?? `${label} stopped.`,
    }
  if (live.state === "ready") {
    const address = joinedAddress(live.addresses)
    if (address !== undefined) return { state: "joined", address }
  }
  return live.message === null
    ? { state: "starting" }
    : { state: "starting", message: live.message }
}

const writeAnswer = (runtime: OptionRuntime, live: Live | null) =>
  Effect.gen(function* () {
    const spool = yield* optionSpool
    if (Option.isNone(spool)) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(spool.value, `${runtime.source.pluginId}.json`)
    yield* fs.makeDirectory(spool.value, { recursive: true, mode: 0o700 })
    yield* fs.writeFileString(
      `${file}.partial`,
      `${JSON.stringify(answerOf(runtime.source.declaration.label, live))}\n`,
      { mode: 0o600 },
    )
    yield* fs.rename(`${file}.partial`, file)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A network option's state could not be written for the hosted computer's setup channel.",
            cause,
          ),
    ),
  )

const takeCredential = (runtime: OptionRuntime) =>
  Effect.gen(function* () {
    const spool = yield* optionSpool
    if (Option.isSome(spool)) {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.join(
        spool.value,
        `${runtime.source.pluginId}.credential`,
      )
      const text = yield* fs.readFileString(file).pipe(Effect.option)
      if (Option.isSome(text)) {
        yield* fs.remove(file)
        const value = text.value.trim()
        if (value !== "")
          yield* Ref.set(runtime.credential, Redacted.make(value))
      }
    }
    const held = yield* Ref.get(runtime.credential)
    return held === null ? null : Redacted.value(held)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A network option's first-start credential could not be read or removed, so the option starts without it.",
            cause,
          ).pipe(Effect.as(null)),
    ),
  )

const setLive = (runtime: OptionRuntime, next: Live | null) =>
  Effect.gen(function* () {
    const prior = yield* Ref.getAndSet(runtime.live, next)
    if (JSON.stringify(prior) === JSON.stringify(next)) return
    yield* writeAnswer(runtime, next)
    yield* announce
  })

const secretRef = (pluginId: string) =>
  `network-option.${pluginId}/${SECRET_NAME}`

const secretError = (cause: unknown) =>
  new NetworkOptionError({
    code: "secret",
    message: `This computer's secret store did not answer: ${messageFromUnknown(cause)}`,
  })

const optionSecret = (pluginId: string) =>
  Effect.gen(function* () {
    const store = yield* RuntimeSecretStoreService
    const ref = secretRef(pluginId)
    return {
      read: store.get({ ref }).pipe(
        Effect.map((held) => held?.value ?? null),
        Effect.mapError(secretError),
      ),
      write: (value: string) =>
        (value.trim() === ""
          ? store.remove({ ref })
          : store.set({ ref, value })
        ).pipe(Effect.mapError(secretError)),
    }
  })

const holdsSockets = (directory: string) =>
  Buffer.byteLength(directory) + 1 + SOCKET_NAME_BYTES <= UNIX_SOCKET_PATH_BYTES

const optionDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const made = yield* fs.makeTempDirectoryScoped({
    prefix: OPTION_DIRECTORY_PREFIX,
  })
  return holdsSockets(made)
    ? made
    : yield* fs.makeTempDirectoryScoped({
        directory: SHORT_SOCKET_PARENT,
        prefix: OPTION_DIRECTORY_PREFIX,
      })
})

const spawnHelper = (input: {
  readonly source: NetworkOptionSource
  readonly args: ReadonlyArray<string>
  readonly directory: string
  readonly ended: Deferred.Deferred<string>
}) =>
  Effect.gen(function* () {
    const executable = yield* input.source.helper
    const host = yield* Effect.serviceOption(NetworkOptionProcessHost)
    const spawned = yield* Option.isSome(host)
      ? host.value.spawn(executable, input.args)
      : spawnNetworkOptionHelper({
          executable,
          args: input.args,
          pluginId: input.source.pluginId,
          directory: input.directory,
        })
    yield* spawned.exited.pipe(
      Effect.flatMap((how) =>
        Deferred.succeed(
          input.ended,
          `${input.source.declaration.label}'s helper ${how}.`,
        ),
      ),
      Effect.forkScoped,
    )
  })

function loopbackProxyPort(dial: NetworkOptionDial | undefined) {
  if (dial?.kind !== "http-proxy" || !URL.canParse(dial.url)) return null
  const url = new URL(dial.url)
  if (!isLoopbackHostname(url.hostname)) return null
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
}

const makeProxyHold = Effect.gen(function* () {
  const listeners = yield* GatewayListeners
  const held = yield* Ref.make<{
    readonly port: number
    readonly scope: Scope.Closeable
  } | null>(null)
  const hold = (port: number | null) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(held)
      if ((current?.port ?? null) === port) return
      if (current !== null) yield* Scope.close(current.scope, Exit.void)
      yield* Ref.set(held, null)
      if (port === null) return
      const scope = yield* Scope.make()
      yield* listeners.hold(port).pipe(Scope.provide(scope))
      yield* Ref.set(held, { port, scope })
    })
  yield* Effect.addFinalizer(() => hold(null))
  return hold
})

type SessionEnd = {
  readonly reason: string
  readonly opened: boolean
  readonly reachedReady: boolean
}

type ReadyStatus = Extract<NetworkOptionStatus, { readonly state: "ready" }>

type HeldReady = {
  readonly ready: ReadyStatus
  readonly readyAt: number
  readonly holding: boolean
}

const statusText = (status: NetworkOptionStatus) => {
  if (status.state === "failed") return status.reason
  if (status.state === "ready") return "ready"
  return status.message ?? status.state
}

const readyOfRound = (input: {
  readonly optionId: string
  readonly held: Ref.Ref<HeldReady | null>
  readonly status: NetworkOptionStatus
}) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const prior = yield* Ref.get(input.held)
    const told = (message: string) =>
      Effect.logInfo(message).pipe(
        Effect.annotateLogs({
          event: "network_option.ready_held",
          optionId: input.optionId,
        }),
      )
    if (input.status.state === "ready") {
      yield* Ref.set(input.held, {
        ready: input.status,
        readyAt: now,
        holding: false,
      })
      if (prior?.holding === true)
        yield* told(`Network option ${input.optionId} is ready again.`)
      return input.status
    }
    if (prior === null) return null
    if (
      input.status.state !== "failed" &&
      now - prior.readyAt < Duration.toMillis(READY_HELD_FOR)
    ) {
      if (!prior.holding) {
        yield* Ref.set(input.held, { ...prior, holding: true })
        yield* told(
          `Network option ${input.optionId} is not ready (${statusText(input.status)}); it keeps its addresses and carries this computer's connections to other computers for up to ${Duration.format(READY_HELD_FOR)}.`,
        )
      }
      return prior.ready
    }
    yield* Ref.set(input.held, null)
    yield* Effect.logWarning(
      `Network option ${input.optionId} is not ready (${statusText(input.status)}); its addresses and its connections to other computers stop until it is ready again.`,
    ).pipe(
      Effect.annotateLogs({
        event: "network_option.ready_held",
        optionId: input.optionId,
      }),
    )
    return null
  })

const runSession = (
  runtime: OptionRuntime,
  stored: Held["stored"],
  tls: ComputerTls,
  feed: ComputerAddressFeed,
) =>
  Effect.gen(function* () {
    const { source } = runtime
    const optionId = source.pluginId
    const holdPriorUntil =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(OPEN_DEADLINE)
    const holdsPrior = yield* Ref.make(true)
    const readyHeld = yield* Ref.make<HeldReady | null>(null)
    const main = yield* (yield* GatewayFrontDoor).main
    const computer = yield* (yield* LocalComputerIdentity).named()
    const directory = yield* optionDirectory
    const forward =
      source.declaration.serving === "forward"
        ? yield* openForwardEntrance({ optionId, directory })
        : null
    const entrances = yield* makeListenEntrances(optionId, tls.certificate)
    const tlsPort = yield* tlsPortOf(source, tls)
    const peerDial = yield* PeerDial
    yield* Effect.addFinalizer(() => peerDial.setOptionDial(optionId, null))
    const exposure = (yield* NetworkOptions).servedPorts
    yield* Effect.addFinalizer(() => exposure.optionGone(optionId))
    const forwarded = (yield* NetworkOptions).forwardedPorts
    yield* Effect.addFinalizer(() => forwarded.optionGone(optionId))
    const holdProxy = yield* makeProxyHold
    const helperEnded = yield* Deferred.make<string>()
    const secret = yield* optionSecret(optionId)
    const deviceIdentity = yield* optionDeviceIdentity(optionId)
    const settings = effectiveSettings(
      source.declaration,
      (yield* Ref.get(stored)).get(optionId),
    )
    const reachedReady = yield* Ref.make(false)
    const credential = yield* takeCredential(runtime)
    const opened = yield* source.option
      .open({
        computer: {
          computerId: computer.computerId,
          displayName: computer.name,
        },
        settings,
        gateway: {
          mainHost: main.host,
          mainPort: main.port,
          tlsPort: tlsPort.port,
        },
        forward,
        credential,
        directory,
        spawn: (args) =>
          spawnHelper({ source, args, directory, ended: helperEnded }),
        secretRead: secret.read,
        secretWrite: secret.write,
        deviceIdentityLocation: deviceIdentity.location,
        deviceIdentityRead: deviceIdentity.read,
        deviceIdentityWrite: deviceIdentity.write,
      })
      .pipe(
        Effect.timeoutOrElse({
          duration: OPEN_DEADLINE,
          orElse: () =>
            Effect.fail(
              new NetworkOptionError({
                code: "transport",
                message: `${source.declaration.label} did not open within ${Duration.format(OPEN_DEADLINE)}.`,
              }),
            ),
        }),
        Effect.result,
      )
    if (opened._tag === "Failure")
      return {
        reason: opened.failure.message,
        opened: false,
        reachedReady: false,
      } satisfies SessionEnd
    const session = opened.success
    const permit = yield* Semaphore.make(1)
    yield* Effect.acquireRelease(
      Ref.set(runtime.running, { session, permit }),
      () => Ref.set(runtime.running, null),
    )
    const round = Effect.gen(function* () {
      const locked = yield* lockOf(source)
      if (locked !== null) return Option.some(locked)
      const status = yield* permit
        .withPermits(1)(session.status)
        .pipe(
          Effect.timeoutOrElse({
            duration: STATUS_DEADLINE,
            orElse: () =>
              Effect.fail(
                new NetworkOptionError({
                  code: "transport",
                  message: `${source.declaration.label} did not say where it stands within ${Duration.format(STATUS_DEADLINE)}.`,
                }),
              ),
          }),
          Effect.result,
        )
      if (status._tag === "Failure") return Option.some(status.failure.message)
      const ready = yield* readyOfRound({
        optionId,
        held: readyHeld,
        status: status.success,
      })
      const outcome = yield* entrances.reconcile(ready?.listen ?? [])
      yield* exposure.lanHosts({
        optionId,
        hosts:
          ready === null
            ? []
            : ready.listen
                .filter((listen) => !listen.tls)
                .map((listen) => listen.hostname),
      })
      if (source.declaration.serving === "forward")
        yield* serveTaskPorts({ optionId, session, ready, exposure, permit })
      yield* forwardHeldPorts({
        optionId,
        optionLabel: source.declaration.label,
        session,
        ready,
        forwarded,
        permit,
      })
      const addresses =
        ready === null
          ? []
          : yield* withCertificates(
              tls,
              servedAddresses({
                listen: ready.listen,
                addresses: ready.addresses,
                served: outcome.served,
              }),
            )
      const keepsPrior =
        status.success.state === "starting" &&
        (yield* Ref.get(holdsPrior)) &&
        (yield* Clock.currentTimeMillis) < holdPriorUntil
      if (!keepsPrior) {
        yield* Ref.set(holdsPrior, false)
        yield* feed.set(
          addresses.map((address) => computerAddressOf(optionId, address)),
        )
      }
      yield* holdProxy(loopbackProxyPort(ready?.dial))
      yield* peerDial.setOptionDial(optionId, ready?.dial ?? null)
      if (status.success.state === "ready") {
        yield* Ref.set(reachedReady, true)
        yield* Ref.set(runtime.credential, null)
      }
      yield* setLive(
        runtime,
        liveOfStatus(status.success, addresses, [
          ...tlsPort.notes,
          ...outcome.notes,
        ]),
      )
      return Option.none<string>()
    })
    const polled = Effect.gen(function* () {
      for (;;) {
        const ended = yield* round
        if (Option.isSome(ended)) return ended.value
        yield* Effect.sleep(STATUS_EVERY)
      }
    })
    const reason = yield* polled.pipe(
      Effect.raceFirst(Deferred.await(helperEnded)),
    )
    return {
      reason,
      opened: true,
      reachedReady: yield* Ref.get(reachedReady),
    } satisfies SessionEnd
  })

const desired = (runtime: OptionRuntime, stored: Held["stored"]) =>
  Effect.gen(function* () {
    const locked = yield* lockOf(runtime.source)
    const choice = chosenOn(
      runtime.source.declaration,
      (yield* Ref.get(stored)).get(runtime.source.pluginId),
      yield* Ref.get(runtime.accountWants),
    )
    return choice && locked === null
  })

const superviseOption = (
  runtime: OptionRuntime,
  stored: Held["stored"],
  tls: ComputerTls,
) =>
  Effect.gen(function* () {
    let wait = FIRST_RESTART
    const woken = Queue.take(runtime.wake)
    const feed = yield* (yield* ComputerAddresses).feed
    for (;;) {
      if (!(yield* desired(runtime, stored))) {
        yield* feed.set([])
        yield* setLive(runtime, null)
        yield* woken.pipe(Effect.timeoutOption(Duration.seconds(5)))
        continue
      }
      yield* setLive(runtime, STARTING)
      const ended = yield* Effect.scoped(
        runSession(runtime, stored, tls, feed),
      ).pipe(
        Effect.map(Option.some),
        Effect.raceFirst(woken.pipe(Effect.as(Option.none<SessionEnd>()))),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed(
                Option.some<SessionEnd>({
                  reason: messageFromUnknown(cause),
                  opened: false,
                  reachedReady: false,
                }),
              ),
        ),
      )
      if (Option.isNone(ended)) {
        wait = FIRST_RESTART
        continue
      }
      yield* feed.set([])
      if (ended.value.reachedReady) wait = FIRST_RESTART
      const label = runtime.source.declaration.label
      if (!(yield* desired(runtime, stored))) continue
      yield* Effect.logWarning(
        `Network option ${runtime.source.pluginId} ended: ${ended.value.reason} It starts again in ${Duration.format(wait)}.`,
      )
      yield* setLive(
        runtime,
        ended.value.opened
          ? {
              ...STARTING,
              message: `${ended.value.reason} ${label} starts again.`,
            }
          : {
              state: "failed",
              message: ended.value.reason,
              link: null,
              renewBy: null,
              addresses: [],
              actions: [],
            },
      )
      yield* woken.pipe(Effect.timeoutOption(wait))
      wait = Duration.min(Duration.times(wait, 2), LAST_RESTART)
    }
  })

const applyOverride = (input: {
  readonly options: ReadonlyMap<string, OptionRuntime>
  readonly stored: Held["stored"]
}) =>
  Effect.gen(function* () {
    const text = yield* Config.String(NETWORK_OPTIONS_ENV).pipe(
      Config.option,
      Effect.orElseSucceed(() => Option.none<string>()),
    )
    if (Option.isNone(text) || text.value.trim() === "") return
    const override = yield* decodeOverride(text.value).pipe(Effect.option)
    if (Option.isNone(override)) {
      yield* Effect.logError(
        `${NETWORK_OPTIONS_ENV} is not a JSON object of option ids, each with on and settings; it was not applied.`,
      )
      return
    }
    const database = yield* SqliteGatewayDatabase
    for (const [optionId, entry] of Object.entries(override.value)) {
      const runtime = input.options.get(optionId)
      if (runtime === undefined) {
        yield* Effect.logWarning(
          `${NETWORK_OPTIONS_ENV} names ${optionId}, which is not a network option of this build.`,
        )
        continue
      }
      const problem = settingsProblem(
        runtime.source.declaration,
        entry.settings ?? {},
      )
      if (problem !== undefined) {
        yield* Effect.logWarning(
          `${NETWORK_OPTIONS_ENV} for ${optionId} was not applied: ${problem}`,
        )
        continue
      }
      const next = yield* writeNetworkOptionSettings(database, optionId, entry)
      yield* Ref.update(input.stored, (held) =>
        new Map(held).set(optionId, next),
      )
    }
  })

const ACCOUNT_FOLDER_HEAD_TABLES = ["outer_space_folder_heads"]

const refreshAccountWants = (input: {
  readonly options: ReadonlyMap<string, OptionRuntime>
  readonly stored: Held["stored"]
}) =>
  Effect.gen(function* () {
    const reader = yield* Effect.serviceOption(AccountSettingsReader)
    if (Option.isNone(reader)) return
    const owner = yield* (yield* SpacePlaceAttachments).hostOwner
    if (owner === null) return
    const settings = yield* reader.value.settingsFor(owner.contextIdentityId)
    const computer = yield* (yield* LocalComputerIdentity).current()
    let changed = false
    for (const runtime of input.options.values()) {
      const pluginId = runtime.source.pluginId
      const wants = networkOptionAccountWants(
        settings?.plugins?.[pluginId]?.setupComputers,
        computer.computerId,
      )
      if ((yield* Ref.getAndSet(runtime.accountWants, wants)) === wants)
        continue
      changed = true
      if (((yield* Ref.get(input.stored)).get(pluginId)?.on ?? null) === null)
        yield* Queue.offer(runtime.wake, undefined)
    }
    if (changed) yield* announce
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "Whether the person wants this computer's network options on every computer was not read; it is read again on the next change to their account.",
            cause,
          ),
    ),
  )

const followAccountChoices = (input: {
  readonly options: ReadonlyMap<string, OptionRuntime>
  readonly stored: Held["stored"]
  readonly database: SqliteGatewayDatabaseService
}) =>
  Effect.gen(function* () {
    if (input.options.size === 0) return
    const heads = yield* watchTableWrites(
      input.database,
      ACCOUNT_FOLDER_HEAD_TABLES,
    )
    yield* refreshAccountWants(input).pipe(
      Effect.andThen(
        heads
          .wait(NO_DUE_TIME)
          .pipe(Effect.andThen(refreshAccountWants(input)), Effect.forever),
      ),
      Effect.forkScoped,
    )
  })

const setupEntryOf = (view: NetworkOptionView): ComputerPluginSetupEntry => {
  const pluginId = view.optionId
  const said = (message: string | null) =>
    message === null || message.trim() === "" ? {} : { message }
  if (view.locked !== null)
    return { pluginId, state: "not_supported", ...said(view.locked) }
  if (view.state === "off") return { pluginId, state: "not_set_up" }
  if (view.state === "starting") return { pluginId, state: "setting_up" }
  if (view.state === "needs_you" || view.state === "failed")
    return { pluginId, state: view.state, ...said(view.message) }
  const urls = view.addresses.map((address) => address.url)
  return {
    pluginId,
    state: "ready",
    ...said(
      urls.length === 0
        ? null
        : `Your devices reach Outer at ${urls.join(" and ")}.`,
    ),
  }
}

export const networkOptionSetupEntries = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(NetworkOptions)
  if (Option.isNone(service) || !(yield* Deferred.isDone(service.value.held)))
    return []
  const held = yield* Deferred.await(service.value.held)
  return yield* Effect.forEach([...held.options.values()], (runtime) =>
    viewOf(runtime, held).pipe(Effect.map(setupEntryOf)),
  )
})

export const networkOptionsChanges = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(NetworkOptions)
  return Option.map(service, (options) => options.changed)
})

export const startNetworkOptions = Effect.gen(function* () {
  const service = yield* NetworkOptions
  const places = yield* Effect.serviceOption(TaskPlaces)
  if (Option.isSome(places)) {
    yield* places.value.exposePortsWith(service.servedPorts)
    const link = yield* Effect.serviceOption(PlacesPeerLink)
    if (Option.isSome(link))
      yield* places.value.dialPeerPortsWith(link.value.dialPort)
  }
  const distribution = yield* Effect.serviceOption(ProductDistributionService)
  const sources = yield* networkOptionSources({
    plugins: Option.isSome(distribution) ? distribution.value.plugins : [],
  })
  const database = yield* SqliteGatewayDatabase
  const stored = yield* Ref.make<
    ReadonlyMap<string, StoredNetworkOptionSettings>
  >(yield* readNetworkOptionSettings(database))
  const options = new Map<string, OptionRuntime>()
  for (const source of sources)
    options.set(source.pluginId, {
      source,
      live: yield* Ref.make<Live | null>(null),
      wake: yield* Queue.sliding<void>(1),
      running: yield* Ref.make<Running | null>(null),
      credential: yield* Ref.make<Redacted.Redacted | null>(null),
      accountWants: yield* Ref.make<boolean | undefined>(undefined),
    })
  yield* applyOverride({ options, stored })
  yield* followAccountChoices({ options, stored, database })
  for (const runtime of options.values())
    yield* writeAnswer(
      runtime,
      (yield* desired(runtime, stored)) ? STARTING : null,
    )
  const tls = yield* makeComputerTls
  yield* Deferred.succeed(service.held, { options, stored, tls })
  for (const runtime of options.values())
    yield* Effect.scoped(superviseOption(runtime, stored, tls)).pipe(
      Effect.forkScoped,
    )
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logError(
          "This computer's network options could not start; it is reached only on this computer until the Gateway starts again.",
          cause,
        ),
  ),
)

const thisComputer = (input: {
  readonly personId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    const computer = yield* (yield* LocalComputerIdentity).named()
    if (input.computerId !== computer.computerId) {
      const pairs = yield* OuterComputerPairingRepository
      const pair = (yield* pairs.listActivePairedComputers({
        personId: input.personId,
      })).find((candidate) => candidate.peer.computerId === input.computerId)
      return yield* refuse(
        pair === undefined
          ? "That computer is not one of your computers."
          : `${pair.peer.displayName}'s network options are read and changed on ${pair.peer.displayName} itself.`,
      )
    }
    const owner = yield* (yield* SpacePlaceAttachments).hostOwner
    if (owner?.contextIdentityId !== input.personId)
      return yield* refuse(
        "Only the person whose computer this is can see its network options.",
      )
    return computer
  })

const viewOf = (runtime: OptionRuntime, held: Held) =>
  Effect.gen(function* () {
    const { declaration } = runtime.source
    const stored = (yield* Ref.get(held.stored)).get(runtime.source.pluginId)
    const locked = yield* lockOf(runtime.source)
    const on =
      chosenOn(declaration, stored, yield* Ref.get(runtime.accountWants)) &&
      locked === null
    const live = on ? yield* Ref.get(runtime.live) : null
    const settings = effectiveSettings(declaration, stored)
    return {
      optionId: runtime.source.pluginId,
      label: declaration.label,
      summary: declaration.summary,
      on,
      locked,
      state: live?.state ?? (on ? "starting" : "off"),
      message: live?.message ?? null,
      link: live?.link ?? null,
      renewBy: live?.renewBy ?? null,
      addresses: (live?.addresses ?? []).map((address) => ({
        url: address.url,
        label: address.label,
        encrypted: address.trust !== "none",
        certificateSha256: address.certificateSha256,
      })),
      settings: declaration.settings.map((setting) => ({
        ...setting,
        value: settings[setting.key] ?? setting.default,
      })),
      actions: applicableActions(declaration, live),
    } satisfies NetworkOptionView
  })

const settingsInPlace = (input: {
  readonly running: Running | null
  readonly prior: Readonly<Record<string, NetworkOptionSettingValue>>
  readonly settings: Readonly<Record<string, NetworkOptionSettingValue>>
}) =>
  Effect.gen(function* () {
    if (JSON.stringify(input.prior) === JSON.stringify(input.settings))
      return "applied" as const
    const apply = input.running?.session.applySettings
    if (input.running === null || apply === undefined) return "reopen" as const
    return yield* input.running.permit
      .withPermits(1)(apply(input.settings))
      .pipe(
        Effect.catch((failure) =>
          Effect.logWarning(
            `A network option did not take changed settings while it runs, so it opens again with them: ${failure.message}`,
          ).pipe(Effect.as("reopen" as const)),
        ),
      )
  })

const SETTLE_EVERY = Duration.millis(200)
const SETTLE_WITHIN = Duration.seconds(15)

export const networkOptionsSettled = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(NetworkOptions)
  if (Option.isNone(service)) return
  yield* Effect.gen(function* () {
    const held = yield* Deferred.await(service.value.held)
    const settled = Effect.gen(function* () {
      for (const runtime of held.options.values()) {
        if (!(yield* desired(runtime, held.stored))) continue
        const live = yield* Ref.get(runtime.live)
        if (live === null || live.state === "starting") return false
      }
      return true
    })
    while (!(yield* settled)) yield* Effect.sleep(SETTLE_EVERY)
  }).pipe(Effect.timeoutOption(SETTLE_WITHIN))
})

export const heldComputerTls = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(NetworkOptions)
  if (Option.isNone(service) || !(yield* Deferred.isDone(service.value.held)))
    return Option.none<ComputerTls>()
  return Option.some((yield* Deferred.await(service.value.held)).tls)
})

const heldOptions = Effect.gen(function* () {
  const held = yield* Deferred.await((yield* NetworkOptions).held).pipe(
    Effect.timeoutOption(Duration.seconds(30)),
  )
  if (Option.isNone(held))
    return yield* refuse("This computer's network options have not started.")
  return held.value
})

const viewOfThisComputer = (
  computer: { readonly computerId: string; readonly name: string },
  held: Held,
) =>
  Effect.gen(function* () {
    return {
      computer: { computerId: computer.computerId, name: computer.name },
      options: yield* Effect.forEach([...held.options.values()], (runtime) =>
        viewOf(runtime, held),
      ),
    } satisfies NetworkOptionsView
  })

export function networkOptionsView(input: {
  readonly personId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const computer = yield* thisComputer(input)
    return yield* viewOfThisComputer(computer, yield* heldOptions)
  })
}

export function changeNetworkOption(input: {
  readonly personId: string
  readonly computerId: string
  readonly optionId: string
  readonly change: NetworkOptionChange
}) {
  return Effect.gen(function* () {
    const computer = yield* thisComputer(input)
    const held = yield* heldOptions
    const runtime = held.options.get(input.optionId)
    if (runtime === undefined)
      return yield* refuse(
        `This computer has no network option ${input.optionId}.`,
      )
    const { declaration } = runtime.source
    const locked = yield* lockOf(runtime.source)
    if (input.change.on === true && locked !== null)
      return yield* refuse(locked)
    const problem = settingsProblem(declaration, input.change.settings ?? {})
    if (problem !== undefined) return yield* refuse(problem)
    if (input.change.action !== undefined) {
      const action = (declaration.actions ?? []).find(
        (candidate) => candidate.id === input.change.action,
      )
      if (action === undefined)
        return yield* refuse(
          `${declaration.label} has no action ${input.change.action}.`,
        )
      const running = yield* Ref.get(runtime.running)
      if (running === null)
        return yield* refuse(`Turn ${declaration.label} on first.`)
      if (
        !applicableActions(declaration, yield* Ref.get(runtime.live)).some(
          (candidate) => candidate.id === action.id,
        )
      )
        return yield* refuse(
          `${action.label} does not apply to ${declaration.label} right now.`,
        )
      yield* running.permit
        .withPermits(1)(running.session.act(input.change.action))
        .pipe(Effect.mapError((failure) => refuse(failure.message)))
    }
    if (input.change.on !== undefined || input.change.settings !== undefined) {
      const prior = effectiveSettings(
        declaration,
        (yield* Ref.get(held.stored)).get(input.optionId),
      )
      const next = yield* writeNetworkOptionSettings(
        yield* SqliteGatewayDatabase,
        input.optionId,
        { on: input.change.on, settings: input.change.settings },
      )
      yield* Ref.update(held.stored, (stored) =>
        new Map(stored).set(input.optionId, next),
      )
      const settings = effectiveSettings(declaration, next)
      const outcome =
        input.change.on === undefined
          ? yield* settingsInPlace({
              running: yield* Ref.get(runtime.running),
              prior,
              settings,
            })
          : "reopen"
      if (outcome === "reopen") yield* Queue.offer(runtime.wake, undefined)
      yield* announce
    }
    return yield* viewOfThisComputer(computer, held)
  })
}
