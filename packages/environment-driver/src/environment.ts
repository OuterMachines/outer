import { endRecordedLeftovers } from "#environment-driver/leftovers"
import { loadavg } from "node:os"
import type { EnvironmentDriverExtensions } from "#environment-driver/extensions"
import type { DevicePairingKind } from "@outer/gate/contracts/device-pairing"
import { verifyRetainedEffect } from "#environment-driver/verification"
import { pluginModelAdapter } from "#environment-driver/plugin-model-adapters"
import { commandToModelLatency } from "#environment-driver/latency"
import { GATEWAY_API_OPERATION_INVENTORY } from "@outer/gate/contracts/gateway-api-operation-inventory"
import {
  selectApiResult,
  selectJson,
  requestComponents,
} from "#environment-driver/selection"
import { BunHttpServer } from "@effect/platform-bun"
import {
  ApiConnectionSchema,
  ApiCredentialSchema,
  ApiClientError,
  apiInventory,
  describeApiOperation,
} from "@outer/api-client"
import { inspectionJson } from "@outer/api-client/inspector/transport"
import { loginFiles, writeLogin } from "@outer/api-client/profiles"
import { invokeAsPerson } from "#environment-driver/cli-person"
import { portableSnapshot } from "@outer/api-client/inspector/capture"
import { makeAttachments } from "#environment-driver/attachments"
import { makeSockets, personRuntimeSocket } from "#environment-driver/sockets"
import { makePairedApp } from "#environment-driver/paired-apps"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  TaskInspectionSchema,
  TaskInspectionHistorySchema,
  TaskInspectionEntrySchema,
  TaskInspectionArtifactSchema,
  type TaskInspection,
} from "@outer/gate/contracts/task-inspection"
import { readGatewayPointer } from "@outer/gate/substrate"
import {
  matchesConversation,
  serveScriptedModel,
} from "#environment-driver/model-server"
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import { HttpClient, HttpServer } from "effect/http"
import {
  DriverError,
  driverError,
  GatewayBuildSchema,
  InspectionInputSchema,
  OperationSchemas,
  StartSchema,
  type DriverCommand,
  type DriverLaunch,
} from "#environment-driver/contracts"
import { asJson } from "#environment-driver/json"
import {
  makeObservations,
  observationTime,
  redactObservation,
  redactObservedText,
  redactText,
  verifyFile,
} from "#environment-driver/observations"
import { nextTaskRequest, replyActions } from "#environment-driver/model-reply"
import {
  spawnDriverChild,
  terminateChild,
  waitForExit,
} from "#environment-driver/processes"
import { makeRexServer } from "#environment-driver/rex-server"
import { makeOuterCli } from "#environment-driver/outer-cli"
import {
  LOCAL_PLACES_SOCKET_NAME,
  localPlacesFolderCandidates,
} from "@outer/services/host-process"
import { makePlaceRunners } from "#environment-driver/place-runner"
import {
  SCRIPTED_GATEWAY_HEADER,
  SCRIPTED_TASK_HEADER,
} from "#environment-driver/model-server"
import {
  makeGatewayClockBridge,
  makeOffsetClock,
  type OffsetClockController,
} from "#environment-driver/clock"
import {
  makeModelChaosProxy,
  type ModelChaosProxy,
} from "#environment-driver/chaos"
import { makeLinkRelay } from "#environment-driver/link"
import {
  computerCertificateSecretFiles,
  forgetComputerCertificate,
} from "#environment-driver/certificate"
import {
  copyStoreBeforeUpdate,
  dropStoreCopyAfterUpdate,
  putStoreBackAfterUpdate,
  removeStore,
} from "#environment-driver/update-store"
import {
  emptyUpdateSpool,
  type HostedUpdates,
  hostedUpdatesWithNoRelease,
  keepRequested,
  updateSpoolOf,
} from "#environment-driver/hosted-update"
import {
  makeProcessControl,
  type ProcessReadFailed,
} from "#environment-driver/process-control"
import {
  awaitBackupTakenAfter,
  backupFolder,
  backupSchedule,
  copyGatewayDisk,
  restoredGatewayRoot,
  runRestoreCommand,
  setAsideLostDisk,
} from "#environment-driver/restore-backup"
import { listModelRequests } from "#environment-driver/model-request-list"
import {
  askedByTask,
  belongsToTaskFolder,
  GATEWAY_TASK_FOLDER_DEADLINE,
  type GatewayTaskFolderReader,
  readModelRequests,
  requestLineage,
  selectsModelRequests,
} from "#environment-driver/model-requests"
import { exportSpans, makeSpanReceiver } from "#environment-driver/spans"
import { makeTimings } from "#environment-driver/timing"
import { requestJson } from "#environment-driver/transport"
import { readGatewayPath } from "#environment-driver/gateway-read"
import {
  pairedAppReach,
  requestAtAddress,
} from "#environment-driver/address-request"
import { browse } from "#environment-driver/browse"
import { invokeOwnedGatewayOperation } from "#environment-driver/owned-api"
import {
  issueSecureRouteAuthority,
  serveSecureRoute,
  serveSites,
} from "#environment-driver/secure-route"
import { githubStandinRefs } from "#environment-driver/github-site"
import {
  SCRIPTED_TAILNET_DOMAIN,
  type ScriptedTailnet,
  serveScriptedTailnet,
} from "#environment-driver/tailnet"
import { CLIENT_CONNECTION_SCHEMA_VERSION } from "@outer/api-client/contracts"
import * as Crypto from "@outer/utils/crypto"
import * as NetAddress from "effect/net/NetAddress"

const FIRST_PERSON = "first"
const APP_OPERATIONS: ReadonlyArray<string> = [
  "api.invoke",
  "api.get",
  "socket.open",
  "socket.close",
  "socket.status",
  "socket.command",
  "socket.upload",
  "wait",
]
const PERSON_OPERATIONS: ReadonlyArray<string> = [
  ...APP_OPERATIONS,
  "inspect",
  "inspect.attach",
  "inspect.detach",
  "inspect.status",
  "env.outer",
]
const PAIR_APP_RETRY_INTERVAL = "7 seconds"
const PAIR_APP_DEADLINE_MS = 60_000
const DESKTOP_CALL_TIMEOUT_MS = 6_000
const ClientPairingSchema = Schema.Struct({
  data: Schema.Struct({ code: Schema.String }),
})
const LOG_TAIL_CHARACTERS = 65_536
const LOG_WAIT_ENTRIES = 16
const DEADLINE_OUTPUT_CHARACTERS = 4_000
const NETWORK_OPTION_ID = "network"
const PROFILE_WRITE_GRACE = "2 minutes"
const QUIT_EXIT_WAIT = "30 seconds"

const placesSocketOf = (gatewayRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    for (const folder of yield* localPlacesFolderCandidates(gatewayRoot)) {
      const socket = `${folder}/${LOCAL_PLACES_SOCKET_NAME}`
      if (yield* fs.exists(socket).pipe(Effect.orElseSucceed(() => false)))
        return yield* fs
          .realPath(socket)
          .pipe(Effect.orElseSucceed(() => socket))
    }
    return null
  })

type NetworkOptionsInput = (typeof StartSchema.Type)["networkOptions"]
type NetworkOptionsOverride = Exclude<NetworkOptionsInput, boolean | undefined>

function networkOptionOn(input: NetworkOptionsInput) {
  if (input === undefined || input === false) return false
  if (input === true) return true
  const network = input[NETWORK_OPTION_ID]
  return network !== undefined && network.on !== false
}

function networkOptionsOverride(
  input: NetworkOptionsInput,
  ports: {
    readonly port: number
    readonly tlsPort: number
    readonly advertise: string
  },
): NetworkOptionsOverride {
  const named: NetworkOptionsOverride =
    input === undefined || input === false
      ? { [NETWORK_OPTION_ID]: { on: false } }
      : input === true
        ? { [NETWORK_OPTION_ID]: {} }
        : { [NETWORK_OPTION_ID]: { on: false }, ...input }
  const network = named[NETWORK_OPTION_ID]
  const { advertise, ...listened } = ports
  const settings = advertise === "" ? listened : { ...listened, advertise }
  return {
    ...named,
    [NETWORK_OPTION_ID]: {
      ...network,
      settings: { ...settings, ...network?.settings },
    },
  }
}
const UNIX_SOCKET_PATH_LIMIT = 103
const LATENCY_WORKER_READS = 4
const LATENCY_WORKER_PAUSE = "500 millis"
const API_WAIT_FIRST_PAUSE_MS = 100
const API_WAIT_LONGEST_PAUSE_MS = 1_000

const apiWaitPause = (pausesTaken: number) =>
  `${Math.min(API_WAIT_FIRST_PAUSE_MS * 2 ** pausesTaken, API_WAIT_LONGEST_PAUSE_MS)} millis` as const

const hostProcessIdsOf = (snapshot: TaskInspection) =>
  new Set(
    snapshot.place.instances.flatMap((instance) =>
      instance.processes.flatMap((process) =>
        "processId" in process ? [process.processId] : [],
      ),
    ),
  )

const descendantPids = (
  processes: ReadonlyArray<{
    readonly pid: number
    readonly parentPid: number
  }>,
  root: number,
) => {
  const found = new Set<number>()
  let frontier = new Set([root])
  while (frontier.size > 0) {
    const next = new Set<number>()
    for (const process of processes)
      if (frontier.has(process.parentPid) && !found.has(process.pid)) {
        found.add(process.pid)
        next.add(process.pid)
      }
    frontier = next
  }
  return found
}

const GATEWAY_REFUSAL_PREFIX = "[runtime-executable]"
const GATEWAY_LOG_ENTRY_START =
  /^(?:(?:DEBUG|INFO |WARN |ERROR) \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})? |\[runtime-executable\]|\{")/
const LoginSchema = Schema.Struct({
  data: Schema.Struct({
    token: Schema.String,
    user: Schema.Struct({
      id: Schema.String,
      contextIdentity: ContextIdentityRefSchema,
    }),
  }),
})

const freePort = Effect.scoped(
  Effect.gen(function* () {
    const context = yield* Layer.build(
      BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
    )
    const address = Context.get(context, HttpServer.HttpServer).address
    if (!NetAddress.isInetAddress(address))
      return yield* driverError(
        "unavailable",
        "Could not select a loopback port.",
      )
    return address.port
  }),
)

type ServedSites = {
  readonly issued: Effect.Success<ReturnType<typeof issueSecureRouteAuthority>>
  readonly certificateAuthorityFile: string
  readonly sites: Effect.Success<ReturnType<typeof serveSites>> | undefined
}

type SharedEnvironment = {
  readonly environmentId: string
  readonly served: ServedSites | undefined
  readonly model: Effect.Success<ReturnType<typeof serveScriptedModel>>
  readonly modelChaos: ModelChaosProxy
  readonly modelClock: OffsetClockController
  readonly tailnet: ScriptedTailnet | undefined
  readonly observations: Effect.Success<ReturnType<typeof makeObservations>>
  readonly secrets: string[]
  readonly nonModelSecrets: string[]
  readonly taskFolderReaders: Array<GatewayTaskFolderReader>
}

type GatewayInitialization = {
  readonly name: string
  readonly shared: SharedEnvironment
  readonly machineId: string | undefined
  readonly restoreFrom?: string
  readonly copyOf?: { readonly wrap: string; readonly from: string }
  readonly webSignIn?: { readonly userId: string; readonly password: string }
  readonly bootstrap: (input: {
    readonly origin: string
    readonly bootstrapSecret: string
    readonly password: string
  }) => Effect.Effect<
    { readonly status: number; readonly body: Schema.Json },
    Error,
    HttpClient.HttpClient
  >
}

export function setUpGatewayAdmin(input: {
  readonly origin: string
  readonly bootstrapSecret: string
  readonly password: string
  readonly name: string
}) {
  return requestJson({
    url: `${input.origin}/gateway/v1/auth/setup/admin`,
    method: "POST",
    headers: { "x-outer-local-bootstrap-secret": input.bootstrapSecret },
    body: { name: input.name, password: input.password },
  })
}

export function makeEnvironment(
  config: typeof StartSchema.Type,
  launch: DriverLaunch,
  extensions: EnvironmentDriverExtensions = {},
  initialization?: GatewayInitialization,
  ownSecrets: Array<string> = [],
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto.Crypto
    const environmentScope = yield* Effect.scope
    const environmentId =
      initialization?.shared.environmentId ??
      `env_${yield* crypto.randomUUIDv4}`
    const bootstrapSecret = yield* crypto.randomUUIDv4
    const machineId =
      initialization?.machineId ?? (yield* crypto.randomUUIDv4).toLowerCase()
    const password = yield* crypto.randomUUIDv4
    const wrap = initialization?.copyOf?.wrap ?? (yield* crypto.randomUUIDv4)
    const secrets = initialization?.shared.secrets ?? ownSecrets
    const nonModelSecrets = initialization?.shared.nonModelSecrets ?? []
    const taskFolderReaders = initialization?.shared.taskFolderReaders ?? []
    secrets.push(bootstrapSecret, password, wrap)
    nonModelSecrets.push(bootstrapSecret, password, wrap)
    const root = path.resolve(config.root)
    const runtimeLaunch = {
      executable: launch.executable,
      arguments: launch.args,
      workingDirectory: launch.cwd,
      executableReleaseRoot:
        process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT ?? null,
      productDistributionFile:
        process.env.OUTER_PRODUCT_DISTRIBUTION_FILE ?? null,
      productDistributionRoot:
        process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT ?? null,
    }
    const insideRoot = (root: string, candidate: string) => {
      const relative = path.relative(root, candidate)
      return (
        path.isAbsolute(candidate) &&
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      )
    }
    const launchFromRoot = (
      from: DriverLaunch,
      fromRoot: string | null,
      to: string,
    ) => {
      const moved = (candidate: string) =>
        fromRoot !== null && insideRoot(fromRoot, candidate)
          ? path.join(to, path.relative(fromRoot, candidate))
          : candidate
      return {
        executable: from.executable,
        args: from.args.map(moved),
        cwd: moved(from.cwd),
      }
    }
    const buildOf = (build: typeof GatewayBuildSchema.Type) => ({
      file: path.resolve(build.file),
      root: path.resolve(build.root),
      releaseRoot:
        build.releaseRoot === undefined
          ? runtimeLaunch.executableReleaseRoot
          : path.resolve(build.releaseRoot),
    })
    const releaseRootPresent = (releaseRoot: string | null) =>
      releaseRoot === null
        ? Effect.void
        : Effect.flatMap(fs.exists(releaseRoot), (present) =>
            present
              ? Effect.void
              : Effect.fail(
                  driverError(
                    "invalid_input",
                    `The Gateway release root ${releaseRoot} does not exist, so no Task could start in this environment. Take a release root again with products/outer/scripts/host-runtime-release.mjs, in the command that starts the environment.`,
                  ),
                ),
          )
    let productDistribution =
      config.distribution === undefined
        ? {
            file: runtimeLaunch.productDistributionFile,
            root: runtimeLaunch.productDistributionRoot,
            releaseRoot: runtimeLaunch.executableReleaseRoot,
          }
        : buildOf(config.distribution)
    let gatewayLaunch =
      config.distribution === undefined
        ? launch
        : launchFromRoot(
            launch,
            runtimeLaunch.productDistributionRoot,
            path.resolve(config.distribution.root),
          )
    yield* releaseRootPresent(productDistribution.releaseRoot)
    if (yield* fs.exists(root))
      return yield* driverError(
        "invalid_input",
        "The isolated environment root must not already exist.",
      )
    if (!(yield* fs.exists(path.dirname(root))))
      return yield* driverError(
        "invalid_input",
        `The isolated environment root's folder ${path.dirname(root)} does not exist.`,
      )
    yield* fs.makeDirectory(root, { mode: 0o700 })
    for (const name of ["home", "data", "store", "workspaces", "tmp", "run"])
      yield* fs.makeDirectory(path.join(root, name), { mode: 0o700 })
    if (initialization?.copyOf !== undefined)
      yield* copyGatewayDisk({ from: initialization.copyOf.from, to: root })
    if (config.homeFrom !== undefined)
      yield* fs.copy(path.resolve(config.homeFrom), path.join(root, "home"), {
        overwrite: true,
      })
    const observations =
      initialization?.shared.observations ??
      (yield* makeObservations({
        environmentId,
        runtimeRoot: root,
        secrets,
      }))
    if (config.output !== undefined)
      yield* observations.startRecording(config.output)
    const adapters = []
    for (const id of config.modelAdapters ?? []) {
      const adapter = yield* pluginModelAdapter({
        id,
        distributionFile: productDistribution.file,
        distributionRoot: productDistribution.root,
        pluginRoot: (adapterId) =>
          extensions.scriptedModelAdapterPlugin === undefined
            ? Effect.succeed(Option.none())
            : extensions.scriptedModelAdapterPlugin({
                id: adapterId,
                marketplace: config.marketplace,
                downloads: path.join(root, "model-adapters"),
              }),
      }).pipe(
        Effect.mapError((reason) =>
          driverError(
            "invalid_input",
            `The plugin that declares scripted model adapter ${id} could not be loaded: ${reason}`,
          ),
        ),
      )
      if (Option.isNone(adapter))
        return yield* driverError(
          "invalid_input",
          `No plugin of the product or its marketplace declares scripted model adapter ${id}.`,
        )
      adapters.push(adapter.value)
    }
    const modelClock =
      initialization?.shared.modelClock ??
      (yield* Effect.acquireRelease(
        Effect.sync(() => makeOffsetClock(0)),
        (clock) => Effect.sync(() => clock.dispose()),
      ))
    const model =
      initialization?.shared.model ??
      (yield* serveScriptedModel({
        adapters,
        models: config.models,
        modelInputs: config.modelInputs,
        requestLimit: 128,
      }).pipe(Effect.provideService(Clock.Clock, modelClock.clock)))
    const modelChaos =
      initialization?.shared.modelChaos ??
      (yield* makeModelChaosProxy(model.baseUrl))
    const clockToken = yield* crypto.randomUUIDv4
    secrets.push(clockToken)
    nonModelSecrets.push(clockToken)
    const clockBridge = yield* makeGatewayClockBridge(
      clockToken,
      initialization?.shared.modelClock.state().offsetMs ?? 0,
    )
    const port = yield* freePort
    const frontEntrance =
      config.frontEntrance === undefined || config.frontEntrance === false
        ? undefined
        : {
            forwarded:
              config.frontEntrance !== true && config.frontEntrance.forwarded,
          }
    const frontPort = frontEntrance === undefined ? undefined : yield* freePort
    const networkPort = yield* freePort
    const networkTlsPort = yield* freePort
    const networkRelays = networkOptionOn(config.networkOptions)
      ? [
          yield* makeLinkRelay(
            { kind: "interfaces", port: networkTlsPort },
            { scheme: "https", option: NETWORK_OPTION_ID },
          ),
          yield* makeLinkRelay(
            { kind: "interfaces", port: networkTlsPort },
            { scheme: "https", option: NETWORK_OPTION_ID },
          ),
          yield* makeLinkRelay(
            { kind: "interfaces", port: networkPort },
            { scheme: "http", option: NETWORK_OPTION_ID },
          ),
        ]
      : []
    const networkOptions = JSON.stringify(
      networkOptionsOverride(config.networkOptions, {
        port: networkPort,
        tlsPort: networkTlsPort,
        advertise: networkRelays.map((relay) => relay.origin).join(" "),
      }),
    )
    const frontOrigin =
      frontPort === undefined ? undefined : `http://127.0.0.1:${frontPort}`
    const frontSocket =
      frontEntrance?.forwarded === true
        ? path.join(root, "run", "front.sock")
        : undefined
    if (
      frontSocket !== undefined &&
      new TextEncoder().encode(frontSocket).length > UNIX_SOCKET_PATH_LIMIT
    )
      return yield* driverError(
        "invalid_input",
        `The forwarded front entrance's socket ${frontSocket} is longer than a unix socket path may be; start the environment in a shorter root.`,
      )
    const frontToken =
      frontSocket === undefined ? undefined : yield* crypto.randomUUIDv4
    const internalToken =
      frontPort === undefined ? undefined : yield* crypto.randomUUIDv4
    const shutdownToken = yield* crypto.randomUUIDv4
    for (const secret of [frontToken, internalToken, shutdownToken])
      if (secret !== undefined) {
        secrets.push(secret)
        nonModelSecrets.push(secret)
      }
    const frontEntrances = [
      ...(frontPort === undefined
        ? []
        : [{ listen: `127.0.0.1:${frontPort}`, scheme: "http" }]),
      ...(frontSocket === undefined
        ? []
        : [{ listen: `unix:${frontSocket}`, scheme: "http" }]),
    ]
    const link = yield* makeLinkRelay({
      kind: "loopback",
      port: frontPort ?? port,
    })
    const relays = [link, ...networkRelays]
    const sharedServed = initialization?.shared.served
    const certificateAuthorityFile =
      sharedServed?.certificateAuthorityFile ??
      path.join(root, "secure-route-ca.pem")
    const issued =
      sharedServed?.issued ??
      (config.secureRoute === true || (config.sites?.length ?? 0) > 0
        ? yield* issueSecureRouteAuthority({
            authority: extensions.secureRoute,
            certificateAuthorityFile,
          })
        : undefined)
    const secureRoute =
      config.secureRoute === true && issued !== undefined
        ? yield* serveSecureRoute({ issued, gatewayPort: port })
        : undefined
    const sites =
      sharedServed !== undefined
        ? sharedServed.sites
        : issued === undefined
          ? undefined
          : yield* serveSites({
              issued,
              hostnames: config.sites ?? [],
              folder: path.join(root, "sites"),
            })
    const tailnet =
      initialization?.shared.tailnet ??
      (config.tailnet === true
        ? yield* serveScriptedTailnet({ authority: extensions.secureRoute })
        : undefined)
    if (tailnet !== undefined && initialization === undefined) {
      secrets.push(...tailnet.secrets)
      nonModelSecrets.push(...tailnet.secrets)
    }
    const tailnetGateway = tailnet?.register(root)
    const trustedAuthoritiesFile = path.join(root, "trusted-authorities.pem")
    if (tailnet !== undefined)
      yield* fs
        .writeFileString(
          trustedAuthoritiesFile,
          [issued?.certificateAuthorityPem, tailnet.certificateAuthorityPem]
            .filter((pem) => pem !== undefined)
            .join("\n"),
          { mode: 0o644 },
        )
        .pipe(
          Effect.mapError(() =>
            driverError(
              "operation_failed",
              "The scripted tailnet's certificate authority could not be written.",
            ),
          ),
        )
    const spans = yield* makeSpanReceiver(config.spans ?? false)
    const timings = makeTimings(spans)
    const servedWebApp = Effect.gen(function* () {
      if (config.webApp !== true) return undefined
      const distributionRoot = productDistribution.root
      if (extensions.webApp === undefined || distributionRoot === null)
        return yield* driverError(
          "invalid_input",
          "This product does not serve a web app to an isolated environment.",
        )
      const folder = extensions.webApp(distributionRoot)
      const built = yield* fs
        .exists(path.join(folder, "index.html"))
        .pipe(Effect.orElseSucceed(() => false))
      if (!built)
        return yield* driverError(
          "invalid_input",
          `The web app is not built in ${folder}; build it before starting an environment that serves it.`,
        )
      return folder
    })
    let gatewayRoot = root
    const profileFolder = path.join(root, "profiles")
    if (config.profile !== undefined && /\s/u.test(profileFolder))
      return yield* driverError(
        "invalid_input",
        `Bun cannot write a profile to ${profileFolder}, since its path has a space; start the environment in a root without one.`,
      )
    const profileOptions =
      config.profile === undefined
        ? Effect.succeed(undefined)
        : fs
            .makeDirectory(profileFolder, { mode: 0o700, recursive: true })
            .pipe(
              Effect.as(
                `--${config.profile}-prof --${config.profile}-prof-dir=${profileFolder}`,
              ),
            )
    const endGateway = (gateway: typeof child) =>
      terminateChild(
        gateway,
        config.profile === undefined ? undefined : PROFILE_WRITE_GRACE,
      )
    const storePath = () => path.join(gatewayRoot, "gateway.sqlite")
    const updateSpool = () => updateSpoolOf(path, gatewayRoot)
    let hostedUpdates: HostedUpdates | undefined
    let beforeUpdate:
      | {
          readonly launch: typeof gatewayLaunch
          readonly productDistribution: typeof productDistribution
        }
      | undefined
    const updateOnProbation = Effect.gen(function* () {
      if (beforeUpdate === undefined) return null
      return {
        state: "probation",
        spool: updateSpool(),
        keepRequested: yield* keepRequested(updateSpool()),
      }
    })
    const launchGateway = () =>
      Effect.flatMap(
        Effect.all([servedWebApp, profileOptions]),
        ([webApp, profile]) =>
          spawnDriverChild(gatewayLaunch, ["env", "gateway"], {
            OUTER_SERVED_WEB_APP_ROOT: webApp,
            OUTER_MARKETPLACE_CATALOG_URL: config.marketplace,
            OUTER_PLACE_RELEASE_URL: config.placeRelease,
            OUTER_PLACE_SIGNING_KEY_SHA256: config.placeSigningKeySha256,
            OUTER_DEV_MANAGED_POLICY_PATH: config.machinePolicyFile,
            OUTER_RUNTIME_ROOT: gatewayRoot,
            OUTER_PRODUCT_DISTRIBUTION_FILE:
              productDistribution.file ?? undefined,
            OUTER_PRODUCT_DISTRIBUTION_ROOT:
              productDistribution.root ?? undefined,
            OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
              productDistribution.releaseRoot ?? undefined,
            OUTER_GATEWAY_SQLITE_PATH: storePath(),
            OUTER_GATEWAY_UPDATE_PROBATION:
              beforeUpdate === undefined ? undefined : "true",
            OUTER_UPDATE_SPOOL:
              beforeUpdate === undefined ? undefined : updateSpool(),
            OUTER_SHARED_DATA_DIR: path.join(gatewayRoot, "data"),
            OUTER_SHARED_STORE_DIR: path.join(gatewayRoot, "store"),
            OUTER_SHARED_WORKSPACES_DIR: path.join(gatewayRoot, "workspaces"),
            OUTER_GATEWAY_HOST: "127.0.0.1",
            OUTER_GATEWAY_PORT: String(port),
            OUTER_NETWORK_HOSTNAME: link.origin,
            OUTER_COMPUTER_DISPLAY_NAME: config.computerName,
            OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET: bootstrapSecret,
            OUTER_GATEWAY_RATE_LIMIT_CONNECTIVITY_HANDSHAKE_MAX_REQUESTS:
              "100000",
            OUTER_GATEWAY_PUBLIC_BASE_URL: secureRoute?.origin,
            OUTER_GATEWAY_FRONT_ENTRANCES:
              frontEntrances.length === 0
                ? undefined
                : JSON.stringify(frontEntrances),
            OUTER_GATEWAY_FRONT_TOKEN: frontToken,
            OUTER_GATEWAY_INTERNAL_TOKEN: internalToken,
            OUTER_GATEWAY_SHUTDOWN_TOKEN: shutdownToken,
            OUTER_NETWORK_OPTIONS: networkOptions,
            NODE_EXTRA_CA_CERTS:
              tailnet !== undefined
                ? trustedAuthoritiesFile
                : issued === undefined
                  ? undefined
                  : certificateAuthorityFile,
            OUTER_SECRET_STORE_BACKEND: "wrapped-encrypted-file",
            OUTER_SECRET_STORE_WRAP_SOURCE: "passphrase.v1",
            OUTER_SECRET_STORE_WRAP_PASSPHRASE: wrap,
            HOME: path.join(root, "home"),
            XDG_RUNTIME_DIR: path.join(root, "run"),
            DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(root, "run", "no-session-bus")}`,
            OUTER_TEST_SCRATCH: path.join(root, "home"),
            TMPDIR: path.join(root, "tmp"),
            OUTER_PROCESS_NAME: `Outer Investigation ${environmentId}`,
            OUTER_COMPUTER_ID: config.computerId,
            ...backupSchedule({
              path,
              root,
              everySeconds: config.backups?.everySeconds,
            }),
            ...spans.gatewayEnvironment,
            LOG_LEVEL: config.logLevel,
            BUN_OPTIONS: profile,
          }),
      )
    if (initialization?.restoreFrom !== undefined) {
      const backup = initialization.restoreFrom
      gatewayRoot = restoredGatewayRoot(path, root)
      const restored = yield* runRestoreCommand({
        launch: gatewayLaunch,
        backup,
        target: gatewayRoot,
        environment: {
          OUTER_PRODUCT_DISTRIBUTION_FILE:
            productDistribution.file ?? undefined,
          OUTER_PRODUCT_DISTRIBUTION_ROOT:
            productDistribution.root ?? undefined,
          OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
            productDistribution.releaseRoot ?? undefined,
          HOME: path.join(root, "home"),
          TMPDIR: path.join(root, "tmp"),
        },
      })
      yield* observations.append("gateway_backup_restored", {
        gateway: initialization.name,
        backup,
        restoredRoot: gatewayRoot,
        restored,
      })
    }
    const rex = yield* makeRexServer({ root })
    const placeRunners = yield* makePlaceRunners({
      root,
      releaseRoot: productDistribution.releaseRoot,
      secrets,
      carry: tailnet?.carry,
    })
    let child = yield* launchGateway()
    yield* Effect.addFinalizer(() => endGateway(child).pipe(Effect.orDie))
    const outerCli = yield* makeOuterCli({ root, launch })
    let startedAt = yield* observationTime
    let processId = `process_${yield* crypto.randomUUIDv4}`
    let processControl = yield* makeProcessControl(child)
    const processReadFailed =
      (operation: string): ProcessReadFailed =>
      (failure) =>
        observations
          .append("process_read_failed", { operation, failure })
          .pipe(Effect.asVoid)
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => processControl.thaw).pipe(Effect.ignore),
    )
    const lifecycle = yield* Semaphore.make(1)
    let restarting = false
    const output: string[] = []
    let partialLine = ""
    const log = (chunk: Buffer) => {
      const lines = `${partialLine}${chunk.toString("utf8")}`.split("\n")
      partialLine = lines.pop() ?? ""
      for (const line of lines) output.push(line)
    }
    const recentOutput = (characters: number) => {
      let recent = partialLine
      for (
        let index = output.length - 1;
        index >= 0 && recent.length < characters;
        index -= 1
      )
        recent = `${output[index]}\n${recent}`
      return recent.slice(-characters)
    }
    const logEntryEnd = (start: number) => {
      let end = start + 1
      while (
        end < output.length &&
        !GATEWAY_LOG_ENTRY_START.test(output[end] ?? "")
      )
        end += 1
      return end
    }
    const logEntriesHolding = (match: string, from: number) => {
      const lines: Array<string> = []
      let start = from
      let last = from
      while (start < output.length && lines.length < LOG_WAIT_ENTRIES) {
        const end = logEntryEnd(start)
        const entry = redactText(output.slice(start, end).join("\n"), secrets)
        if (entry.includes(match)) lines.push(entry)
        last = start
        start = end
      }
      return { lines, next: last }
    }
    const startupRefusal = () =>
      [...output, partialLine].findLast((line) =>
        line.startsWith(GATEWAY_REFUSAL_PREFIX),
      )
    const connectGateway = () => {
      child.stdout.on("data", log)
      child.stderr.on("data", log)
      child.stdin.write(
        `${JSON.stringify({
          scriptedOrigin: modelChaos.baseUrl,
          modelOrigins: config.modelOrigins ?? [],
          modelRequestHeaders: {
            [SCRIPTED_GATEWAY_HEADER]: initialization?.name ?? "first",
          },
          modelTaskHeader: SCRIPTED_TASK_HEADER,
          machineId,
          sites: (sites?.sites ?? []).map(({ hostname, address, port }) => ({
            hostname,
            address,
            port,
          })),
          outsideHosts: (config.outsideHosts ?? []).map(({ host }) => host),
          hostedUpdates: beforeUpdate === undefined ? undefined : hostedUpdates,
          clockControl: {
            port: clockBridge.port,
            token: clockBridge.token,
            initialOffsetMs: clockBridge.currentOffsetMs(),
          },
          tailnet:
            tailnetGateway === undefined
              ? undefined
              : {
                  ...tailnetGateway,
                  helper: {
                    executable: gatewayLaunch.executable,
                    args: [...gatewayLaunch.args, "env", "tailnet-helper"],
                    cwd: gatewayLaunch.cwd,
                  },
                },
        })}\n`,
      )
    }
    connectGateway()
    let pointerSeen = "it had published no pointer"
    const awaitGateway = (
      previousInstance?: string,
      timeoutMs = config.timeoutMs ?? 60_000,
    ) =>
      Effect.gen(function* () {
        for (;;) {
          if (child.exitCode !== null || child.signalCode !== null)
            return yield* driverError(
              "operation_failed",
              `Gateway exited during startup: ${redactObservedText(startupRefusal() ?? recentOutput(LOG_TAIL_CHARACTERS), secrets)}`,
            )
          const current = yield* readGatewayPointer({
            substrateRoot: gatewayRoot,
          })
          pointerSeen =
            current === null || current === undefined
              ? "it had published no pointer"
              : current.instanceId === previousInstance
                ? "its pointer still named the instance before the restart"
                : `its pointer read ${current.readiness}`
          if (
            current?.readiness === "ready" &&
            current.computerId !== undefined &&
            current.instanceId !== previousInstance
          )
            return current
          yield* Effect.sleep("100 millis")
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: `${timeoutMs} millis`,
          orElse: () =>
            Effect.fail(
              driverError(
                "deadline_exceeded",
                `The owned Gateway did not become ready before its deadline of ${timeoutMs} ms: ${pointerSeen}, and the one-minute load was ${(loadavg()[0] ?? 0).toFixed(1)}. Its last output: ${redactObservedText(recentOutput(DEADLINE_OUTPUT_CHARACTERS), secrets)}`,
              ),
            ),
        }),
      )
    let pointer = yield* awaitGateway()
    const origin = `http://127.0.0.1:${port}`
    if (new URL(pointer.url).origin !== origin)
      return yield* driverError(
        "unauthorized",
        "Gateway discovery does not match the owned listener.",
      )
    const bootstrap = yield* initialization === undefined
      ? setUpGatewayAdmin({
          origin,
          bootstrapSecret,
          password,
          name: "Investigator",
        })
      : initialization.bootstrap({ origin, bootstrapSecret, password })
    if (bootstrap.status !== 200)
      return yield* driverError(
        "operation_failed",
        `Gateway bootstrap failed with HTTP ${bootstrap.status}: ${JSON.stringify(redactObservation(bootstrap.body, secrets))} ${redactObservedText(recentOutput(LOG_TAIL_CHARACTERS), secrets)}`,
      )
    const clientConfigHome = path.join(root, "client")
    const signIn = (signedIn: typeof LoginSchema.Type, profile: string) =>
      Effect.gen(function* () {
        secrets.push(signedIn.data.token)
        nonModelSecrets.push(signedIn.data.token)
        const audience = {
          gatewayUrl: origin,
          gatewayContext: signedIn.data.user.contextIdentity,
          entryComputer: { computerId: pointer.computerId },
        }
        const loginEnvironment = { XDG_CONFIG_HOME: clientConfigHome }
        const files = yield* loginFiles({
          profile,
          environment: loginEnvironment,
        })
        const apiConnection = yield* Schema.decodeUnknownEffect(
          ApiConnectionSchema,
        )({
          ...audience,
          schemaVersion: CLIENT_CONNECTION_SCHEMA_VERSION,
          minimumLocationGeneration: 1,
          credentialFile: files.credential,
        })
        const credential = yield* Schema.decodeUnknownEffect(
          ApiCredentialSchema,
        )({
          ...audience,
          kind: "computer_local_owner_session",
          token: signedIn.data.token,
          userId: signedIn.data.user.id,
          expiresAt: null,
        })
        const login = {
          connection: {
            gatewayUrl: apiConnection.gatewayUrl,
            gatewayContext: apiConnection.gatewayContext,
            entryComputer: apiConnection.entryComputer,
            minimumLocationGeneration: apiConnection.minimumLocationGeneration,
          },
          credential,
        }
        const savedLogin = writeLogin({ ...login, files })
        if (initialization === undefined) {
          yield* savedLogin
          if (profile === FIRST_PERSON)
            yield* writeLogin({
              ...login,
              files: yield* loginFiles({
                profile: undefined,
                environment: loginEnvironment,
              }),
            })
        }
        const connection = { origin, token: signedIn.data.token }
        return {
          contextIdentity: signedIn.data.user.contextIdentity,
          connection,
          profile,
          outerLogin: initialization === undefined ? Effect.void : savedLogin,
          read: (value: (typeof OperationSchemas)["api.get"]["Type"]) =>
            readGatewayPath({ ...value, ...connection }),
          invoke: (value: (typeof OperationSchemas)["api.invoke"]["Type"]) =>
            initialization === undefined
              ? invokeAsPerson({ clientConfigHome, profile, value })
              : invokeOwnedGatewayOperation(value, connection),
          attachments: yield* makeAttachments({
            connection,
            append: observations.append,
          }).pipe(Effect.provideService(Scope.Scope, environmentScope)),
          sockets: yield* makeSockets({
            connect: personRuntimeSocket(connection),
            append: observations.append,
          }).pipe(Effect.provideService(Scope.Scope, environmentScope)),
        }
      })
    type Person = Effect.Success<ReturnType<typeof signIn>>
    const firstSignIn = yield* Schema.decodeUnknownEffect(LoginSchema)(
      bootstrap.body,
    )
    let firstPerson = yield* signIn(firstSignIn, FIRST_PERSON)
    const passwords = new Map([
      [FIRST_PERSON, { userId: firstSignIn.data.user.id, password }],
    ])
    const webSignIn =
      initialization === undefined
        ? { userId: firstSignIn.data.user.id, password }
        : initialization.webSignIn
    if (config.webApp === true && webSignIn !== undefined)
      yield* fs.writeFileString(
        path.join(root, "sign-in.json"),
        `${JSON.stringify({ url: origin, userId: webSignIn.userId, password: webSignIn.password })}\n`,
        { mode: 0o600 },
      )
    if (tailnet !== undefined)
      yield* fs.writeFileString(
        path.join(root, "tailnet.json"),
        `${JSON.stringify({ domain: SCRIPTED_TAILNET_DOMAIN, certificateAuthority: trustedAuthoritiesFile, devices: tailnet.devices, bootstrapSecret })}\n`,
        { mode: 0o600 },
      )
    if (frontOrigin !== undefined)
      yield* fs.writeFileString(
        path.join(root, "front-entrance.json"),
        `${JSON.stringify({ url: frontOrigin, socket: frontSocket ?? null, token: frontToken ?? null, bootstrapSecret, internalToken })}\n`,
        { mode: 0o600 },
      )
    const persons = new Map<string, Person>([[FIRST_PERSON, firstPerson]])
    const personOf = (command: DriverCommand) => {
      const label = command.person ?? FIRST_PERSON
      const person = persons.get(label)
      return person === undefined
        ? Effect.fail(
            driverError(
              "invalid_input",
              `Person ${label} is not in this environment; env add-person adds one.`,
            ),
          )
        : Effect.succeed(person)
    }
    const actsAs =
      (operations: ReadonlyArray<string>) => (command: DriverCommand) =>
        operations.includes(command.operation) &&
        (command.operation !== "wait" ||
          Schema.is(
            Schema.Struct({ kind: Schema.Literals(["api", "socket"]) }),
          )(command.input))
    type PairedApp = Effect.Success<ReturnType<typeof makePairedApp>>
    type Actor = {
      readonly invoke: (
        value: (typeof OperationSchemas)["api.invoke"]["Type"],
      ) => Effect.Effect<
        | Effect.Success<ReturnType<Person["invoke"]>>
        | Effect.Success<ReturnType<PairedApp["invoke"]>>,
        | Effect.Error<ReturnType<Person["invoke"]>>
        | Effect.Error<ReturnType<PairedApp["invoke"]>>,
        Effect.Services<ReturnType<Person["invoke"]>>
      >
      readonly read: (
        value: (typeof OperationSchemas)["api.get"]["Type"],
      ) => Effect.Effect<
        Schema.Json,
        | Effect.Error<ReturnType<Person["read"]>>
        | Effect.Error<ReturnType<PairedApp["read"]>>,
        Effect.Services<ReturnType<Person["read"]>>
      >
      readonly sockets: Person["sockets"]
    }
    const apps = new Map<
      string,
      { readonly scope: Scope.Closeable; readonly app: PairedApp }
    >()
    const appOf = (name: string) => {
      const paired = apps.get(name)
      return paired === undefined
        ? Effect.fail(
            driverError(
              "invalid_input",
              `App ${name} is not paired in this environment; env pair-app pairs one.`,
            ),
          )
        : Effect.succeed(paired.app)
    }
    const closePersons = Effect.suspend(() =>
      Effect.forEach(
        [...persons.values()],
        (person) =>
          person.attachments.close.pipe(
            Effect.andThen(person.sockets.closeAll),
          ),
        { discard: true },
      ).pipe(
        Effect.andThen(
          Effect.forEach(
            [...apps.values()],
            ({ app }) => app.sockets.closeAll,
            {
              discard: true,
            },
          ),
        ),
      ),
    )
    const forgetApp = (name: string) =>
      Effect.suspend(() => {
        const paired = apps.get(name)
        apps.delete(name)
        return paired === undefined
          ? Effect.void
          : Scope.close(paired.scope, Exit.void)
      })
    const pairApp = (
      value: (typeof OperationSchemas)["env.pair-app"]["Type"],
    ) =>
      lifecycle.withPermits(1)(
        Effect.gen(function* () {
          if (apps.has(value.name))
            return yield* driverError(
              "invalid_input",
              `App ${value.name} is already paired in this environment; env unpair-app forgets it.`,
            )
          const scope = yield* Scope.make()
          yield* Scope.addFinalizer(
            environmentScope,
            Scope.close(scope, Exit.void),
          )
          return yield* Effect.gen(function* () {
            const code =
              value.code ??
              (yield* Schema.decodeUnknownEffect(ClientPairingSchema)(
                yield* firstPerson.invoke({
                  operationId: "users.me.devicePairings.create",
                  input: { body: { kind: "client" } },
                }),
              )).data.code
            secrets.push(code)
            const deadline = value.timeoutMs ?? PAIR_APP_DEADLINE_MS
            const reach = yield* pairedAppReach(value, tailnet)
            const app = yield* makePairedApp({
              name: value.name,
              origin: value.address ?? origin,
              reach,
              code,
              timeoutMs: deadline,
              secrets,
              append: observations.append,
            }).pipe(
              Effect.provideService(Scope.Scope, scope),
              Effect.retry({
                while: (error) =>
                  error instanceof ApiClientError &&
                  error.refusalCode === "roster_unavailable",
                schedule: Schedule.spaced(PAIR_APP_RETRY_INTERVAL),
              }),
              Effect.timeoutOrElse({
                duration: `${deadline} millis`,
                orElse: () =>
                  Effect.fail(
                    driverError(
                      "deadline_exceeded",
                      "The app's pairing did not finish before its deadline.",
                    ),
                  ),
              }),
            )
            apps.set(value.name, { scope, app })
            return app.view()
          }).pipe(
            Effect.onError(() =>
              Effect.sync(() => apps.delete(value.name)).pipe(
                Effect.andThen(Scope.close(scope, Exit.void)),
              ),
            ),
          )
        }),
      )
    const unpairApp = (name: string) =>
      lifecycle.withPermits(1)(
        Effect.gen(function* () {
          yield* appOf(name)
          yield* forgetApp(name)
          yield* observations.append("app_unpaired", { app: name })
          return { app: name, unpaired: true }
        }),
      )
    const addPerson = (name: string) =>
      lifecycle.withPermits(1)(
        Effect.gen(function* () {
          if (persons.has(name))
            return yield* driverError(
              "invalid_input",
              `Person ${name} is already in this environment.`,
            )
          const personPassword = yield* crypto.randomUUIDv4
          secrets.push(personPassword)
          nonModelSecrets.push(personPassword)
          passwords.set(name, { userId: name, password: personPassword })
          yield* firstPerson.invoke({
            operationId: "users.create",
            input: { body: { userId: name, password: personPassword } },
          })
          const signedIn = yield* requestJson({
            url: `${origin}/gateway/v1/auth/login`,
            method: "POST",
            body: { userId: name, password: personPassword },
          })
          if (signedIn.status !== 200)
            return yield* driverError(
              "operation_failed",
              `The new person's sign-in was refused with HTTP ${signedIn.status}.`,
            )
          const person = yield* signIn(
            yield* Schema.decodeUnknownEffect(LoginSchema)(signedIn.body),
            name,
          )
          persons.set(name, person)
          const added = {
            person: name,
            contextIdentity: person.contextIdentity,
          }
          yield* observations.append("person_added", {
            ...added,
            invitedBy: FIRST_PERSON,
            ceremony: ["users.create", "gatewayAuth.login"],
          })
          return added
        }),
      )
    const inspect = (
      input: typeof InspectionInputSchema.Type,
      connection: Person["connection"],
    ) =>
      Effect.gen(function* () {
        if (input.view === "artifact" && input.contentAddress === undefined)
          return yield* Effect.fail(
            driverError(
              "invalid_input",
              "Artifact inspection requires contentAddress.",
            ),
          )
        if (input.view === "entry" && input.entryId === undefined)
          return yield* Effect.fail(
            driverError("invalid_input", "Entry inspection requires entryId."),
          )
        const query = new URLSearchParams()
        if (input.attemptId !== undefined)
          query.set("attemptId", input.attemptId)
        if (input.limit !== undefined) query.set("limit", String(input.limit))
        if (input.cursor !== undefined) query.set("cursor", input.cursor)
        const base = `/gateway/v1/internal/tasks/${encodeURIComponent(input.taskId)}/inspection`
        const url = `${base}${input.view === "history" ? "/history" : input.view === "entry" ? `/entries/${encodeURIComponent(input.entryId ?? "")}` : input.view === "artifact" ? `/artifacts/${encodeURIComponent(input.contentAddress ?? "")}` : ""}?${query}`
        if (input.view === "artifact")
          return yield* inspectionJson(
            connection,
            url,
            TaskInspectionArtifactSchema,
          ).pipe(Effect.flatMap(asJson))
        if (input.view === "history")
          return yield* inspectionJson(
            connection,
            url,
            TaskInspectionHistorySchema,
          ).pipe(Effect.flatMap(asJson))
        if (input.view === "entry")
          return yield* inspectionJson(
            connection,
            url,
            TaskInspectionEntrySchema,
          ).pipe(Effect.flatMap(asJson))
        return yield* inspectionJson(
          connection,
          url,
          TaskInspectionSchema,
        ).pipe(Effect.map(portableSnapshot), Effect.flatMap(asJson))
      })
    const taskSnapshot = (taskId: string, attemptId?: string) =>
      inspectionJson(
        firstPerson.connection,
        `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}/inspection${attemptId === undefined ? "" : `?attemptId=${encodeURIComponent(attemptId)}`}`,
        TaskInspectionSchema,
      )
    const httpClient = yield* HttpClient.HttpClient
    const readOwnFolder: GatewayTaskFolderReader = {
      gateway: initialization?.name ?? "first",
      read: (taskId) =>
        Effect.suspend(() => processControl.frozen).pipe(
          Effect.flatMap((frozen) =>
            frozen
              ? Effect.succeedNone
              : taskSnapshot(taskId).pipe(
                  Effect.provideService(HttpClient.HttpClient, httpClient),
                  Effect.map(
                    ({ place }): ReadonlyArray<string> => [place.folder],
                  ),
                  Effect.orElseSucceed((): ReadonlyArray<string> => []),
                  Effect.timeoutOption(GATEWAY_TASK_FOLDER_DEADLINE),
                ),
          ),
        ),
    }
    taskFolderReaders.push(readOwnFolder)
    const gatewaysOwnFirst = () => [
      readOwnFolder,
      ...taskFolderReaders.filter((reader) => reader !== readOwnFolder),
    ]
    const ownFolderFirst = () =>
      gatewaysOwnFirst().map(
        (reader) => (taskId: string) =>
          reader
            .read(taskId)
            .pipe(
              Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])),
            ),
      )
    const requestsOfTask = <
      R extends {
        readonly taskId: string | null
        readonly conversation: Parameters<typeof belongsToTaskFolder>[1]
      },
    >(
      taskId: string,
      requests: ReadonlyArray<R>,
      wanted: number,
    ) =>
      Effect.gen(function* () {
        const lineage = requestLineage(yield* model.requests)
        const naming = (folders: ReadonlyArray<string>) =>
          requests.filter(
            (request) =>
              askedByTask(request, taskId) ||
              belongsToTaskFolder(lineage, request.conversation, folders),
          )
        const known = yield* Ref.make<ReadonlyArray<string>>([])
        const enough = yield* Deferred.make<void>()
        yield* Effect.raceFirst(
          Effect.forEach(
            ownFolderFirst(),
            (read) =>
              read(taskId).pipe(
                Effect.flatMap((found) =>
                  Ref.updateAndGet(known, (held) => [...held, ...found]),
                ),
                Effect.flatMap((held) =>
                  naming(held).length >= wanted
                    ? Deferred.succeed(enough, undefined)
                    : Effect.void,
                ),
              ),
            { concurrency: "unbounded", discard: true },
          ),
          Deferred.await(enough),
        )
        return naming(yield* Ref.get(known))
      })
    const mapModelError = <A>(
      effect: Effect.Effect<A, Effect.Error<ReturnType<typeof model.respond>>>,
    ) =>
      effect.pipe(
        Effect.catchTags({
          ScriptedResponseRefused: (refused) =>
            Effect.fail(driverError("invalid_input", refused.message)),
          ScriptedModelServerError: (failed) =>
            Effect.fail(driverError("operation_failed", failed.message)),
        }),
      )
    const answerModel = (input: Parameters<typeof model.respond>[0]) =>
      mapModelError(model.respond(input))
    const nextRequestOf = (input: {
      readonly taskId: string
      readonly match?: Parameters<typeof nextTaskRequest>[0]["match"]
      readonly timeoutMs?: number
    }) =>
      nextTaskRequest({
        model,
        taskId: input.taskId,
        naming: (requests) => requestsOfTask(input.taskId, requests, 1),
        match: input.match,
        timeoutMs: input.timeoutMs,
      })
    const onboardedBindings = Effect.gen(function* () {
      if (
        config.onboarded === undefined ||
        extensions.harnessBindings === undefined
      )
        return yield* driverError(
          "unavailable",
          "model.reply needs an environment started with onboarded; answer with model.respond instead.",
        )
      return yield* extensions
        .harnessBindings({ harness: config.onboarded })
        .pipe(Effect.mapError((message) => driverError("unavailable", message)))
    })
    const check = (input: (typeof OperationSchemas)["verify.effect"]["Type"]) =>
      input.kind === "file"
        ? taskSnapshot(input.taskId).pipe(
            Effect.flatMap(({ place }) =>
              verifyFile({
                ...input,
                root: path.dirname(place.folder),
                path: path.join(path.basename(place.folder), input.path),
                environmentRoot: root,
              }).pipe(Effect.flatMap(asJson)),
            ),
          )
        : verifyRetainedEffect(input, (selection) =>
            inspect(selection, firstPerson.connection).pipe(
              Effect.mapError(() =>
                driverError(
                  "unavailable",
                  "The inspection source is unavailable.",
                ),
              ),
            ),
          )
    let stopped = false
    const processes = () => [
      {
        processId,
        role: "gateway",
        pid: child.pid ?? null,
        startedAt,
        state:
          child.exitCode === null && child.signalCode === null
            ? "running"
            : "exited",
        exitCode: child.exitCode,
        signal: child.signalCode,
      },
    ]
    const askToQuit = Effect.tryPromise(async () => {
      const response = await fetch(`${origin}/__outer/server/shutdown`, {
        method: "POST",
        headers: {
          connection: "close",
          "x-outer-shutdown-token": shutdownToken,
        },
        signal: AbortSignal.timeout(5_000),
      })
      await response.arrayBuffer()
      return response.ok
    }).pipe(Effect.orElseSucceed(() => false))
    const quitThenEnd = (gateway: typeof child) =>
      Effect.gen(function* () {
        if (
          gateway.exitCode === null &&
          gateway.signalCode === null &&
          (yield* askToQuit)
        )
          yield* waitForExit(gateway).pipe(Effect.timeoutOption(QUIT_EXIT_WAIT))
        yield* endGateway(gateway)
      })
    const stopGatewayAs = (quit: boolean) =>
      lifecycle.withPermits(1)(
        Effect.gen(function* () {
          if (!stopped) {
            yield* closePersons
            yield* processControl.thaw.pipe(Effect.ignore)
            yield* processControl.list.pipe(Effect.ignore)
            yield* quit ? quitThenEnd(child) : endGateway(child)
            stopped = true
            yield* observations.append("cleanup", {
              processes: processes(),
              runtimeRootRetained: root,
            })
          }
          return yield* observations.report
        }),
      )
    const stopGateway = stopGatewayAs(false)
    const quitGateway = stopGatewayAs(true)
    const gatewayRoots = fs.readDirectory(path.join(root, "gateways")).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.map((names) =>
        [root, ...names.map((name) => path.join(root, "gateways", name))]
          .toSorted()
          .flatMap((gatewayRoot) => [
            gatewayRoot,
            restoredGatewayRoot(path, gatewayRoot),
          ]),
      ),
    )
    const endLeftovers = gatewayRoots.pipe(
      Effect.flatMap((roots) =>
        endRecordedLeftovers(roots).pipe(
          Effect.map((ended) => ({ roots, ended })),
        ),
      ),
      Effect.flatMap(({ roots, ended }) =>
        observations.append("leftovers", {
          root,
          roots,
          ended: ended.map((leftover) => ({ ...leftover })),
        }),
      ),
      Effect.catch((error) =>
        observations.append("leftovers", { root, failed: error.message }),
      ),
    )
    const removePlacesFoldersOutsideRoot = Effect.gen(function* () {
      const candidates = yield* Effect.forEach(
        yield* gatewayRoots,
        localPlacesFolderCandidates,
      )
      const outside = [...new Set(candidates.flat())].filter(
        (folder) => !folder.startsWith(`${root}/`),
      )
      const removed = yield* Effect.filter(outside, (folder) =>
        fs.exists(folder),
      )
      yield* Effect.forEach(
        removed,
        (folder) => fs.remove(folder, { recursive: true, force: true }),
        { discard: true },
      )
      yield* observations.append("places-folders", { root, removed })
    }).pipe(
      Effect.catch((error) =>
        observations.append("places-folders", { root, failed: error.message }),
      ),
    )
    const stop = outerCli.endAll.pipe(
      Effect.andThen(quitGateway),
      Effect.andThen(
        Effect.suspend(() =>
          Effect.forEach([...apps.keys()], forgetApp, { discard: true }),
        ),
      ),
      Effect.andThen(endLeftovers),
      Effect.andThen(removePlacesFoldersOutsideRoot),
      Effect.andThen(observations.close),
      Effect.andThen(observations.report),
    )
    const restart = (
      timeoutMs?: number,
      distribution?: typeof GatewayBuildSchema.Type,
      certificate?: "replaced",
      update?: "probation" | "kept" | "rolled-back",
      resetStore?: true,
    ) =>
      lifecycle.withPermits(1)(
        Effect.gen(function* () {
          if (resetStore === true && update !== undefined)
            return yield* driverError(
              "invalid_input",
              "A reset store and an update are separate restarts; give one of them.",
            )
          if (update === "probation" && beforeUpdate !== undefined)
            return yield* driverError(
              "invalid_input",
              "This Gateway already runs an update on probation; keep it or roll it back first.",
            )
          if (update !== undefined && update !== "probation") {
            if (beforeUpdate === undefined)
              return yield* driverError(
                "invalid_input",
                "This Gateway runs no update on probation, so there is nothing to keep or roll back.",
              )
            if (distribution !== undefined)
              return yield* driverError(
                "invalid_input",
                "Keeping or rolling back an update starts the Gateway the update left; leave distribution out.",
              )
            if (update === "kept" && !(yield* keepRequested(updateSpool())))
              return yield* driverError(
                "invalid_input",
                "This Gateway has not asked to keep its update, and a hosted computer's updater keeps an update only when its Gateway asks; wait for it with a wait of kind update, or roll the update back.",
              )
          }
          yield* releaseRootPresent(
            distribution !== undefined
              ? buildOf(distribution).releaseRoot
              : update === "rolled-back" && beforeUpdate !== undefined
                ? beforeUpdate.productDistribution.releaseRoot
                : productDistribution.releaseRoot,
          )
          const certificateFiles =
            certificate === "replaced"
              ? yield* computerCertificateSecretFiles(gatewayRoot)
              : []
          restarting = true
          const previous = {
            ...processes()[0],
            holderId: pointer.holderId,
            instanceId: pointer.instanceId,
          }
          yield* observations.append("gateway_restart_requested", { previous })
          yield* processControl.thaw.pipe(Effect.ignore)
          yield* processControl.list.pipe(Effect.ignore)
          yield* closePersons
          yield* endGateway(child)
          child.stdout.off("data", log)
          child.stderr.off("data", log)
          if (partialLine !== "") output.push(partialLine)
          partialLine = ""
          if (certificateFiles.length > 0)
            yield* observations.append("gateway_certificate_replaced", {
              removedSecrets:
                yield* forgetComputerCertificate(certificateFiles),
            })
          if (resetStore === true)
            yield* observations.append("gateway_store_reset", {
              removed: yield* removeStore(storePath()),
            })
          if (update === "probation") {
            const copied = yield* copyStoreBeforeUpdate(storePath())
            yield* emptyUpdateSpool(updateSpool())
            hostedUpdates ??= yield* hostedUpdatesWithNoRelease.pipe(
              Effect.provideService(Scope.Scope, environmentScope),
            )
            beforeUpdate = { launch: gatewayLaunch, productDistribution }
            yield* observations.append("gateway_update_on_probation", {
              copied,
              updateSpool: updateSpool(),
            })
          }
          if (update === "kept" && beforeUpdate !== undefined) {
            yield* dropStoreCopyAfterUpdate(storePath())
            yield* emptyUpdateSpool(updateSpool())
            beforeUpdate = undefined
            yield* observations.append("gateway_update_kept", {
              keepRequested: true,
            })
          }
          if (update === "rolled-back" && beforeUpdate !== undefined) {
            const restored = yield* putStoreBackAfterUpdate(storePath())
            yield* emptyUpdateSpool(updateSpool())
            gatewayLaunch = beforeUpdate.launch
            productDistribution = beforeUpdate.productDistribution
            beforeUpdate = undefined
            yield* observations.append("gateway_update_rolled_back", {
              restored,
              productDistribution,
            })
          }
          if (distribution !== undefined) {
            gatewayLaunch = launchFromRoot(
              gatewayLaunch,
              productDistribution.root,
              path.resolve(distribution.root),
            )
            productDistribution = buildOf(distribution)
            yield* observations.append(
              "gateway_distribution_changed",
              productDistribution,
            )
          }
          const carried = yield* processControl.carried
          child = yield* launchGateway()
          stopped = false
          startedAt = yield* observationTime
          processId = `process_${yield* crypto.randomUUIDv4}`
          processControl = yield* makeProcessControl(child, carried)
          connectGateway()
          const next = yield* awaitGateway(pointer.instanceId, timeoutMs)
          if (
            next.computerId !== pointer.computerId ||
            new URL(next.url).origin !== origin
          )
            return yield* driverError(
              "unauthorized",
              "Restarted Gateway does not match the isolated identity and listener.",
            )
          pointer = next
          const result = {
            restarted: true,
            previous,
            current: {
              ...processes()[0],
              holderId: pointer.holderId,
              instanceId: pointer.instanceId,
            },
            observation: "explicit_reattachment_required",
            commandReplay: false,
          }
          yield* observations.append("gateway_restarted", result)
          return result
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              restarting = false
            }),
          ),
        ),
      )
    const signInAgain = Effect.gen(function* () {
      for (const [label, credentials] of passwords) {
        const signedIn = yield* requestJson({
          url: `${origin}/gateway/v1/auth/login`,
          method: "POST",
          body: credentials,
        })
        if (signedIn.status !== 200)
          return yield* driverError(
            "operation_failed",
            `${label}'s new sign-in to the Gateway was refused with HTTP ${signedIn.status}.`,
          )
        const person = yield* signIn(
          yield* Schema.decodeUnknownEffect(LoginSchema)(signedIn.body),
          label,
        )
        persons.set(label, person)
        if (label === FIRST_PERSON) firstPerson = person
      }
      return yield* Effect.void
    })
    const signInServices =
      yield* Effect.context<Effect.Services<typeof signInAgain>>()
    const signInAfterClock = signInAgain.pipe(
      Effect.provide(signInServices),
      Effect.mapError((cause) =>
        cause instanceof DriverError
          ? cause
          : driverError(
              "operation_failed",
              `The people could not sign in again after the clock moved: ${cause.message}`,
            ),
      ),
    )
    const restoreFromBackup = (timeoutMs?: number) =>
      Effect.gen(function* () {
        if (config.backups === undefined)
          return yield* driverError(
            "invalid_input",
            "This Gateway takes no backups; start the environment with backups to restore one.",
          )
        if (initialization !== undefined)
          return yield* driverError(
            "invalid_input",
            "Only an environment's first Gateway is restored from a backup.",
          )
        if (gatewayRoot !== root)
          return yield* driverError(
            "invalid_input",
            "This Gateway was already restored from a backup.",
          )
        const deadline = timeoutMs ?? config.timeoutMs ?? 60_000
        const backup = yield* awaitBackupTakenAfter({
          folder: backupFolder(path, root),
          after: yield* observationTime,
          timeoutMs: deadline,
        })
        return yield* lifecycle.withPermits(1)(
          Effect.gen(function* () {
            restarting = true
            const previous = {
              ...processes()[0],
              holderId: pointer.holderId,
              instanceId: pointer.instanceId,
              computerId: pointer.computerId,
            }
            yield* observations.append("gateway_restore_requested", {
              previous,
              backup,
            })
            yield* processControl.thaw.pipe(Effect.ignore)
            yield* closePersons
            yield* endGateway(child)
            child.stdout.off("data", log)
            child.stderr.off("data", log)
            if (partialLine !== "") output.push(partialLine)
            partialLine = ""
            const setAside = yield* setAsideLostDisk(root)
            gatewayRoot = restoredGatewayRoot(path, root)
            const restored = yield* runRestoreCommand({
              launch: gatewayLaunch,
              backup,
              target: gatewayRoot,
              environment: {
                OUTER_PRODUCT_DISTRIBUTION_FILE:
                  productDistribution.file ?? undefined,
                OUTER_PRODUCT_DISTRIBUTION_ROOT:
                  productDistribution.root ?? undefined,
                OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
                  productDistribution.releaseRoot ?? undefined,
                HOME: path.join(root, "home"),
                TMPDIR: path.join(root, "tmp"),
              },
            })
            yield* observations.append("gateway_backup_restored", {
              backup,
              setAside,
              restoredRoot: gatewayRoot,
              restored,
            })
            child = yield* launchGateway()
            stopped = false
            startedAt = yield* observationTime
            processId = `process_${yield* crypto.randomUUIDv4}`
            processControl = yield* makeProcessControl(child)
            connectGateway()
            const next = yield* awaitGateway(undefined, deadline)
            if (new URL(next.url).origin !== origin)
              return yield* driverError(
                "unauthorized",
                "The restored Gateway does not answer on the isolated listener.",
              )
            pointer = next
            yield* signInAgain
            const result = {
              restored: true,
              backup,
              restoredRoot: gatewayRoot,
              setAside,
              previous,
              current: {
                ...processes()[0],
                holderId: pointer.holderId,
                instanceId: pointer.instanceId,
                computerId: pointer.computerId,
              },
              restore: restored,
            }
            yield* observations.append("gateway_restored", result)
            return result
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                restarting = false
              }),
            ),
          ),
        )
      })
    yield* observations.append("environment_started", {
      environmentId,
      root,
      gateway: origin,
      secureRoute: secureRoute?.origin ?? null,
      webApp: config.webApp === true ? origin : null,
      modelTransport: { kind: "scripted", origin: modelChaos.baseUrl },
      runtimeLaunch,
      processes: processes(),
    })
    const execute = (command: DriverCommand) =>
      Effect.gen(function* () {
        const specification = Object.entries(OperationSchemas).find(
          ([name]) => name === command.operation,
        )
        if (specification === undefined)
          return yield* driverError(
            "invalid_input",
            `Unknown driver operation ${command.operation}.`,
          )
        yield* Schema.decodeUnknownEffect(specification[1])(command.input, {
          onExcessProperty: "error",
        }).pipe(
          Effect.mapError(() =>
            driverError(
              "invalid_input",
              `The input does not match ${command.operation}. See env commands.`,
            ),
          ),
        )
        const decode = <
          S extends Schema.Top & { readonly DecodingServices: never },
        >(
          schema: S,
        ) => Schema.decodeUnknownEffect(schema)(command.input)
        if (
          restarting &&
          ![
            "env.status",
            "env.logs",
            "env.events",
            "env.report",
            "env.stop",
          ].includes(command.operation)
        )
          return yield* driverError(
            "unavailable",
            "The Gateway is restarting; inspect status before issuing another command.",
          )
        if (command.person !== undefined && command.app !== undefined)
          return yield* driverError(
            "invalid_input",
            "A step acts as a person or as an app, never both.",
          )
        if (command.person !== undefined && !actsAs(PERSON_OPERATIONS)(command))
          return yield* driverError(
            "invalid_input",
            `${command.operation} does not act as a person; leave person out.`,
          )
        if (command.app !== undefined && !actsAs(APP_OPERATIONS)(command))
          return yield* driverError(
            "invalid_input",
            `${command.operation} does not act as an app; leave app out.`,
          )
        const person = yield* personOf(command)
        const app =
          command.app === undefined ? undefined : yield* appOf(command.app)
        const actor: Actor = app ?? person
        switch (command.operation) {
          case "env.desktop": {
            const value = yield* decode(OperationSchemas["env.desktop"])
            const answer = yield* requestJson({
              url: `${origin}/__outer/desktop/${value.call}`,
              method: "POST",
              headers: { "x-outer-local-bootstrap-secret": bootstrapSecret },
              timeoutMs: DESKTOP_CALL_TIMEOUT_MS,
            })
            return yield* asJson({
              call: value.call,
              status: answer.status,
              answer: redactObservation(answer.body, secrets),
            })
          }
          case "env.status":
            return yield* asJson({
              environmentId,
              root,
              runtimeLaunch: {
                ...runtimeLaunch,
                arguments: gatewayLaunch.args,
                workingDirectory: gatewayLaunch.cwd,
                executableReleaseRoot: productDistribution.releaseRoot,
                productDistributionFile: productDistribution.file,
                productDistributionRoot: productDistribution.root,
              },
              gateway: origin,
              frontEntrance: frontOrigin ?? null,
              gatewayRoot,
              placesSocket: yield* placesSocketOf(gatewayRoot),
              stopped,
              restarting,
              update: yield* updateOnProbation,
              processes: processes(),
              persons: [...persons.keys()],
              clientConfigHome,
              apps: [...apps.values()].map(({ app }) => app.view()),
              output: config.output ?? null,
              spans: spans.status(),
              profile:
                config.profile === undefined
                  ? null
                  : { kind: config.profile, folder: profileFolder },
              sites: (sites?.sites ?? []).map(({ hostname, origin }) => ({
                hostname,
                origin,
                socketOrigin: origin.replace(/^https:/u, "wss:"),
              })),
            })
          case "env.add-person":
            return yield* asJson(
              yield* addPerson(
                (yield* decode(OperationSchemas["env.add-person"])).name,
              ),
            )
          case "env.pair-app":
            return yield* asJson(
              yield* pairApp(yield* decode(OperationSchemas["env.pair-app"])),
            )
          case "env.unpair-app":
            return yield* asJson(
              yield* unpairApp(
                (yield* decode(OperationSchemas["env.unpair-app"])).name,
              ),
            )
          case "env.restart": {
            const value = yield* decode(OperationSchemas["env.restart"])
            return yield* asJson(
              yield* restart(
                value.timeoutMs,
                value.distribution,
                value.certificate,
                value.update,
                value.resetStore,
              ),
            )
          }
          case "env.restore":
            return yield* asJson(
              yield* restoreFromBackup(
                (yield* decode(OperationSchemas["env.restore"])).timeoutMs,
              ),
            )
          case "env.latency": {
            const value = yield* decode(OperationSchemas["env.latency"])
            const timing = yield* commandToModelLatency({
              ...value,
              commands: observations.commands,
              arrivals: yield* model.arrivals,
              arrivalsForgotten: yield* model.arrivalsForgotten,
            })
            const observeWorker = Effect.gen(function* () {
              const taskPids = hostProcessIdsOf(
                yield* taskSnapshot(value.taskId),
              )
              const owned = yield* processControl
                .listWithin(processReadFailed("env.latency"))
                .pipe(Effect.result)
              if (owned._tag === "Failure")
                return {
                  workers: [],
                  reason: `The process listing failed: ${owned.failure.message}`,
                }
              const workers = owned.success.processes.filter((process) =>
                taskPids.has(process.pid),
              )
              return {
                workers,
                reason: `The Task's inspection listed ${taskPids.size} processes, of which ${workers.length} were live.`,
              }
            })
            let observed = yield* observeWorker
            for (
              let read = 1;
              observed.workers.length !== 1 && read < LATENCY_WORKER_READS;
              read++
            ) {
              yield* Effect.sleep(LATENCY_WORKER_PAUSE)
              observed = yield* observeWorker
            }
            const workers = observed.workers
            const worker = {
              identities: workers,
              state:
                workers.length !== 1
                  ? "unavailable"
                  : value.previousProcessId === undefined
                    ? "first_observed"
                    : workers[0]?.processId === value.previousProcessId
                      ? "reused"
                      : "changed",
              ...(workers.length === 1 ? {} : { reason: observed.reason }),
            }
            if (value.series === undefined && value.stretches !== undefined)
              return yield* driverError(
                "invalid_input",
                "Stretches are resolved per series; name a series.",
              )
            const series =
              value.series === undefined ||
              timing.command === undefined ||
              timing.model === undefined ||
              timing.elapsedMs === undefined
                ? null
                : yield* timings.record({
                    series: value.series,
                    correlationId: value.correlationId,
                    requestId: value.requestId,
                    taskId: value.taskId,
                    commandAt: Date.parse(timing.command.at),
                    arrivalAt: Date.parse(timing.model.receivedAt),
                    elapsedMs: timing.elapsedMs,
                    worker: worker.state,
                    stretches: value.stretches ?? [],
                    countSpans: value.countSpans ?? [],
                  })
            return yield* asJson({
              ...timing,
              taskId: value.taskId,
              worker,
              series,
            })
          }
          case "env.timing":
            return yield* asJson(
              yield* timings.summarize(
                yield* decode(OperationSchemas["env.timing"]),
              ),
            )
          case "env.spans": {
            const value = yield* decode(OperationSchemas["env.spans"])
            const read = yield* spans.read(value)
            const limit = value.limit ?? 200
            return yield* asJson({
              ...read.summary,
              exported:
                value.path === undefined
                  ? null
                  : yield* exportSpans(read.matched, value.path, root),
              truncated: read.matched.length > limit,
              spans: read.matched.slice(0, limit),
            })
          }
          case "env.logs": {
            const value = yield* Schema.decodeUnknownEffect(
              OperationSchemas["env.logs"],
            )(command.input)
            if (value.cursor !== undefined && value.cursor > output.length)
              return yield* driverError(
                "invalid_input",
                `The cursor ${value.cursor} is past the ${output.length} lines the Gateway has written.`,
              )
            const limit = value.maxCharacters ?? LOG_TAIL_CHARACTERS
            const entryOf = (start: number, end: number) => {
              const entry = redactText(
                output.slice(start, end).join("\n"),
                secrets,
              )
              return value.match === undefined || entry.includes(value.match)
                ? Option.some(entry)
                : Option.none()
            }
            const lines: string[] = []
            let characters = 0
            let cursor = output.length
            let truncated = false
            const fits = (entry: string) => {
              if (characters + entry.length + 1 <= limit) {
                characters += entry.length + 1
                return true
              }
              truncated = true
              return false
            }
            if (value.cursor === undefined) {
              let end = output.length
              for (let start = output.length - 1; start >= 0; start -= 1) {
                if (
                  start > 0 &&
                  !GATEWAY_LOG_ENTRY_START.test(output[start] ?? "")
                )
                  continue
                const entry = entryOf(start, end)
                end = start
                if (Option.isNone(entry)) continue
                if (!fits(entry.value)) {
                  if (lines.length === 0) lines.push(entry.value.slice(-limit))
                  break
                }
                lines.unshift(entry.value)
              }
            } else {
              for (let start = value.cursor; start < output.length; ) {
                const end = logEntryEnd(start)
                const entry = entryOf(start, end)
                if (Option.isSome(entry) && !fits(entry.value)) {
                  cursor = start
                  if (lines.length === 0) {
                    lines.push(entry.value.slice(0, limit))
                    cursor = end
                  }
                  break
                }
                if (Option.isSome(entry)) lines.push(entry.value)
                start = end
              }
            }
            return yield* asJson({ lines, cursor, truncated })
          }
          case "env.capabilities":
            return yield* asJson({
              environmentId,
              operations: Object.keys(OperationSchemas),
              operationSchemas: Object.fromEntries(
                Object.entries(OperationSchemas).map(([name, schema]) => [
                  name,
                  Schema.toJsonSchemaDocument(schema),
                ]),
              ),
              apiOperations: apiInventory.operations.map((operation) => ({
                operationId: operation.operationId,
                method: operation.method,
                path: operation.path,
              })),
              modelProtocols: [
                "anthropic-messages",
                "openai-responses",
                "openai-chat-completions",
              ],
              processControl: "owned_gateway_and_birth_verified_descendants",
              runtimeIsolation: "separate_process_and_storage",
              networkIsolation: "model_pool_redirect_only",
              physicalMatrix: "use_runtime_capability_operations",
            })
          case "api.describe": {
            const value = yield* decode(OperationSchemas["api.describe"])
            const description = yield* describeApiOperation(value.operationId)
            return yield* asJson({
              operation: description.metadata,
              requestComponents: yield* requestComponents(
                description.metadata.requestSchema ?? null,
                description.components,
              ),
            })
          }
          case "api.schema": {
            const value = yield* decode(OperationSchemas["api.schema"])
            return yield* asJson(apiInventory.components[value.name] ?? null)
          }
          case "api.invoke": {
            const value = yield* decode(OperationSchemas["api.invoke"])
            const result = yield* asJson(yield* actor.invoke(value))
            return yield* selectApiResult(result, value)
          }
          case "api.get":
            return yield* actor.read(yield* decode(OperationSchemas["api.get"]))
          case "inspect":
            return yield* inspect(
              yield* decode(OperationSchemas.inspect),
              person.connection,
            )
          case "inspect.attach":
            return yield* asJson(
              yield* person.attachments.attach(
                yield* decode(OperationSchemas["inspect.attach"]),
              ),
            )
          case "inspect.detach":
            return yield* asJson(
              yield* person.attachments.detach(
                (yield* decode(OperationSchemas["inspect.detach"]))
                  .subscriptionId,
              ),
            )
          case "inspect.status":
            return yield* asJson(yield* person.attachments.status)
          case "socket.open":
            return yield* asJson(
              yield* actor.sockets.open(
                yield* decode(OperationSchemas["socket.open"]),
              ),
            )
          case "socket.close":
            return yield* asJson(
              yield* actor.sockets.close(
                (yield* decode(OperationSchemas["socket.close"])).connectionId,
              ),
            )
          case "socket.status":
            return yield* asJson(yield* actor.sockets.status)
          case "socket.command":
            return yield* asJson(
              yield* actor.sockets.command(
                yield* decode(OperationSchemas["socket.command"]),
              ),
            )
          case "socket.upload":
            return yield* asJson(
              yield* actor.sockets.upload(
                yield* decode(OperationSchemas["socket.upload"]),
              ),
            )
          case "env.site-refs": {
            yield* decode(OperationSchemas["env.site-refs"])
            const github = sites?.sites.find(
              (site) => site.hostname === "github.com",
            )
            if (github === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve the stand-in github.com.",
              )
            return yield* asJson(yield* githubStandinRefs(github.folder))
          }
          case "env.linq": {
            const value = yield* decode(OperationSchemas["env.linq"])
            if (sites?.linq === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve the Linq stand-in; start it with the sites api.linqapp.com, prod.zero-service.linqapp.com and webhook.linqapp.com.",
              )
            return yield* asJson(yield* sites.linq(value))
          }
          case "env.slack": {
            const value = yield* decode(OperationSchemas["env.slack"])
            if (sites?.slack === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve the Slack stand-in; start it with the sites slack.com and mcp.slack.com.",
              )
            return yield* asJson(yield* sites.slack(value))
          }
          case "env.discord": {
            const value = yield* decode(OperationSchemas["env.discord"])
            if (sites?.discord === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve the Discord stand-in; start it with the sites discord.com, gateway.discord.gg and cdn.discordapp.com.",
              )
            return yield* asJson(yield* sites.discord(value))
          }
          case "env.telegram": {
            const value = yield* decode(OperationSchemas["env.telegram"])
            if (sites?.telegram === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve the Telegram stand-in; start it with the site api.telegram.org.",
              )
            return yield* asJson(yield* sites.telegram(value))
          }
          case "env.google": {
            const value = yield* decode(OperationSchemas["env.google"])
            if (sites?.google === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve the Google stand-in; start it with the sites accounts.google.com and oauth2.googleapis.com and the Google MCP hosts it needs.",
              )
            return yield* asJson(yield* sites.google(value))
          }
          case "env.rex":
            return yield* asJson(
              yield* rex.control(yield* decode(OperationSchemas["env.rex"])),
            )
          case "env.outer": {
            const value = yield* decode(OperationSchemas["env.outer"])
            yield* person.outerLogin.pipe(
              Effect.mapError(() =>
                driverError(
                  "operation_failed",
                  "The person's outer login could not be saved for this Gateway.",
                ),
              ),
            )
            return yield* asJson(
              yield* outerCli.control(value, {
                clientConfigHome,
                profile: person.profile,
              }),
            )
          }
          case "env.place-runner":
            return yield* asJson(
              yield* placeRunners.control(
                yield* decode(OperationSchemas["env.place-runner"]),
              ),
            )
          case "env.mcp-events": {
            const value = yield* decode(OperationSchemas["env.mcp-events"])
            const answered = sites?.mcpEvents(value)
            if (answered === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment serves no plain stand-in site to hold MCP events; start it with a site such as events.test.",
              )
            return yield* asJson(answered)
          }
          case "env.tailnet": {
            const value = yield* decode(OperationSchemas["env.tailnet"])
            if (tailnet === undefined)
              return yield* driverError(
                "invalid_input",
                "This environment does not serve a scripted tailnet; start it with tailnet.",
              )
            return yield* asJson(yield* tailnet.control(root, value))
          }
          case "env.request":
            return yield* requestAtAddress({
              value: yield* decode(OperationSchemas["env.request"]),
              gatewayOrigin: origin,
              localSecret: bootstrapSecret,
              tailnet,
            })
          case "env.browse": {
            const value = yield* decode(OperationSchemas["env.browse"])
            const servedSites = sites?.sites ?? []
            if (
              (servedSites.length === 0 || issued === undefined) &&
              !(URL.canParse(value.url) && new URL(value.url).origin === origin)
            )
              return yield* driverError(
                "invalid_input",
                "This environment serves no stand-in sites, so env browse reaches only the Gateway's own origin; start it with sites.",
              )
            return yield* asJson(
              yield* browse({
                value,
                gatewayOrigin: origin,
                sites:
                  issued === undefined
                    ? undefined
                    : {
                        certificateAuthorityPem: issued.certificateAuthorityPem,
                        sites: servedSites,
                      },
              }),
            )
          }
          case "env.site-requests":
            return yield* asJson(
              sites?.requests(
                (yield* decode(OperationSchemas["env.site-requests"])).hostname,
              ) ?? [],
            )
          case "model.script": {
            yield* model.script(
              (yield* decode(OperationSchemas["model.script"])).actions,
            )
            return { configured: true }
          }
          case "model.hold": {
            const value = yield* decode(OperationSchemas["model.hold"])
            yield* value.modelLists === true
              ? model.holdModelLists(value.enabled)
              : model.hold(value.enabled, value.silent)
            return { configured: true }
          }
          case "model.sign-in": {
            const value = yield* decode(OperationSchemas["model.sign-in"])
            if (value.hold !== undefined) yield* model.signIn.hold(value.hold)
            if (value.honour !== undefined)
              yield* model.signIn.honour(value.honour)
            if (value.refuseAccess !== undefined)
              yield* model.signIn.refuseAccess(value.refuseAccess)
            if (value.signInAs !== undefined)
              yield* model.signIn.signInAs(value.signInAs)
            const refreshes = yield* model.signIn.refreshes
            return yield* asJson({
              refreshes,
              refusals: yield* model.signIn.refusals,
              waiting: yield* model.signIn.waiting,
              issued: refreshes.filter((entry) => entry.outcome === "issued")
                .length,
              reused: refreshes.filter((entry) => entry.outcome === "reused")
                .length,
            })
          }
          case "model.cache": {
            const value = yield* decode(OperationSchemas["model.cache"])
            yield* model.cache(value)
            return {
              configured: true,
              enabled: value.enabled,
              scope: value.scope ?? "default",
            }
          }
          case "model.pending": {
            const value = yield* decode(OperationSchemas["model.pending"])
            return yield* asJson(
              selectsModelRequests(value)
                ? yield* readModelRequests(
                    model,
                    value,
                    "held",
                    gatewaysOwnFirst(),
                  )
                : yield* model.pending,
            )
          }
          case "model.rules": {
            const value = yield* decode(OperationSchemas["model.rules"])
            yield* model.rules(value.rules)
            return {
              configured: value.rules.length,
              appliesTo: "future_requests",
            }
          }
          case "model.requests": {
            const value = yield* decode(OperationSchemas["model.requests"])
            return selectsModelRequests(value)
              ? redactObservation(
                  yield* asJson(
                    yield* readModelRequests(
                      model,
                      value,
                      "arrived",
                      gatewaysOwnFirst(),
                    ),
                  ),
                  secrets,
                  Number.POSITIVE_INFINITY,
                )
              : yield* listModelRequests(model, secrets)
          }
          case "model.respond": {
            const value = yield* decode(OperationSchemas["model.respond"])
            if ("requestId" in value) {
              yield* answerModel(value)
              return { responded: true }
            }
            const requestId = yield* nextRequestOf(value)
            yield* answerModel({ requestId, actions: value.actions })
            return { responded: true, requestId }
          }
          case "model.reply": {
            const value = yield* decode(OperationSchemas["model.reply"])
            const actions = yield* replyActions(
              yield* onboardedBindings,
              value.text,
            )
            const messageRequestId = yield* nextRequestOf(value)
            yield* answerModel({
              requestId: messageRequestId,
              actions: actions.message,
            })
            const endRequestId = yield* nextRequestOf(value)
            yield* answerModel({
              requestId: endRequestId,
              actions: actions.end,
            })
            return {
              replied: true,
              requestIds: [messageRequestId, endRequestId],
            }
          }
          case "model.streams": {
            yield* decode(OperationSchemas["model.streams"])
            return yield* asJson({ streams: yield* model.streams })
          }
          case "model.stream": {
            const value = yield* decode(OperationSchemas["model.stream"])
            switch (value.action) {
              case "open": {
                const requestId =
                  "requestId" in value
                    ? value.requestId
                    : yield* nextRequestOf(value)
                type StreamOpenInput = {
                  requestId: string
                  actions?: ReadonlyArray<
                    (typeof OperationSchemas)["model.script"]["Type"]["actions"][number]
                  >
                  emit?: number
                }
                const openInput: StreamOpenInput = { requestId }
                if (value.actions !== undefined)
                  openInput.actions = value.actions
                if (value.emit !== undefined) openInput.emit = value.emit
                return yield* asJson(
                  yield* mapModelError(model.streamOpen(openInput)),
                )
              }
              case "next": {
                type StreamNextInput = { requestId: string; count?: number }
                const nextInput: StreamNextInput = {
                  requestId: value.requestId,
                }
                if (value.count !== undefined) nextInput.count = value.count
                return yield* asJson(
                  yield* mapModelError(model.streamNext(nextInput)),
                )
              }
              case "finish":
                return yield* asJson(
                  yield* mapModelError(
                    model.streamFinish({ requestId: value.requestId }),
                  ),
                )
              case "cut": {
                type StreamCutInput = { requestId: string; error?: boolean }
                const cutInput: StreamCutInput = {
                  requestId: value.requestId,
                }
                if (value.error !== undefined) cutInput.error = value.error
                return yield* asJson(
                  yield* mapModelError(model.streamCut(cutInput)),
                )
              }
            }
          }
          case "model.release": {
            yield* answerModel(yield* decode(OperationSchemas["model.release"]))
            return { released: true }
          }
          case "model.chaos": {
            const value = yield* decode(OperationSchemas["model.chaos"])
            const next =
              value.chaos === undefined
                ? modelChaos.stats()
                : yield* modelChaos.configure(value.chaos)
            return yield* asJson(next)
          }
          case "process.list": {
            const value = yield* decode(OperationSchemas["process.list"])
            const taskProcesses =
              value.taskId === undefined
                ? null
                : hostProcessIdsOf(yield* taskSnapshot(value.taskId))
            const descendants = yield* processControl
              .listWithin(processReadFailed("process.list"))
              .pipe(Effect.result)
            const everyProcess =
              taskProcesses === null &&
              value.parentPid === undefined &&
              value.descendantsOf === undefined
            const excluded = new Set(value.except ?? [])
            const within =
              value.descendantsOf === undefined ||
              descendants._tag !== "Success"
                ? null
                : descendantPids(
                    descendants.success.processes,
                    value.descendantsOf,
                  )
            return yield* asJson(
              descendants._tag === "Success"
                ? {
                    ...descendants.success,
                    processes: [
                      ...(everyProcess ? processes() : []),
                      ...descendants.success.processes
                        .filter(
                          (process) =>
                            (taskProcesses === null ||
                              taskProcesses.has(process.pid)) &&
                            (value.parentPid === undefined ||
                              process.parentPid === value.parentPid) &&
                            (within === null || within.has(process.pid)) &&
                            !excluded.has(process.pid),
                        )
                        .toSorted((left, right) =>
                          within === null ? 0 : left.pid - right.pid,
                        ),
                    ],
                  }
                : {
                    processes: everyProcess ? processes() : [],
                    descendants: {
                      status: "unavailable",
                      reason: descendants.failure.message,
                    },
                  },
            )
          }
          case "env.freeze": {
            const value = yield* decode(OperationSchemas["env.freeze"])
            return yield* lifecycle.withPermits(1)(
              value.state === "frozen"
                ? value.processId === undefined
                  ? processControl.freeze(
                      processReadFailed("env.freeze"),
                      value.descendants !== false,
                    )
                  : processControl.freezeOne(
                      processReadFailed("env.freeze"),
                      value.processId,
                    )
                : processControl.thaw,
            )
          }
          case "process.interrupt": {
            const value = yield* decode(OperationSchemas["process.interrupt"])
            if ("parentPid" in value)
              return yield* lifecycle.withPermits(1)(
                processControl
                  .interruptChildren(
                    value,
                    processReadFailed("process.interrupt"),
                  )
                  .pipe(Effect.flatMap(asJson)),
              )
            return yield* lifecycle.withPermits(1)(
              Effect.gen(function* () {
                if (value.processId !== processId)
                  return yield* asJson(
                    yield* processControl.interrupt(
                      value,
                      processReadFailed("process.interrupt"),
                    ),
                  )
                if (child.exitCode !== null || child.signalCode !== null)
                  return yield* driverError(
                    "unavailable",
                    "The selected owned process is no longer live.",
                  )
                yield* processControl.list.pipe(Effect.ignore)
                child.kill(value.signal)
                return { delivered: true, processId, signal: value.signal }
              }),
            )
          }
          case "verify.effect":
            return yield* check(
              yield* decode(OperationSchemas["verify.effect"]),
            )
          case "wait": {
            const value = yield* decode(OperationSchemas.wait)
            let lastObservation: Schema.Json = null
            let lastRefusal: Schema.Json = null
            const seenRefusals = new Set<number>()
            let pausesTaken = 0
            const pauseBeforeNextRead = Effect.suspend(() => {
              const pause =
                value.kind === "api" ? apiWaitPause(pausesTaken) : "100 millis"
              pausesTaken += 1
              return Effect.sleep(pause)
            })
            let unreadableTable: DriverError | null = null
            let logFrom = value.kind === "log" ? (value.after ?? 0) : 0
            let steady: {
              readonly observed: Schema.Json
              readonly since: number
            } | null = null
            const readProcessCondition = (
              condition: Extract<typeof value, { readonly kind: "process" }>,
            ) =>
              Effect.gen(function* () {
                if ("processId" in condition) {
                  const owned = (yield* processControl.list).processes
                  const met: Schema.Json | null = owned.some(
                    (process) => process.processId === condition.processId,
                  )
                    ? null
                    : { processId: condition.processId, ended: true }
                  return { observed: yield* asJson(owned), met }
                }
                if ("descendantsOf" in condition) {
                  const owned = (yield* processControl.list).processes
                  const within = descendantPids(owned, condition.descendantsOf)
                  const excluded = new Set(condition.except ?? [])
                  const processes = owned
                    .filter(
                      (process) =>
                        within.has(process.pid) && !excluded.has(process.pid),
                    )
                    .toSorted((left, right) => left.pid - right.pid)
                  const observed = yield* asJson({ processes })
                  return {
                    observed,
                    met:
                      processes.length > 0 === condition.present
                        ? observed
                        : null,
                  }
                }
                const snapshot = yield* taskSnapshot(condition.taskId)
                const held = hostProcessIdsOf(snapshot)
                const processes = (yield* processControl.list).processes.filter(
                  (process) => held.has(process.pid),
                )
                const met: Schema.Json | null =
                  processes.length > 0 === condition.present
                    ? yield* asJson({ taskId: condition.taskId, processes })
                    : null
                return {
                  observed: yield* asJson({
                    task: portableSnapshot(snapshot),
                    processes,
                  }),
                  met,
                }
              })
            if (
              value.kind === "api" &&
              !GATEWAY_API_OPERATION_INVENTORY.some(
                (operation) =>
                  operation.operationId === value.query.operationId &&
                  operation.consequenceClass === "read",
              )
            )
              return yield* driverError(
                "invalid_input",
                "Repeated API waits require an operation declared read-only in the Gateway inventory.",
              )
            return yield* Effect.gen(function* () {
              for (;;) {
                if (value.kind === "api") {
                  const result = yield* asJson(
                    yield* actor.invoke(value.query).pipe(
                      Effect.catch((error) =>
                        Effect.gen(function* () {
                          if (
                            !(error instanceof ApiClientError) ||
                            error.status === undefined ||
                            !value.retryStatuses?.some(
                              (status) => status === error.status,
                            )
                          )
                            return yield* Effect.fail(error)
                          lastRefusal = {
                            status: error.status,
                            code: error.code,
                            refusalCode: error.refusalCode ?? null,
                            message: error.refusalMessage ?? error.message,
                          }
                          if (!seenRefusals.has(error.status)) {
                            seenRefusals.add(error.status)
                            yield* observations.append("wait_refused", {
                              gateway: command.gateway ?? "first",
                              ...(command.app === undefined
                                ? { person: command.person ?? FIRST_PERSON }
                                : { app: command.app }),
                              operation: value.query.operationId,
                              refusal: lastRefusal,
                            })
                          }
                          return null
                        }),
                      ),
                    ),
                  )
                  if (result === null) {
                    lastObservation = lastRefusal
                    yield* pauseBeforeNextRead
                    continue
                  }
                  const selected = yield* selectApiResult(result, value.query)
                  lastObservation = selected
                  const observed = yield* selectJson(selected, value.pointer)
                  const expected = value.expect
                  const same = Schema.toEquivalence(Schema.Json)
                  if (
                    "present" in expected
                      ? (observed !== null) === expected.present
                      : "contains" in expected
                        ? typeof observed === "string"
                          ? typeof expected.contains === "string" &&
                            observed.includes(expected.contains)
                          : Array.isArray(observed) &&
                            observed.some((member) =>
                              same(member, expected.contains),
                            )
                        : same(observed, expected.equals)
                  ) {
                    if (value.steadyForMs === undefined) return selected
                    const now = yield* Clock.currentTimeMillis
                    if (steady === null || !same(steady.observed, observed))
                      steady = { observed, since: now }
                    else if (now - steady.since >= value.steadyForMs)
                      return selected
                  } else steady = null
                }
                if (value.kind === "attempt") {
                  const snapshot = yield* taskSnapshot(
                    value.taskId,
                    value.attemptId,
                  )
                  lastObservation = yield* asJson(portableSnapshot(snapshot))
                  if (
                    snapshot.attempt?.endedAt !== null &&
                    snapshot.attempt !== null
                  )
                    return yield* asJson(portableSnapshot(snapshot))
                }
                if (value.kind === "model") {
                  const matched = (yield* model.pending).filter(
                    (request) =>
                      value.match === undefined ||
                      matchesConversation(request.conversation, value.match),
                  )
                  const pending =
                    value.taskId === undefined || matched.length === 0
                      ? matched
                      : yield* requestsOfTask(
                          value.taskId,
                          matched,
                          value.count ?? 1,
                        )
                  lastObservation = yield* asJson(pending)
                  if (pending.length >= (value.count ?? 1))
                    return yield* asJson(pending)
                }
                if (value.kind === "task") {
                  const snapshot = yield* taskSnapshot(value.taskId)
                  lastObservation = yield* asJson(portableSnapshot(snapshot))
                  if (
                    snapshot.task.outcome !== null ||
                    (value.settled !== true &&
                      snapshot.task.lifecycle === "done")
                  )
                    return yield* asJson(portableSnapshot(snapshot))
                }
                if (value.kind === "process") {
                  const read = yield* readProcessCondition(value).pipe(
                    Effect.catchIf(
                      (error): error is DriverError =>
                        error instanceof DriverError &&
                        error.code === "unavailable",
                      (error) =>
                        Effect.gen(function* () {
                          if (unreadableTable === null)
                            yield* observations.append("wait_read_failed", {
                              condition: command.input,
                              failure: {
                                code: error.code,
                                message: error.message,
                              },
                            })
                          unreadableTable = error
                          lastObservation = { unreadable: error.message }
                          return null
                        }),
                    ),
                  )
                  if (read !== null) {
                    unreadableTable = null
                    lastObservation = read.observed
                    if (read.met !== null) return read.met
                  }
                }
                if (value.kind === "socket") {
                  const read = yield* actor.sockets.received(value)
                  lastObservation = yield* asJson(read.connection)
                  if (read.frame !== null) return yield* asJson(read)
                  if (read.connection.state === "closed")
                    return yield* driverError(
                      "unavailable",
                      `The runtime socket connection closed before a ${value.type} event arrived.`,
                    )
                }
                if (value.kind === "sign-in") {
                  const waiting = yield* model.signIn.waiting
                  lastObservation = { waiting }
                  if (waiting >= value.waiting) return { waiting }
                }
                if (value.kind === "log") {
                  const read = logEntriesHolding(value.match, logFrom)
                  logFrom = read.next
                  lastObservation = { cursor: output.length }
                  if (read.lines.length > 0)
                    return yield* asJson({
                      lines: read.lines,
                      cursor: output.length,
                    })
                }
                if (value.kind === "update") {
                  const update = yield* updateOnProbation
                  lastObservation = update
                  if (update === null)
                    return yield* driverError(
                      "invalid_input",
                      "This Gateway runs no update on probation, so it has no update to ask to keep.",
                    )
                  if (update.keepRequested) return update
                }
                if (value.kind === "effect") {
                  const result = yield* check(value.check)
                  lastObservation = result
                  if (
                    Schema.is(
                      Schema.Struct({ status: Schema.Literal("passed") }),
                    )(result)
                  )
                    return result
                }
                yield* pauseBeforeNextRead
              }
            }).pipe(
              Effect.timeoutOrElse({
                duration: `${value.timeoutMs} millis`,
                orElse: () =>
                  Effect.gen(function* () {
                    if (value.kind === "process" && unreadableTable !== null) {
                      const last = yield* readProcessCondition(value)
                      lastObservation = last.observed
                      if (last.met !== null) return last.met
                    }
                    yield* observations.append("wait_deadline", {
                      condition: command.input,
                      lastObservation,
                      gatewayLogs: recentOutput(8192),
                    })
                    return yield* driverError(
                      "deadline_exceeded",
                      `The ${value.kind} wait did not reach its checkpoint.`,
                    )
                  }),
              }),
            )
          }
          case "env.record": {
            const value = yield* decode(OperationSchemas["env.record"])
            if (value.path === null) yield* observations.stopRecording
            else yield* observations.startRecording(value.path, value.maxBytes)
            return yield* asJson((yield* observations.report).coverage)
          }
          case "env.report": {
            const value = yield* decode(OperationSchemas["env.report"])
            return yield* asJson(
              value.path === undefined
                ? yield* observations.report
                : yield* observations.export(value.path),
            )
          }
          case "env.events": {
            const value = yield* decode(OperationSchemas["env.events"])
            return yield* asJson(yield* observations.events(value.after ?? 0))
          }
          case "env.stop": {
            const value = yield* decode(OperationSchemas["env.stop"])
            const report = yield* stop
            return yield* asJson(
              value.report === undefined
                ? report
                : yield* observations.export(value.report),
            )
          }
          case "scenario.checkpoint": {
            const value = yield* decode(OperationSchemas["scenario.checkpoint"])
            yield* observations.append(value.kind, value)
            return { recorded: true }
          }
          default:
            return yield* driverError(
              "invalid_input",
              `Unknown driver operation ${command.operation}.`,
            )
        }
      })
    return {
      environmentId,
      machineId,
      stop,
      stopGateway,
      quitGateway,
      link,
      relays,
      origin,
      frontPort,
      shared: {
        environmentId,
        served:
          issued === undefined
            ? undefined
            : { issued, certificateAuthorityFile, sites },
        model,
        modelChaos,
        modelClock,
        tailnet,
        observations,
        secrets,
        nonModelSecrets,
        taskFolderReaders,
      },
      gatewayHealth: () => ({
        running:
          !stopped && child.exitCode === null && child.signalCode === null,
        stopped,
        exitCode: child.exitCode,
        signalCode: child.signalCode,
        root: gatewayRoot,
        recentLogs: recentOutput(16_384),
      }),
      clockBridge: {
        ...clockBridge,
        advance: (byMs: number) =>
          clockBridge.advance(byMs).pipe(Effect.tap(() => signInAfterClock)),
      },
      vouch: (name: string, input: Parameters<PairedApp["vouch"]>[0]) =>
        Effect.gen(function* () {
          const app = yield* appOf(name)
          return yield* app.vouch(input)
        }),
      backups: config.backups !== undefined,
      backupFolder: backupFolder(path, root),
      disk: () => ({ root: gatewayRoot, wrap }),
      session: () => ({
        token: firstPerson.connection.token,
        user: firstSignIn.data.user,
      }),
      credentials: (person?: string) => passwords.get(person ?? FIRST_PERSON),
      pairOverview: () =>
        requestJson({
          url: `${origin}/gateway/v1/computers/pair`,
          headers: { authorization: `Bearer ${firstPerson.connection.token}` },
        }),
      removeComputer: (computerId: string) =>
        requestJson({
          url: `${origin}/gateway/v1/computers/pair/remove`,
          method: "POST",
          headers: { authorization: `Bearer ${firstPerson.connection.token}` },
          body: { computerId },
        }),
      makeDevicePairing: (kind: DevicePairingKind, personLabel?: string) =>
        Effect.gen(function* () {
          const person = yield* personOf({
            operation: "env.pair",
            input: {},
            ...(personLabel === undefined ? {} : { person: personLabel }),
          })
          return yield* requestJson({
            url: `${origin}/gateway/v1/internal/users/me/device-pairings`,
            method: "POST",
            headers: { authorization: `Bearer ${person.connection.token}` },
            body: { kind },
          })
        }),
      observations,
      execute: (command: DriverCommand) => {
        const addressed: Record<string, string> = {}
        if (command.gateway !== undefined) addressed.gateway = command.gateway
        if (command.person !== undefined) addressed.person = command.person
        if (command.app !== undefined) addressed.app = command.app
        return observations
          .append("operation_requested", {
            operation: command.operation,
            input: command.input,
            ...addressed,
          })
          .pipe(
            Effect.andThen(execute(command)),
            Effect.tap((result) =>
              observations.append("operation_observed", {
                operation: command.operation,
                ...addressed,
                result: [
                  "env.events",
                  "env.logs",
                  "env.report",
                  "env.stop",
                  "env.capabilities",
                ].includes(command.operation)
                  ? { returned: true }
                  : result,
              }),
            ),
            Effect.tapError((error) =>
              observations.append("operation_failed", {
                operation: command.operation,
                input: command.input,
                ...addressed,
                failure: {
                  code:
                    error instanceof DriverError
                      ? error.code
                      : "operation_failed",
                  message: error.message,
                },
              }),
            ),
          )
      },
    }
  })
}
