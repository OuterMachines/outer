import {
  placeError,
  type PlaceError,
  type PlaceProcessOwner,
} from "#services/place/service"
import {
  Context,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  type Scope,
} from "effect"
import { createHash } from "node:crypto"
import type * as Net from "node:net"
import { userInfo } from "node:os"

const LOCAL_PLACE_HUB_WAIT = Duration.seconds(30)
const LOCAL_PLACE_HUB_OWNER_WAIT = Duration.seconds(10)
const DARWIN_USER_TEMP_DIR = 65_537
const CONFSTR_BYTES = 1_024

export const LOCAL_PLACES_SOCKET_NAME = "s"

const withoutTrailingSlashes = (folder: string) => folder.replace(/\/+$/u, "")

const darwinUserTemporaryFolder = Effect.tryPromise(async () => {
  const { dlopen, FFIType, ptr } = await import("bun:ffi")
  const library = dlopen("/usr/lib/libSystem.B.dylib", {
    confstr: {
      args: [FFIType.i32, FFIType.ptr, FFIType.u64],
      returns: FFIType.u64,
    },
  })
  const buffer = Buffer.alloc(CONFSTR_BYTES)
  const length = Number(
    library.symbols.confstr(DARWIN_USER_TEMP_DIR, ptr(buffer), CONFSTR_BYTES),
  )
  library.close()
  return length > 1 && length <= CONFSTR_BYTES
    ? [buffer.toString("utf8", 0, length - 1)]
    : []
}).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

const passwordHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const uid = String(process.getuid?.() ?? -1)
  const entries = yield* fs.readFileString("/etc/passwd")
  const entry = entries
    .split("\n")
    .map((line) => line.split(":"))
    .find((fields) => fields.length >= 7 && fields[2] === uid)
  return entry?.[5]
}).pipe(Effect.orElseSucceed(() => undefined))

const linuxUserFolders = Effect.gen(function* () {
  const home = yield* passwordHome
  return [
    process.env.XDG_RUNTIME_DIR,
    process.env.XDG_CACHE_HOME,
    home === undefined ? undefined : `${home}/.cache`,
    `${userInfo().homedir}/.cache`,
  ].filter(
    (folder): folder is string =>
      folder !== undefined && folder.startsWith("/"),
  )
})

const perUserFolders: Effect.Effect<
  ReadonlyArray<string>,
  never,
  FileSystem.FileSystem
> = process.platform === "darwin"
  ? darwinUserTemporaryFolder
  : process.platform === "linux"
    ? linuxUserFolders
    : Effect.succeed([])

export const localPlacesFolderCandidates = (runtimeRoot: string) =>
  perUserFolders.pipe(
    Effect.map((parents) => {
      const name = `outer-places-${createHash("sha256").update(runtimeRoot).digest("hex").slice(0, 16)}`
      return [
        `${withoutTrailingSlashes(runtimeRoot)}/places`,
        ...new Set(
          parents.map((parent) => `${withoutTrailingSlashes(parent)}/${name}`),
        ),
      ]
    }),
  )

export type LocalPlaceFence = {
  readonly leaseId: string
  readonly epoch: number
}

export type LocalPlaceInstance = {
  readonly instanceId: string
  readonly folder: string
  readonly processId: number
  readonly birthIdentity: string
  readonly executablePath: string
  readonly instanceKey: string | null
  readonly fence: LocalPlaceFence
  readonly openStream: Effect.Effect<Net.Socket, PlaceError>
}

export type LocalPlaceMinted = {
  readonly instanceId: string
  readonly credential: string
}

export type LocalPlaceDialIn = LocalPlaceMinted & {
  readonly handoverSocketPath: string
  readonly notifySocketPath: string
  readonly jobSocketPath?: string
  readonly relaySocketPath: string
}

export type LocalPlaceDialInFence = {
  readonly leaseId: string
  readonly epoch: number
  readonly tokenHash: string
}

export type LocalPlaceProcessRole =
  | "runner"
  | "command-host"
  | "command"
  | "tool-server"
  | "bridge"
  | "other"

export type LocalPlaceProcessRecord = {
  readonly instanceId: string
  readonly processRef: string
  readonly role: LocalPlaceProcessRole
  readonly withinRef: string | null
  readonly owner: PlaceProcessOwner | undefined
  readonly serverKey?: string
}

export type LocalPlaceOutputChannel = "stdout" | "stderr"

export type LocalPlaceSpool = {
  readonly offsets: { readonly stdout: number; readonly stderr: number }
  readonly append: (
    channel: LocalPlaceOutputChannel,
    payload: Uint8Array,
  ) => Effect.Effect<void, PlaceError>
  readonly skipped: (
    channel: LocalPlaceOutputChannel,
    bytes: number,
  ) => Effect.Effect<void, PlaceError>
}

export type LocalPlaceProcessSettled = {
  readonly instanceId: string
  readonly processRef: string
  readonly state: "jobs" | "exited" | "ended"
  readonly exit?: unknown
  readonly reason?: string
}

export type LocalPlaceRelayDescriptors = {
  readonly egress: number | undefined
  readonly api: number | undefined
}

export type LocalPlaceRelayHandlers = {
  readonly egress: (socket: Net.Socket) => void
  readonly api: (socket: Net.Socket) => void
  readonly adopt: (
    descriptors: LocalPlaceRelayDescriptors,
  ) => Effect.Effect<void, PlaceError>
  readonly release: Effect.Effect<void>
}

export type LocalPlaceRelayLaunch = {
  readonly launchId: string
  readonly taskId: string
  readonly secret: string
  readonly restore: string
}

export type LocalPlaceRelayRestorer = (input: {
  readonly relayId: string
  readonly port: number
  readonly socketPath: string | null
  readonly launches: ReadonlyArray<LocalPlaceRelayLaunch>
}) => Effect.Effect<
  {
    readonly handlers: LocalPlaceRelayHandlers
    readonly launches: ReadonlyMap<string, Effect.Effect<void>>
  },
  PlaceError,
  Scope.Scope
>

export type LocalPlaceExecLaunch = {
  readonly launchId: string
  readonly taskId: string
  readonly key: string
  readonly secret: string
  readonly restore: string
}

export type LocalPlaceExecLaunchRestorer = {
  readonly restore: (input: {
    readonly instance: LocalPlaceInstance
    readonly launch: LocalPlaceExecLaunch
    readonly holdPort: (port: number) => void
  }) => Effect.Effect<void, PlaceError, Scope.Scope>
  readonly end: (input: {
    readonly instance: LocalPlaceInstance
    readonly restore: string
    readonly othersKept: ReadonlyArray<string>
    readonly egressPortsHeld: Set<number>
  }) => Effect.Effect<void, PlaceError>
}

export type LocalPlaceHubApi = {
  readonly socketPath: string
  readonly mint: (input: {
    readonly folder: string
    readonly executablePath: string
    readonly instanceKey: string | null
  }) => Effect.Effect<LocalPlaceMinted, PlaceError>
  readonly launched: (input: {
    readonly instanceId: string
    readonly processId: number
    readonly birthIdentity: string
  }) => Effect.Effect<void, PlaceError>
  readonly connected: (
    instanceId: string,
  ) => Effect.Effect<LocalPlaceInstance, PlaceError>
  readonly dialIn: (input: {
    readonly jobSocket?: boolean
    readonly owner: string
    readonly instanceKey: string
  }) => Effect.Effect<LocalPlaceDialIn, PlaceError>
  readonly retireJob: (reservationId: string) => Effect.Effect<boolean>
  readonly ownsJobRelay: (input: {
    readonly instanceId: string
    readonly reservationId: string
    readonly providerId: string
    readonly socketPath: string
  }) => Effect.Effect<boolean>
  readonly dialInConnected: (
    instanceId: string,
    within?: Duration.Duration,
  ) => Effect.Effect<LocalPlaceDialInFence, PlaceError>
  readonly rotateDialIn: (
    instanceId: string,
  ) => Effect.Effect<LocalPlaceDialInFence, PlaceError>
  readonly takeAdopted: (
    instanceKey: string,
  ) => Effect.Effect<Option.Option<LocalPlaceInstance>>
  readonly resumeDialIn: (instanceKey: string) => Effect.Effect<
    {
      readonly instanceId: string
      readonly relaySocketPath: string
      readonly fence: LocalPlaceDialInFence
    } | null,
    PlaceError
  >
  readonly takeKeptServer: (input: {
    readonly instanceId: string
    readonly key: string
  }) => Effect.Effect<Option.Option<string>>
  readonly end: (instanceId: string, reason: string) => Effect.Effect<void>
  readonly quietForMs: (instanceId: string) => Effect.Effect<number>
  readonly recordProcess: (
    record: LocalPlaceProcessRecord,
  ) => Effect.Effect<void, PlaceError>
  readonly processSettled: (
    settled: LocalPlaceProcessSettled,
  ) => Effect.Effect<void>
  readonly reownProcess: (input: {
    readonly instanceId: string
    readonly processRef: string
    readonly owner: PlaceProcessOwner
  }) => Effect.Effect<void>
  readonly outputSpool: (input: {
    readonly instanceId: string
    readonly processRef: string
  }) => Effect.Effect<LocalPlaceSpool, PlaceError, Scope.Scope>
  readonly owns: (input: {
    readonly processId: number
    readonly birthIdentity: string
  }) => Effect.Effect<boolean>
  readonly serveRelays: (input: {
    readonly relayId: string
    readonly handlers: LocalPlaceRelayHandlers
  }) => Effect.Effect<void, never, Scope.Scope>
  readonly relayListen: (
    instanceId: string,
    relay: {
      readonly relayId: string
      readonly port: number
      readonly socketPath: string | null
    },
  ) => Effect.Effect<void, PlaceError>
  readonly keepRelayLaunch: (
    input: LocalPlaceRelayLaunch & { readonly relayId: string },
  ) => Effect.Effect<void, PlaceError, Scope.Scope>
  readonly restoreRelaysWith: (
    restorer: LocalPlaceRelayRestorer,
  ) => Effect.Effect<void>
  readonly keepExecLaunch: (
    input: LocalPlaceExecLaunch & { readonly instanceId: string },
  ) => Effect.Effect<void, PlaceError, Scope.Scope>
  readonly takeExecLaunch: (input: {
    readonly instanceId: string
    readonly taskId: string
    readonly key: string
  }) => Effect.Effect<Option.Option<LocalPlaceExecLaunch>>
  readonly restoreExecLaunchesWith: (
    restorer: LocalPlaceExecLaunchRestorer,
  ) => Effect.Effect<void>
  readonly execEgressPortsOf: (instanceId: string) => Effect.Effect<Set<number>>
}

export const LocalPlaceHub = Context.Reference<
  Deferred.Deferred<LocalPlaceHubApi>
>("@outer/services/LocalPlaceHub", {
  defaultValue: () => Deferred.makeUnsafe<LocalPlaceHubApi>(),
})

export const GatewayPlacesFolders = Context.Reference<
  Ref.Ref<ReadonlyArray<string>>
>("@outer/services/GatewayPlacesFolders", {
  defaultValue: () => Ref.makeUnsafe<ReadonlyArray<string>>([]),
})

export type LocalPlacesStop = "running" | "silent" | "quit"

export const LocalPlacesStopping = Context.Reference<Ref.Ref<LocalPlacesStop>>(
  "@outer/services/LocalPlacesStopping",
  { defaultValue: () => Ref.makeUnsafe<LocalPlacesStop>("running") },
)

export const markLocalPlacesStopping = (how: "silent" | "quit") =>
  Effect.gen(function* () {
    yield* Ref.update(yield* LocalPlacesStopping, (current) =>
      current === "quit" ? current : how,
    )
  })

export const localPlacesStopSilently = Effect.gen(function* () {
  return (yield* Ref.get(yield* LocalPlacesStopping)) === "silent"
})

export const onlyWhenQuitting = <E, R>(step: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    if ((yield* Ref.get(yield* LocalPlacesStopping)) !== "quit") return
    yield* step
  })

export const unlessStoppingSilently = <E, R>(step: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    if (yield* localPlacesStopSilently) return
    yield* step
  })

export const localPlaceHub = Effect.gen(function* () {
  return yield* Deferred.await(yield* LocalPlaceHub).pipe(
    Effect.timeoutOrElse({
      duration: LOCAL_PLACE_HUB_WAIT,
      orElse: () =>
        Effect.fail(
          placeError({
            code: "profile_unavailable",
            message: `This computer's Gateway did not open its socket for local places within ${Duration.format(LOCAL_PLACE_HUB_WAIT)}, so no exec server could start.`,
          }),
        ),
    }),
  )
})

export const gatewayPlacesFolders = Effect.gen(function* () {
  return yield* Ref.get(yield* GatewayPlacesFolders)
})

export const heldByLocalPlaces = (input: {
  readonly processId: number
  readonly birthIdentity: string
}) =>
  Effect.gen(function* () {
    const hub = yield* Deferred.await(yield* LocalPlaceHub).pipe(
      Effect.timeoutOption(LOCAL_PLACE_HUB_OWNER_WAIT),
    )
    return Option.isSome(hub) && (yield* hub.value.owns(input))
  })
