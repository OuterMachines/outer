import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  JOIN_DEFAULT_PORT,
  type JoinListenerView,
} from "@outer/gate/contracts/joined-place"
import { placeError, type PlaceError } from "@outer/services/place"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schedule,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import { createHash, randomBytes } from "node:crypto"
import * as Net from "node:net"
import * as Os from "node:os"
import * as Tls from "node:tls"
import type { ComputerAddressRouteKind } from "@outer/gate/contracts/computer-addresses"
import { ComputerAddresses } from "#outer/computers/computer-addresses"
import { isLoopbackHostname } from "#outer/computers/network-address"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { NetworkOptions } from "#outer/network-options/service"
import { announceSpacePlacesChanged } from "#outer/execution-host/offered-places-announcement"
import {
  decodeJoinOpening,
  encodeJoinFrame,
  encodeJoinToken,
  FOLDER_REOPEN_CAPABILITY,
  FOLDER_TAKE_OVER_CAPABILITY,
  JOIN_NAME_CHARACTERS,
  type JoinHello,
  joinHelloRefusal,
  joinRuntimeRootRefusal,
  type JoinResume,
  type JoinStream,
  type JoinToPlace,
  shownJoinText,
} from "#outer/joined-places/join-wire"
import {
  machineWords,
  placeArchiveAddress,
  placeInstallCommand,
  placeRelease,
  type PlaceMachine,
  gatewayRuntime,
  runtimeForMachine,
  runtimeMissingSentence,
} from "#outer/joined-places/place-runtime"
import {
  installPlaceFence,
  makePlaceLink,
  PLACE_FENCE_WAIT,
  PLACE_OPENING_WAIT_MS,
  type PlaceLink,
  readPlaceOpening,
  refuseConnection,
} from "#outer/joined-places/place-link"
import {
  forgetJoinedPlaceSessionsOf,
  forgetJoinTokens,
  insertJoinToken,
  insertJoinedPlace,
  joinListenerOfHost,
  joinListeners,
  joinTokenById,
  joinTokenBySecretHash,
  joinTokensOfSpace,
  joinTokensOfSpacesOrPerson,
  joinedPlaceByInstance,
  joinedPlaceByPlaceId,
  joinedPlacesOfSpace,
  joinedPlacesOfToken,
  liveJoinedPlaces,
  nextPlaceSessionEpoch,
  revokeJoinToken,
  saveJoinListener,
  setJoinedPlaceFence,
  setJoinedPlaceState,
  spendJoinTokenUse,
  unrevokedJoinTokens,
  type JoinTokenRecord,
  type JoinedPlaceRecord,
} from "#outer/joined-places/repository"

const JOIN_TOKEN_DEFAULT_DAYS = 7
const JOIN_TOKEN_MAXIMUM_DAYS = 90
export const JOINED_PLACE_RESUME_WINDOW = Duration.minutes(15)
export const JOINED_PLACE_ANSWER_WITHIN_MS = 30_000
const JOINED_PLACE_SPARES = 2
const DAY_MS = 86_400_000
const CERTIFICATE_WAIT = Duration.seconds(10)
const SWEEP_EVERY = Duration.seconds(30)
const SLUG_LIMIT = 48
const JOIN_CONNECTIONS = 1_024
const HOSTNAME_CHARACTERS = 255
const PLACE_ID_SUFFIX_BYTES = 8
const PLACE_SESSION_SCOPE = "joined-places"

export class JoinedPlaceRefused extends Data.TaggedError("JoinedPlaceRefused")<{
  readonly code:
    | "invalid_input"
    | "not_found"
    | "address_needed"
    | "unavailable"
  readonly message: string
}> {}

export type JoinedPlaceFence = {
  readonly leaseId: string
  readonly epoch: number
  readonly tokenHash: string
}

const JoinedPlaceFenceSchema = Schema.Struct({
  leaseId: Schema.String,
  epoch: Schema.Number,
  tokenHash: Schema.String,
})
const decodeFence = Schema.decodeUnknownSync(
  Schema.fromJsonString(JoinedPlaceFenceSchema),
)
const decodeLabels = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
)

export type JoinedPlace = {
  readonly instanceId: string
  readonly tokenId: string
  readonly spaceId: string
  readonly placeId: string
  readonly name: string
  readonly labels: Readonly<Record<string, string>>
  readonly platform: "linux" | "macos"
  readonly architecture: "arm64" | "x64"
  readonly asRoot: boolean
  readonly workspaceRoot: string
  readonly runtimeRoot: string | null
  readonly runtimes: ReadonlyArray<string>
  readonly reopensFolders: boolean
  readonly takesOverFolders: boolean
  readonly ephemeral: boolean
  readonly state: "running" | "away" | "gone"
  readonly joinedAtMillis: number
  readonly seenAtMillis: number
  readonly goneAtMillis: number | null
  readonly goneReason: string | null
  readonly fence: JoinedPlaceFence
}

export type JoinTokenView = {
  readonly tokenId: string
  readonly spaceId: string
  readonly address: string
  readonly usesAllowed: number | null
  readonly usesSpent: number
  readonly madeAtMillis: number
  readonly expiresAtMillis: number
  readonly revokedAtMillis: number | null
  readonly state: "live" | "expired" | "used_up" | "revoked"
  readonly placesJoined: number
  readonly placesRunning: number
}

type JoinAddressChoice = {
  readonly address: string
  readonly label: string
  readonly network: "tailnet" | "local_network" | "this_computer" | "other"
  readonly heldByOuter: boolean
}

type MadeJoinToken = {
  readonly token: JoinTokenView
  readonly secret: string
  readonly joinCommand: string
  readonly installCommand: string
}

const joinInstallCommand = (joinAddress: string | undefined) =>
  Effect.gen(function* () {
    const runtime = yield* gatewayRuntime
    return placeInstallCommand(
      yield* placeRelease({
        version: Option.match(runtime, {
          onNone: () => "latest",
          onSome: (named) => named.identity.releaseVersion,
        }),
        joinAddress,
      }),
    )
  })

type Live = {
  readonly links: Map<string, PlaceLink>
  readonly runtimeRoots: Map<string, string>
  readonly runtimes: Map<string, ReadonlyArray<string>>
  readonly capabilities: Map<string, ReadonlyArray<string>>
  readonly gone: Map<string, Deferred.Deferred<void>>
  readonly admissions: Map<string, Semaphore.Semaphore>
  readonly changed: SubscriptionRef.SubscriptionRef<number>
}

type JoinedPlacesControl = {
  readonly reconcile: Effect.Effect<void>
  readonly release: (instanceId: string, reason: string) => Effect.Effect<void>
  readonly quit: (reason: string) => Effect.Effect<number>
  readonly publish: Effect.Effect<void>
  readonly listeners: Effect.Effect<ReadonlyArray<JoinListenerView>>
  readonly certificate: Effect.Effect<
    { readonly sha256: string },
    JoinedPlaceRefused
  >
  readonly wanted: Effect.Effect<ReadonlySet<string>>
}

type JoinedPlacesApi = {
  readonly live: Live
  readonly control: Deferred.Deferred<JoinedPlacesControl>
  readonly running: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<string, JoinedPlace>
  >
  readonly placeOf: (
    placeId: string,
  ) => Effect.Effect<Option.Option<JoinedPlace>>
  readonly openStream: (
    instanceId: string,
  ) => Effect.Effect<Net.Socket, PlaceError>
  readonly ended: (instanceId: string) => Effect.Effect<void>
}

export class JoinedPlaces extends Context.Service<
  JoinedPlaces,
  JoinedPlacesApi
>()("@outer/distro/JoinedPlaces") {}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

const randomText = (bytes: number) =>
  Effect.sync(() => randomBytes(bytes).toString("base64url"))

const joinedPlaceOf = (record: JoinedPlaceRecord): JoinedPlace => ({
  instanceId: record.instanceId,
  tokenId: record.tokenId,
  spaceId: record.spaceId,
  placeId: record.placeId,
  name: record.name,
  labels: decodeLabels(record.labelsJson),
  platform: record.platform,
  architecture: record.architecture,
  asRoot: record.asRoot,
  workspaceRoot: record.workspaceRoot,
  runtimeRoot: null,
  runtimes: [],
  reopensFolders: false,
  takesOverFolders: false,
  ephemeral: record.ephemeral,
  state: record.state,
  joinedAtMillis: record.joinedAtMillis,
  seenAtMillis: record.seenAtMillis,
  goneAtMillis: record.goneAtMillis,
  goneReason: record.goneReason,
  fence: decodeFence(record.fenceJson),
})

const tokenState = (
  token: JoinTokenRecord,
  now: number,
): JoinTokenView["state"] => {
  if (token.revokedAtMillis !== null) return "revoked"
  if (token.expiresAtMillis <= now) return "expired"
  if (token.usesAllowed !== null && token.usesSpent >= token.usesAllowed)
    return "used_up"
  return "live"
}

const hostPort = (address: string) => {
  const separator = address.lastIndexOf(":")
  return {
    host: address.slice(0, separator).replace(/^\[|\]$/gu, ""),
    port: Number(address.slice(separator + 1)),
  }
}

const SIGNAL_CAUSE = /^[a-z ]+ signal received$/u

const leftReason = (reason: string) =>
  SIGNAL_CAUSE.test(reason) ? "its job ended" : `it left: ${reason}`

const addressText = (host: string, port: number) =>
  Net.isIP(host) === 6 ? `[${host}]:${String(port)}` : `${host}:${String(port)}`

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, SLUG_LIMIT)
    .replace(/-+$/gu, "")

const placeNameOf = (hello: JoinHello) => {
  const given = shownJoinText(hello.name, JOIN_NAME_CHARACTERS)
  if (given !== "") return given
  const labels = hello.labels ?? {}
  const repository = labels["GITHUB_REPOSITORY"]
  const run = labels["GITHUB_RUN_ID"]
  if (repository !== undefined && run !== undefined)
    return shownJoinText(
      `${repository.split("/").pop() ?? repository} run ${run}`,
      JOIN_NAME_CHARACTERS,
    )
  const hostname = shownJoinText(hello.hostname, HOSTNAME_CHARACTERS)
  return hostname === ""
    ? "Joined machine"
    : shownJoinText(hostname, JOIN_NAME_CHARACTERS)
}

const JOIN_COMMAND =
  "~/.outer-place/bin/outer-exec-server join --until-released --timeout 2h"

const listenOn = (
  certificate: {
    readonly certificatePem: string
    readonly privateKeyPem: string
  },
  host: string,
  port: number,
  onSocket: (socket: Net.Socket) => void,
) =>
  Effect.callback<Tls.Server, JoinedPlaceRefused>((resume) => {
    const server = Tls.createServer(
      {
        cert: certificate.certificatePem,
        key: certificate.privateKeyPem,
        minVersion: "TLSv1.2",
        handshakeTimeout: PLACE_OPENING_WAIT_MS,
      },
      onSocket,
    )
    server.maxConnections = JOIN_CONNECTIONS
    server.on("tlsClientError", () => undefined)
    server.once("error", (cause) =>
      resume(
        Effect.fail(
          new JoinedPlaceRefused({
            code: "unavailable",
            message: `Outer could not listen for joining places at ${addressText(host, port)}: ${cause.message}`,
          }),
        ),
      ),
    )
    server.listen({ host, port, exclusive: true }, () =>
      resume(Effect.succeed(server)),
    )
  })

const JOIN_FORWARD_OWNER = "joined-places"

type JoinServer = {
  readonly server: Tls.Server
  readonly forwardedTo: number | null
}

const heldByThisComputer = (host: string) =>
  Effect.sync(
    () =>
      isLoopbackHostname(host) ||
      Object.values(Os.networkInterfaces()).some((entries) =>
        (entries ?? []).some((entry) => entry.address === host),
      ),
  )

const boundPort = (server: Tls.Server) => {
  const address = server.address()
  return typeof address === "object" && address !== null ? address.port : 0
}

const probePort = (host: string, port: number) =>
  Effect.callback<number, JoinedPlaceRefused>((resume) => {
    const probe = Net.createServer()
    probe.once("error", (cause) =>
      resume(
        Effect.fail(
          new JoinedPlaceRefused({
            code: "unavailable",
            message:
              port === 0
                ? `Outer found no free port at ${host}: ${cause.message}`
                : `Port ${String(port)} at ${host} is taken: ${cause.message}`,
          }),
        ),
      ),
    )
    probe.listen({ host, port, exclusive: true }, () => {
      const address = probe.address()
      const bound =
        typeof address === "object" && address !== null ? address.port : 0
      probe.close(() => resume(Effect.succeed(bound)))
    })
  })

export const joinedPlacesLayer = Layer.effect(
  JoinedPlaces,
  Effect.gen(function* () {
    const running = yield* SubscriptionRef.make<
      ReadonlyMap<string, JoinedPlace>
    >(new Map())
    const live: Live = {
      links: new Map(),
      runtimeRoots: new Map(),
      runtimes: new Map(),
      capabilities: new Map(),
      gone: new Map(),
      admissions: new Map(),
      changed: yield* SubscriptionRef.make(0),
    }
    return JoinedPlaces.of({
      running,
      placeOf: (placeId) =>
        SubscriptionRef.get(running).pipe(
          Effect.map((places) =>
            Option.fromNullishOr(
              [...places.values()].find((place) => place.placeId === placeId),
            ),
          ),
        ),
      openStream: (instanceId) =>
        Effect.suspend(() => {
          const link = live.links.get(instanceId)
          return link === undefined
            ? Effect.fail(
                placeError({
                  code: "transport_failed",
                  message: "The exec server could not be reached.",
                  retryable: false,
                }),
              )
            : link.openStream
        }),
      ended: (instanceId) =>
        Effect.suspend(() => {
          const waiting = live.gone.get(instanceId)
          return waiting === undefined ? Effect.void : Deferred.await(waiting)
        }),
      live,
      control: yield* Deferred.make<JoinedPlacesControl>(),
    })
  }),
)

type Admitted = {
  readonly record: JoinedPlaceRecord
  readonly runtimeRoot: string
  readonly runtimes: ReadonlyArray<string>
  readonly runtime: string | undefined
  readonly capabilities: ReadonlyArray<string>
  readonly credential?: string
  readonly placeFence: { readonly epoch: number } | null
}

type Admission =
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "fetch"; readonly frame: JoinToPlace }
  | ({ readonly kind: "admitted" } & Admitted)

const refused = (reason: string): Admission => ({ kind: "refused", reason })

export const startJoinedPlaces = Effect.gen(function* () {
  const service = yield* JoinedPlaces
  const live = service.live
  const database = yield* SqliteGatewayDatabase
  const context = yield* Effect.context()
  const run = Effect.runForkWith(context)
  const scope = yield* Effect.scope
  const permit = yield* Semaphore.make(1)
  const servers = new Map<string, JoinServer>()
  const problems = new Map<string, string>()
  let certificateProblem: string | null = null
  let generation = 0
  let quitReason: string | null = null
  const epoch = yield* nextPlaceSessionEpoch(database, PLACE_SESSION_SCOPE)
  let shown = new Map<
    string,
    { readonly spaceId: string; readonly seen: string }
  >()
  let shownListeners = ""

  const announceSpaces = (spaceIds: Iterable<string>) =>
    Effect.forEach(new Set(spaceIds), announceSpacePlacesChanged, {
      discard: true,
    })

  const publish = Effect.gen(function* () {
    const rows = yield* liveJoinedPlaces(database)
    const next = new Map(
      rows.map((row) => [
        row.instanceId,
        {
          spaceId: row.spaceId,
          seen: `${row.state}:${String(live.links.has(row.instanceId))}`,
        },
      ]),
    )
    const changed = [
      ...[...next].flatMap(([instanceId, place]) =>
        shown.get(instanceId)?.seen === place.seen ? [] : [place.spaceId],
      ),
      ...[...shown].flatMap(([instanceId, place]) =>
        next.has(instanceId) ? [] : [place.spaceId],
      ),
    ]
    shown = next
    const places = new Map<string, JoinedPlace>()
    for (const row of rows)
      if (row.state === "running" && live.links.has(row.instanceId))
        places.set(row.instanceId, {
          ...joinedPlaceOf(row),
          runtimeRoot: live.runtimeRoots.get(row.instanceId) ?? null,
          runtimes: live.runtimes.get(row.instanceId) ?? [],
          reopensFolders:
            live.capabilities
              .get(row.instanceId)
              ?.includes(FOLDER_REOPEN_CAPABILITY) === true,
          takesOverFolders:
            live.capabilities
              .get(row.instanceId)
              ?.includes(FOLDER_TAKE_OVER_CAPABILITY) === true,
        })
    yield* SubscriptionRef.set(service.running, places)
    yield* SubscriptionRef.update(live.changed, (count) => count + 1)
    yield* announceSpaces(changed)
  })

  const goneSignal = (instanceId: string) => {
    let waiting = live.gone.get(instanceId)
    if (waiting === undefined) {
      waiting = Deferred.makeUnsafe<void>()
      live.gone.set(instanceId, waiting)
    }
    return waiting
  }

  const admissionHolders = new Map<string, number>()

  const withAdmission = <A, E, R>(
    instanceId: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      let admission = live.admissions.get(instanceId)
      if (admission === undefined) {
        admission = Semaphore.makeUnsafe(1)
        live.admissions.set(instanceId, admission)
      }
      admissionHolders.set(
        instanceId,
        (admissionHolders.get(instanceId) ?? 0) + 1,
      )
      return admission
        .withPermits(1)(effect)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const left = (admissionHolders.get(instanceId) ?? 1) - 1
              if (left <= 0) {
                admissionHolders.delete(instanceId)
                if (
                  !live.links.has(instanceId) &&
                  live.admissions.get(instanceId) === admission
                ) {
                  live.admissions.delete(instanceId)
                }
              } else {
                admissionHolders.set(instanceId, left)
              }
            }),
          ),
        )
    })

  const forgetInstance = (instanceId: string) => {
    live.links.delete(instanceId)
    live.runtimeRoots.delete(instanceId)
    live.runtimes.delete(instanceId)
    live.capabilities.delete(instanceId)
    if ((admissionHolders.get(instanceId) ?? 0) === 0) {
      live.admissions.delete(instanceId)
    }
    const waiting = live.gone.get(instanceId)
    if (waiting !== undefined) Deferred.doneUnsafe(waiting, Exit.void)
    live.gone.delete(instanceId)
  }

  const markGone = (instanceId: string, reason: string) =>
    Effect.gen(function* () {
      const record = yield* joinedPlaceByInstance(database, instanceId)
      const now = yield* Clock.currentTimeMillis
      yield* setJoinedPlaceState(database, {
        instanceId,
        state: "gone",
        atMillis: now,
        goneReason: reason,
      })
      yield* forgetJoinedPlaceSessionsOf(database, [instanceId])
      forgetInstance(instanceId)
      if (record !== undefined) yield* announceSpaces([record.spaceId])
    })

  const release = (instanceId: string, reason: string) =>
    Effect.gen(function* () {
      // Unblock any in-flight installFence holding admission before waiting on the permit.
      const activeLink = live.links.get(instanceId)
      if (activeLink !== undefined) yield* activeLink.release(reason)
      yield* withAdmission(
        instanceId,
        Effect.gen(function* () {
          const link = live.links.get(instanceId)
          if (link !== undefined) yield* link.release(reason)
          yield* markGone(instanceId, `released: ${reason}`)
        }),
      )
    })

  const options = yield* NetworkOptions
  const certificate = Effect.gen(function* () {
    const held = yield* Deferred.await(options.held).pipe(
      Effect.timeoutOrElse({
        duration: CERTIFICATE_WAIT,
        orElse: () =>
          Effect.fail(
            new JoinedPlaceRefused({
              code: "unavailable",
              message:
                "This computer's network options have not started, so its certificate is not ready and Outer cannot listen for joining places yet.",
            }),
          ),
      }),
    )
    return yield* held.tls.certificate.pipe(
      Effect.mapError(
        (cause) =>
          new JoinedPlaceRefused({
            code: "unavailable",
            message: `This computer's certificate is not ready, so Outer cannot listen for joining places yet: ${String(cause)}`,
          }),
      ),
    )
  })

  const installFence = (record: JoinedPlaceRecord, link: PlaceLink) =>
    installPlaceFence({
      link,
      fence: decodeFence(record.fenceJson),
      name: record.name,
    })

  const runtimeCheck = (input: {
    readonly name: string
    readonly machine: PlaceMachine
    readonly joinAddress: string
    readonly runtimes: ReadonlyArray<string>
    readonly runtimeFetch: JoinHello["runtimeFetch"]
  }) =>
    Effect.gen(function* () {
      const runtime = yield* runtimeForMachine(input.machine)
      if (Option.isNone(runtime))
        return {
          kind: "refused" as const,
          reason: `This Gateway's release names no Outer runtime for ${machineWords(input.machine)} machines, so no Task could run on ${input.name}.`,
        }
      const needed = runtime.value.identity.sha256
      const fetched = input.runtimeFetch ?? undefined
      if (input.runtimes.includes(needed)) {
        yield* Effect.logInfo(
          fetched?.digest === needed && fetched.ms !== undefined
            ? "A joining place fetched the runtime this Gateway runs from its release and holds it now."
            : "A joining place holds the runtime this Gateway runs, so nothing was sent to it.",
          {
            code:
              fetched?.digest === needed && fetched.ms !== undefined
                ? "joined_place_runtime_fetched"
                : "joined_place_runtime_held",
            name: input.name,
            runtime: needed,
            ...(fetched?.digest === needed && fetched.ms !== undefined
              ? { fetchedFrom: fetched.from, fetchMs: fetched.ms }
              : {}),
          },
        )
        return { kind: "held" as const, runtime: needed }
      }
      const release = yield* placeRelease({
        version: runtime.value.identity.releaseVersion,
        joinAddress: input.joinAddress,
      })
      const address = placeArchiveAddress(release, input.machine)
      if (fetched?.digest === needed) {
        const reason = runtimeMissingSentence({
          name: input.name,
          machine: input.machine,
          runtime: runtime.value,
          release,
          why: `and could not fetch it from ${fetched.from === "" ? "this Gateway's release, which names no address" : fetched.from}: ${fetched.reason ?? "the fetch did not finish"}`,
        })
        yield* Effect.logWarning(
          "A joining place does not hold the runtime this Gateway runs and could not fetch it.",
          {
            code: "joined_place_runtime_missing",
            name: input.name,
            runtime: needed,
            from: fetched.from,
            reason: fetched.reason ?? null,
          },
        )
        return { kind: "missing" as const, reason, runtime: needed }
      }
      yield* Effect.logInfo(
        "A joining place does not hold the runtime this Gateway runs, so Outer asked it to fetch it from this Gateway's release.",
        {
          code: "joined_place_runtime_fetch",
          name: input.name,
          runtime: needed,
          held: input.runtimes,
          address: address === "" ? null : address,
        },
      )
      return {
        kind: "fetch" as const,
        frame: {
          kind: "fetch",
          digest: needed,
          version: runtime.value.identity.releaseVersion,
          address,
          installCommand: placeInstallCommand(release),
        } satisfies JoinToPlace,
      }
    })

  const admitHello = (hello: JoinHello) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const token = yield* joinTokenBySecretHash(
          database,
          sha256(hello.secret),
        )
        if (token === undefined || token.tokenId !== hello.tokenId)
          return refused("This Gateway did not make that token.")
        const state = tokenState(token, now)
        if (state === "revoked") return refused("The token was revoked.")
        if (state === "expired")
          return refused(
            `The token expired at ${new Date(token.expiresAtMillis).toISOString()}.`,
          )
        if (state === "used_up")
          return refused(
            `The token was made for ${String(token.usesAllowed)} use${token.usesAllowed === 1 ? "" : "s"}, and all have been used.`,
          )
        if (hello.platform !== "linux" && hello.platform !== "macos")
          return refused(
            `Outer runs no Tasks on ${shownJoinText(hello.platform, 32)} yet.`,
          )
        if (hello.architecture !== "arm64" && hello.architecture !== "x64")
          return refused(
            `Outer runs no Tasks on ${shownJoinText(hello.architecture, 32)} yet.`,
          )
        const unfit = joinHelloRefusal(hello)
        if (unfit !== undefined) return refused(unfit)
        const checked = yield* runtimeCheck({
          name: placeNameOf(hello),
          machine: {
            platform: hello.platform,
            architecture: hello.architecture,
          },
          joinAddress: token.address,
          runtimes: hello.runtimes ?? [],
          runtimeFetch: hello.runtimeFetch,
        })
        if (checked.kind === "refused" || checked.kind === "missing")
          return refused(checked.reason)
        if (checked.kind === "fetch") {
          const asked: Admission = { kind: "fetch", frame: checked.frame }
          return asked
        }
        if (!(yield* spendJoinTokenUse(database, token)))
          return refused("The token was used at the same moment; try again.")
        const instanceId = `jp_${yield* randomText(12)}`
        const credential = yield* randomText(32)
        const name = placeNameOf(hello)
        const suffix = yield* Effect.sync(() =>
          randomBytes(PLACE_ID_SUFFIX_BYTES).toString("hex"),
        )
        const placeId = `joined-${slug(name) || "machine"}-${suffix}`
        const fence: JoinedPlaceFence = {
          leaseId: `joined:${instanceId}`,
          epoch,
          tokenHash: `sha256:${sha256(yield* randomText(32))}`,
        }
        const record: JoinedPlaceRecord = {
          instanceId,
          tokenId: token.tokenId,
          spaceId: token.spaceId,
          placeId,
          name,
          labelsJson: JSON.stringify(hello.labels ?? {}),
          platform: hello.platform,
          architecture: hello.architecture,
          asRoot: hello.root,
          workspaceRoot: hello.workspaceRoot,
          ephemeral: hello.ephemeral,
          credentialHash: sha256(credential),
          fenceJson: JSON.stringify(fence),
          state: "away",
          joinedAtMillis: now,
          seenAtMillis: now,
          goneAtMillis: null,
          goneReason: null,
        }
        yield* insertJoinedPlace(database, record)
        const admitted: Admission = {
          kind: "admitted",
          record,
          runtimeRoot: hello.runtimeRoot,
          runtimes: hello.runtimes ?? [],
          runtime: checked.runtime,
          capabilities: hello.capabilities ?? [],
          credential,
          placeFence: null,
        }
        return admitted
      }),
      database,
    )

  const admitResume = (resume: JoinResume) =>
    Effect.gen(function* () {
      const record = yield* joinedPlaceByInstance(database, resume.instanceId)
      if (
        record === undefined ||
        record.credentialHash !== sha256(resume.credential)
      )
        return refused("This Gateway does not know that place.")
      if (record.state === "gone")
        return refused(
          `The place ${record.name} left Outer${record.goneReason === null ? "" : `: ${record.goneReason}`}.`,
        )
      const token = yield* joinTokenById(database, record.tokenId)
      if (token === undefined || token.revokedAtMillis !== null) {
        yield* markGone(record.instanceId, "its token was revoked")
        return refused("The token this place joined with was revoked.")
      }
      const fence = decodeFence(record.fenceJson)
      if (resume.fence !== null && resume.fence.leaseId !== fence.leaseId)
        return refused("The place holds a fence this Gateway did not give it.")
      if (resume.fence !== null && resume.fence.epoch > epoch)
        return refused(
          `The place took fence epoch ${String(resume.fence.epoch)} from a later Outer than this one, at epoch ${String(epoch)}, so this Gateway does not command it.`,
        )
      const unfit = joinRuntimeRootRefusal(resume.runtimeRoot)
      if (unfit !== undefined) return refused(unfit)
      const checked = yield* runtimeCheck({
        name: record.name,
        machine: {
          platform: record.platform,
          architecture: record.architecture,
        },
        joinAddress: token.address,
        runtimes: resume.runtimes ?? [],
        runtimeFetch: resume.runtimeFetch,
      })
      if (checked.kind === "fetch") {
        const asked: Admission = { kind: "fetch", frame: checked.frame }
        return asked
      }
      const admitted: Admission = {
        kind: "admitted",
        record,
        runtimeRoot: resume.runtimeRoot,
        runtimes: resume.runtimes ?? [],
        runtime: checked.kind === "refused" ? undefined : checked.runtime,
        capabilities: resume.capabilities ?? [],
        placeFence: resume.fence,
      }
      return admitted
    })

  const fencedRecord = (admitted: Admitted) =>
    Effect.gen(function* () {
      const fence = decodeFence(admitted.record.fenceJson)
      if (fence.epoch >= epoch) return admitted.record
      const rotated: JoinedPlaceFence = {
        leaseId: fence.leaseId,
        epoch,
        tokenHash: `sha256:${sha256(yield* randomText(32))}`,
      }
      const fenceJson = JSON.stringify(rotated)
      yield* setJoinedPlaceFence(
        database,
        admitted.record.instanceId,
        fenceJson,
      )
      return { ...admitted.record, fenceJson }
    })

  const establish = (
    socket: Net.Socket,
    admitted: Admitted,
    rest: Uint8Array,
  ) =>
    Effect.gen(function* () {
      const instanceId = admitted.record.instanceId
      const currentRecord = yield* joinedPlaceByInstance(database, instanceId)
      const currentToken =
        currentRecord === undefined
          ? undefined
          : yield* joinTokenById(database, currentRecord.tokenId)
      if (
        currentRecord === undefined ||
        currentRecord.state === "gone" ||
        currentToken === undefined ||
        currentToken.revokedAtMillis !== null
      ) {
        const revoked =
          currentToken === undefined || currentToken.revokedAtMillis !== null
        yield* refuseConnection(
          socket,
          revoked
            ? "The token this place joined with was revoked."
            : `The place ${admitted.record.name} left Outer${currentRecord?.goneReason ? `: ${currentRecord.goneReason}` : ""}.`,
        )
        if (currentRecord !== undefined && currentRecord.state !== "gone") {
          yield* markGone(instanceId, "its token was revoked")
          yield* permit.withPermits(1)(publish)
        }
        return Option.none<PlaceLink>()
      }
      const record = yield* fencedRecord({ ...admitted, record: currentRecord })
      generation += 1
      const previous = live.links.get(instanceId)
      if (previous !== undefined) yield* previous.replace
      const link = yield* makePlaceLink({
        instanceId,
        generation,
        control: socket,
        spares: JOINED_PLACE_SPARES,
        leftover: rest,
      })
      if (quitReason !== null) {
        yield* Effect.logInfo(
          "A place joined as Outer quit, so Outer released it.",
          { place: record.placeId, reason: quitReason },
        )
        yield* link.refuse(
          `Outer is quitting (${quitReason}), so it released this place.`,
        )
        yield* markGone(instanceId, `released: ${quitReason}`)
        return Option.none<PlaceLink>()
      }
      live.links.set(instanceId, link)
      live.runtimeRoots.set(instanceId, admitted.runtimeRoot)
      live.runtimes.set(instanceId, admitted.runtimes)
      live.capabilities.set(instanceId, admitted.capabilities)
      goneSignal(instanceId)
      socket.resume()
      socket.write(
        encodeJoinFrame({
          kind: "welcome",
          instanceId,
          placeId: record.placeId,
          name: record.name,
          credential: admitted.credential,
          spares: JOINED_PLACE_SPARES,
          epoch,
          ...(admitted.runtime === undefined
            ? {}
            : { runtime: admitted.runtime }),
        }),
      )
      if (admitted.placeFence === null || admitted.placeFence.epoch < epoch) {
        const installed = yield* Effect.exit(installFence(record, link))
        if (Exit.isFailure(installed)) {
          const reason = `${record.name} did not take the fence Outer gave it within ${Duration.format(PLACE_FENCE_WAIT)}, so Outer refused the join.`
          yield* Effect.logWarning("A joined place could not be fenced.", {
            place: record.placeId,
            epoch,
          })
          yield* link.refuse(reason)
          yield* markGone(instanceId, "Outer could not give it its fence")
          yield* permit.withPermits(1)(publish)
          return Option.none<PlaceLink>()
        }
      }
      const afterFence = yield* joinedPlaceByInstance(database, instanceId)
      const tokenAfterFence =
        afterFence === undefined
          ? undefined
          : yield* joinTokenById(database, afterFence.tokenId)
      if (
        quitReason !== null ||
        live.links.get(instanceId) !== link ||
        afterFence === undefined ||
        afterFence.state === "gone" ||
        tokenAfterFence === undefined ||
        tokenAfterFence.revokedAtMillis !== null
      ) {
        yield* link.refuse("This place was released before its join finished.")
        if (afterFence !== undefined && afterFence.state !== "gone") {
          yield* markGone(instanceId, "its token was revoked")
        } else if (live.links.get(instanceId) === link) {
          forgetInstance(instanceId)
        }
        yield* permit.withPermits(1)(publish)
        return Option.none<PlaceLink>()
      }
      const now = yield* Clock.currentTimeMillis
      yield* setJoinedPlaceState(database, {
        instanceId,
        state: "running",
        atMillis: now,
      })
      yield* permit.withPermits(1)(publish)
      yield* Effect.logInfo("A place joined Outer.", {
        place: record.placeId,
        name: record.name,
        epoch,
      })
      return Option.some(link)
    })

  const linkEnded = (instanceId: string, link: PlaceLink) =>
    Effect.gen(function* () {
      const why = yield* Deferred.await(link.ended)
      const current = yield* withAdmission(
        instanceId,
        Effect.gen(function* () {
          if (live.links.get(instanceId) !== link) return false
          live.links.delete(instanceId)
          live.runtimeRoots.delete(instanceId)
          live.runtimes.delete(instanceId)
          live.capabilities.delete(instanceId)
          if (why.kind === "replaced") return false
          const at = yield* Clock.currentTimeMillis
          if (why.kind === "left") {
            yield* markGone(instanceId, leftReason(why.reason))
            yield* Effect.logInfo("A joined place left Outer.", {
              instance: instanceId,
              reason: why.reason,
            })
          } else if (why.kind === "lost") {
            const record = yield* joinedPlaceByInstance(database, instanceId)
            if (record !== undefined && record.state !== "gone") {
              yield* setJoinedPlaceState(database, {
                instanceId,
                state: "away",
                atMillis: at,
              })
            }
          }
          return true
        }),
      )
      if (!current) return
      yield* permit.withPermits(1)(publish)
      yield* reconcile
    })

  const serveControl = (
    socket: Net.Socket,
    admission: Admission,
    rest: Uint8Array,
  ) =>
    Effect.gen(function* () {
      if (admission.kind === "refused") {
        yield* refuseConnection(socket, admission.reason)
        return
      }
      if (admission.kind === "fetch") {
        yield* Effect.sync(() => {
          socket.end(encodeJoinFrame(admission.frame))
          setTimeout(() => socket.destroy(), PLACE_OPENING_WAIT_MS).unref()
        })
        return
      }
      const instanceId = admission.record.instanceId
      const established = yield* withAdmission(
        instanceId,
        Effect.suspend(() =>
          socket.destroyed
            ? Effect.succeed(Option.none<PlaceLink>())
            : establish(socket, admission, rest),
        ),
      )
      if (Option.isSome(established))
        yield* linkEnded(instanceId, established.value)
    })

  const serveStream = (
    socket: Net.Socket,
    stream: JoinStream,
    rest: Uint8Array,
  ) =>
    Effect.gen(function* () {
      const link = live.links.get(stream.instanceId)
      const record =
        link === undefined
          ? undefined
          : yield* joinedPlaceByInstance(database, stream.instanceId)
      if (
        link === undefined ||
        record === undefined ||
        record.credentialHash !== sha256(stream.credential)
      ) {
        socket.destroy()
        return
      }
      if (rest.byteLength > 0) socket.unshift(rest)
      if (!link.streamArrived(stream.streamId, socket)) socket.destroy()
    })

  const onSocket = (socket: Net.Socket) => {
    socket.setNoDelay(true)
    let control = true
    let resuming = false
    run(
      Effect.gen(function* () {
        const opened = yield* readPlaceOpening(socket).pipe(
          Effect.mapError(
            (failure) =>
              new JoinedPlaceRefused({
                code: "invalid_input",
                message: failure.message,
              }),
          ),
        )
        const opening = yield* decodeJoinOpening(opened.text).pipe(
          Effect.mapError(
            () =>
              new JoinedPlaceRefused({
                code: "invalid_input",
                message:
                  "The place's opening is not a hello, resume or stream Outer reads; update the place's exec server.",
              }),
          ),
        )
        if (opening.kind === "stream") {
          control = false
          yield* serveStream(socket, opening, opened.rest)
          return
        }
        if (opening.kind === "relay") {
          control = false
          yield* Effect.sync(() => socket.destroy())
          return
        }
        resuming = opening.kind === "resume"
        const admission =
          opening.kind === "hello"
            ? yield* admitHello(opening)
            : yield* admitResume(opening)
        yield* serveControl(socket, admission, opened.rest)
      }).pipe(
        Effect.catchTag("JoinedPlaceRefused", (failure) =>
          control
            ? refuseConnection(socket, failure.message)
            : Effect.sync(() => socket.destroy()),
        ),
        Effect.catchCause((cause) =>
          control
            ? Effect.logWarning("A joining place could not be taken.", {
                cause: Cause.pretty(cause),
              }).pipe(
                Effect.andThen(
                  resuming
                    ? Effect.sync(() => socket.destroy())
                    : refuseConnection(
                        socket,
                        "Outer could not take this join; try again.",
                      ),
                ),
              )
            : Effect.sync(() => socket.destroy()),
        ),
        Effect.forkIn(scope),
      ),
    )
  }

  const wantedAddresses = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const tokens = yield* unrevokedJoinTokens(database)
    const wanted = new Set<string>()
    for (const token of tokens)
      if (tokenState(token, now) === "live") wanted.add(token.address)
    for (const place of yield* liveJoinedPlaces(database)) {
      const token = tokens.find(
        (candidate) => candidate.tokenId === place.tokenId,
      )
      if (token !== undefined) wanted.add(token.address)
    }
    return wanted
  })

  const noteProblem = (address: string, problem: string) =>
    Effect.gen(function* () {
      if (problems.get(address) === problem) return
      problems.set(address, problem)
      yield* Effect.logWarning(problem, { address })
    })

  const forwards = () =>
    [...servers.entries()].flatMap(([address, held]) => {
      if (held.forwardedTo === null) return []
      const { host, port } = hostPort(address)
      return [{ host, port, target: held.forwardedTo }]
    })

  const reconcileHeld: Effect.Effect<void> = permit.withPermits(1)(
    Effect.gen(function* () {
      const wanted = yield* wantedAddresses
      for (const [address, held] of servers)
        if (!wanted.has(address)) {
          servers.delete(address)
          held.server.close()
          yield* Effect.logInfo("Outer stopped listening for joining places.", {
            address,
          })
        }
      for (const address of problems.keys())
        if (!wanted.has(address)) problems.delete(address)
      yield* options.forwardedPorts.want(JOIN_FORWARD_OWNER, forwards())
      if ([...wanted].every((address) => servers.has(address))) return
      const held = yield* certificate.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            certificateProblem = null
          }),
        ),
        Effect.tapError((failure) =>
          Effect.sync(() => {
            certificateProblem = failure.message
          }),
        ),
      )
      for (const address of wanted) {
        if (servers.has(address)) continue
        const { host, port } = hostPort(address)
        const direct = yield* heldByThisComputer(host)
        const server = yield* listenOn(
          held,
          direct ? host : "127.0.0.1",
          direct ? port : 0,
          onSocket,
        ).pipe(
          Effect.tapError((failure) => noteProblem(address, failure.message)),
          Effect.option,
        )
        if (Option.isSome(server)) {
          const forwardedTo = direct ? null : boundPort(server.value)
          servers.set(address, { server: server.value, forwardedTo })
          problems.delete(address)
          yield* Effect.logInfo(
            forwardedTo === null
              ? "Outer listens for joining places."
              : "Outer listens for joining places through the network option that holds the address.",
            forwardedTo === null ? { address } : { address, forwardedTo },
          )
        }
      }
      yield* options.forwardedPorts.want(JOIN_FORWARD_OWNER, forwards())
    }).pipe(Effect.catch((failure) => Effect.logWarning(String(failure)))),
  )

  const listeners = Effect.gen(function* () {
    const wanted = yield* wantedAddresses
    const stored = yield* joinListeners(database)
    return yield* Effect.forEach(
      stored,
      (listener): Effect.Effect<JoinListenerView> =>
        Effect.gen(function* () {
          const address = addressText(listener.host, listener.port)
          const held = servers.get(address)
          const forwarded =
            held === undefined || held.forwardedTo === null
              ? null
              : yield* options.forwardedPorts.listening(
                  listener.host,
                  listener.port,
                )
          const listening =
            held !== undefined && (forwarded === null || forwarded.listening)
          return {
            address,
            defaultPort: listener.port === JOIN_DEFAULT_PORT,
            listening,
            problem:
              listening || !wanted.has(address)
                ? null
                : (forwarded?.reason ??
                  problems.get(address) ??
                  certificateProblem),
          }
        }),
    )
  }).pipe(Effect.orDie)

  const noticeListeners = Effect.gen(function* () {
    const current = JSON.stringify(yield* listeners)
    if (current === shownListeners) return
    shownListeners = current
    const now = yield* Clock.currentTimeMillis
    yield* announceSpaces([
      ...(yield* unrevokedJoinTokens(database)).flatMap((token) =>
        tokenState(token, now) === "live" ? [token.spaceId] : [],
      ),
      ...(yield* liveJoinedPlaces(database)).map((place) => place.spaceId),
    ])
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A change to where Outer listens for joining places was not announced; the app shows it on its next read.",
        cause,
      ),
    ),
  )

  const reconcile: Effect.Effect<void> = reconcileHeld.pipe(
    Effect.andThen(noticeListeners),
  )

  const sweep = Effect.gen(function* () {
    let forgotten = false
    for (const [instanceId, link] of live.links)
      if ((yield* joinedPlaceByInstance(database, instanceId)) === undefined) {
        yield* link.release("its Space was deleted")
        forgetInstance(instanceId)
        forgotten = true
      }
    if (forgotten) yield* permit.withPermits(1)(publish)
    const now = yield* Clock.currentTimeMillis
    for (const place of yield* liveJoinedPlaces(database))
      if (
        place.state === "away" &&
        !live.links.has(place.instanceId) &&
        now - place.seenAtMillis > Duration.toMillis(JOINED_PLACE_RESUME_WINDOW)
      )
        yield* withAdmission(
          place.instanceId,
          Effect.gen(function* () {
            const latest = yield* joinedPlaceByInstance(
              database,
              place.instanceId,
            )
            if (
              latest === undefined ||
              latest.state !== "away" ||
              live.links.has(place.instanceId)
            )
              return
            yield* markGone(
              place.instanceId,
              `its machine did not come back within ${Duration.format(JOINED_PLACE_RESUME_WINDOW)}`,
            )
          }),
        )
    yield* reconcile
  })

  const startedAt = yield* Clock.currentTimeMillis
  for (const place of yield* liveJoinedPlaces(database))
    if (place.state === "running")
      yield* setJoinedPlaceState(database, {
        instanceId: place.instanceId,
        state: "away",
        atMillis: startedAt,
      })
  yield* Scope.addFinalizer(
    scope,
    Effect.sync(() => {
      for (const held of servers.values()) held.server.close()
      for (const link of live.links.values())
        Deferred.doneUnsafe(link.ended, Exit.succeed({ kind: "replaced" }))
    }),
  )
  yield* sweep.pipe(
    Effect.repeat(Schedule.spaced(SWEEP_EVERY)),
    Effect.forkIn(scope),
  )
  yield* options.forwardedPorts.changes.pipe(
    Stream.runForEach(() => noticeListeners),
    Effect.forkIn(scope),
  )
  yield* Deferred.succeed(service.control, {
    reconcile,
    release: (instanceId, reason) =>
      release(instanceId, reason).pipe(Effect.orDie),
    quit: (reason) =>
      Effect.gen(function* () {
        quitReason = reason
        const joined = [...live.links.keys()]
        yield* Effect.forEach(
          joined,
          (instanceId) => release(instanceId, reason),
          { concurrency: "unbounded", discard: true },
        )
        return joined.length
      }).pipe(Effect.orDie),
    publish: permit.withPermits(1)(publish).pipe(Effect.orDie),
    listeners,
    certificate,
    wanted: wantedAddresses.pipe(Effect.orDie),
  })
})

const controlOf = Effect.gen(function* () {
  const service = yield* JoinedPlaces
  const control = yield* Deferred.poll(service.control)
  if (Option.isNone(control))
    return yield* new JoinedPlaceRefused({
      code: "unavailable",
      message: "Joined places have not started on this computer.",
    })
  return { ...(yield* control.value), live: service.live }
})

const networkOfRoute = (
  routeKind: ComputerAddressRouteKind | null,
): JoinAddressChoice["network"] =>
  routeKind === "tailnet"
    ? "tailnet"
    : routeKind === "local" || routeKind === "private-network"
      ? "local_network"
      : "other"

const preferredTailnetChoice = (choices: ReadonlyArray<JoinAddressChoice>) =>
  choices.find(
    (choice) => choice.network === "tailnet" && choice.heldByOuter,
  ) ?? choices.find((choice) => choice.network === "tailnet")

export const joinAddressChoices = Effect.gen(function* () {
  const addresses = yield* (yield* ComputerAddresses).current
  const choices: Array<JoinAddressChoice> = []
  const seen = new Set<string>()
  for (const entry of addresses) {
    if (!URL.canParse(entry.url)) continue
    const host = new URL(entry.url).hostname.replace(/^\[|\]$/gu, "")
    if (Net.isIP(host) === 0 || isLoopbackHostname(host) || seen.has(host))
      continue
    seen.add(host)
    choices.push({
      address: host,
      label: entry.label,
      network: networkOfRoute(entry.routeKind),
      heldByOuter: false,
    })
  }
  const options = yield* Effect.serviceOption(NetworkOptions)
  const held = Option.isNone(options)
    ? []
    : yield* options.value.forwardedPorts.hosts
  for (const host of held) {
    if (seen.has(host.address)) continue
    seen.add(host.address)
    choices.push({
      address: host.address,
      label: host.label,
      network: networkOfRoute(host.routeKind),
      heldByOuter: true,
    })
  }
  choices.push({
    address: "127.0.0.1",
    label: "This computer only",
    network: "this_computer",
    heldByOuter: false,
  })
  return choices
})

const tokenView = (
  token: JoinTokenRecord,
  places: ReadonlyArray<JoinedPlaceRecord>,
  now: number,
  links: ReadonlyMap<string, PlaceLink>,
): JoinTokenView => ({
  tokenId: token.tokenId,
  spaceId: token.spaceId,
  address: token.address,
  usesAllowed: token.usesAllowed,
  usesSpent: token.usesSpent,
  madeAtMillis: token.madeAtMillis,
  expiresAtMillis: token.expiresAtMillis,
  revokedAtMillis: token.revokedAtMillis,
  state: tokenState(token, now),
  placesJoined: places.length,
  placesRunning: places.filter(
    (place) => place.state === "running" && links.has(place.instanceId),
  ).length,
})

const joinPortOf = (input: {
  readonly host: string
  readonly port: number | undefined
  readonly wanted: ReadonlySet<string>
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const stored = yield* joinListenerOfHost(database, input.host)
    if (input.port === undefined && stored !== undefined) return stored.port
    if (input.port !== undefined && stored?.port === input.port)
      return stored.port
    if (
      stored !== undefined &&
      input.wanted.has(addressText(input.host, stored.port))
    )
      return yield* new JoinedPlaceRefused({
        code: "invalid_input",
        message: `${addressText(input.host, stored.port)} is where machines join this computer at ${input.host}, and a live token or a joined machine still uses it; revoke those tokens first, or make this token without --port.`,
      })
    const port = !(yield* heldByThisComputer(input.host))
      ? (input.port ?? JOIN_DEFAULT_PORT)
      : input.port === undefined
        ? yield* probePort(input.host, JOIN_DEFAULT_PORT).pipe(
            Effect.catch(() => probePort(input.host, 0)),
          )
        : yield* probePort(input.host, input.port)
    yield* saveJoinListener(database, {
      host: input.host,
      port,
      defaultPort: port === JOIN_DEFAULT_PORT,
      chosenAtMillis: yield* Clock.currentTimeMillis,
    })
    return port
  })

export const makeJoinToken = (input: {
  readonly spaceId: string
  readonly personId: string
  readonly expiresInDays?: number | undefined
  readonly uses?: number | undefined
  readonly address?: string | undefined
  readonly port?: number | undefined
}) =>
  Effect.gen(function* () {
    const control = yield* controlOf
    const database = yield* SqliteGatewayDatabase
    const days = input.expiresInDays ?? JOIN_TOKEN_DEFAULT_DAYS
    if (!(days > 0 && days <= JOIN_TOKEN_MAXIMUM_DAYS))
      return yield* new JoinedPlaceRefused({
        code: "invalid_input",
        message: `A token lasts more than 0 and at most ${String(JOIN_TOKEN_MAXIMUM_DAYS)} days.`,
      })
    if (
      input.uses !== undefined &&
      !(Number.isInteger(input.uses) && input.uses >= 1)
    )
      return yield* new JoinedPlaceRefused({
        code: "invalid_input",
        message: "A token's uses is a whole number of at least 1.",
      })
    if (
      input.port !== undefined &&
      !(Number.isInteger(input.port) && input.port >= 1 && input.port <= 65_535)
    )
      return yield* new JoinedPlaceRefused({
        code: "invalid_input",
        message: "A join port is a whole number from 1 to 65535.",
      })
    const choices = yield* joinAddressChoices
    const chosen =
      input.address === undefined
        ? preferredTailnetChoice(choices)
        : choices.find((choice) => choice.address === input.address)
    if (chosen === undefined)
      return yield* new JoinedPlaceRefused({
        code: "address_needed",
        message:
          input.address === undefined
            ? `Choose the address a joining machine reaches this computer at: ${choices.map((choice) => `${choice.address} (${choice.label})`).join(", ")}.`
            : `${input.address} is not one of this computer's addresses: ${choices.map((choice) => choice.address).join(", ")}.`,
      })
    const certificate = yield* control.certificate
    const port = yield* joinPortOf({
      host: chosen.address,
      port: input.port,
      wanted: yield* control.wanted,
    })
    const now = yield* Clock.currentTimeMillis
    const secret = yield* randomText(32)
    const tokenId = `pjt_${yield* randomText(9)}`
    const record: JoinTokenRecord = {
      tokenId,
      spaceId: input.spaceId,
      personId: input.personId,
      secretHash: sha256(secret),
      address: addressText(chosen.address, port),
      usesAllowed: input.uses ?? null,
      usesSpent: 0,
      madeAtMillis: now,
      expiresAtMillis: now + Math.round(days * DAY_MS),
      revokedAtMillis: null,
    }
    yield* insertJoinToken(database, record)
    yield* control.reconcile
    yield* announceSpacePlacesChanged(input.spaceId)
    const text = encodeJoinToken({
      tokenId,
      addresses: [record.address],
      pin: certificate.sha256,
      secret,
    })
    const made: MadeJoinToken = {
      token: tokenView(record, [], now, control.live.links),
      secret: text,
      joinCommand: JOIN_COMMAND,
      installCommand: yield* joinInstallCommand(record.address),
    }
    return made
  })

export const listJoinTokens = (spaceId: string) =>
  Effect.gen(function* () {
    const control = yield* controlOf
    const database = yield* SqliteGatewayDatabase
    const now = yield* Clock.currentTimeMillis
    const tokens = yield* joinTokensOfSpace(database, spaceId)
    const places = yield* joinedPlacesOfSpace(database, spaceId)
    return {
      tokens: tokens.map((token) =>
        tokenView(
          token,
          places.filter((place) => place.tokenId === token.tokenId),
          now,
          control.live.links,
        ),
      ),
      listeners: yield* control.listeners,
    }
  })

export const joinTokenInstallCommand = Effect.gen(function* () {
  const choices = yield* joinAddressChoices
  return yield* joinInstallCommand(preferredTailnetChoice(choices)?.address)
})

export const revokeJoinTokenOfSpace = (input: {
  readonly spaceId: string
  readonly tokenId: string
}) =>
  Effect.gen(function* () {
    const control = yield* controlOf
    const database = yield* SqliteGatewayDatabase
    const token = yield* joinTokenById(database, input.tokenId)
    if (token === undefined || token.spaceId !== input.spaceId)
      return yield* new JoinedPlaceRefused({
        code: "not_found",
        message: `This Space has no token ${input.tokenId}.`,
      })
    const now = yield* Clock.currentTimeMillis
    yield* revokeJoinToken(database, input.tokenId, now)
    for (const place of yield* joinedPlacesOfToken(database, input.tokenId))
      if (place.state !== "gone")
        yield* control.release(
          place.instanceId,
          "The token it joined with was revoked.",
        )
    yield* control.publish
    yield* control.reconcile
    yield* announceSpacePlacesChanged(input.spaceId)
    const places = yield* joinedPlacesOfToken(database, input.tokenId)
    const revoked = yield* joinTokenById(database, input.tokenId)
    return tokenView(revoked ?? token, places, now, control.live.links)
  })

export const listJoinedPlaces = (spaceId: string) =>
  Effect.gen(function* () {
    const control = yield* controlOf
    const database = yield* SqliteGatewayDatabase
    const places = yield* joinedPlacesOfSpace(database, spaceId)
    return places.map((place) => {
      const view = joinedPlaceOf(place)
      return view.state === "running" &&
        !control.live.links.has(place.instanceId)
        ? { ...view, state: "away" as const }
        : view
    })
  })

export const releaseJoinedPlace = (input: {
  readonly spaceId: string
  readonly placeId: string
  readonly reason: string
}) =>
  Effect.gen(function* () {
    const control = yield* controlOf
    const database = yield* SqliteGatewayDatabase
    const place = yield* joinedPlaceByPlaceId(database, input.placeId)
    if (place === undefined || place.spaceId !== input.spaceId)
      return yield* new JoinedPlaceRefused({
        code: "not_found",
        message: `This Space has no joined place ${input.placeId}.`,
      })
    if (place.state !== "gone") {
      yield* control.release(place.instanceId, input.reason)
      yield* control.publish
      yield* control.reconcile
    }
    const after = yield* joinedPlaceByPlaceId(database, input.placeId)
    return joinedPlaceOf(after ?? place)
  })

export const forgetJoinedPlacesOf = (input: {
  readonly spaceIds: ReadonlyArray<string>
  readonly personId?: string | undefined
  readonly reason: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const tokens = yield* joinTokensOfSpacesOrPerson(database, {
      spaceIds: input.spaceIds,
      personId: input.personId,
    })
    if (tokens.length === 0) return 0
    const service = yield* Effect.serviceOption(JoinedPlaces)
    const control = Option.isNone(service)
      ? Option.none<JoinedPlacesControl>()
      : yield* Deferred.poll(service.value.control).pipe(
          Effect.flatMap((polled) =>
            Option.isNone(polled)
              ? Effect.succeed(Option.none<JoinedPlacesControl>())
              : polled.value.pipe(Effect.map(Option.some)),
          ),
        )
    if (Option.isSome(control))
      for (const token of tokens)
        for (const place of yield* joinedPlacesOfToken(database, token.tokenId))
          if (place.state !== "gone")
            yield* control.value.release(place.instanceId, input.reason)
    yield* withSqliteTransaction(
      forgetJoinTokens(
        database,
        tokens.map((token) => token.tokenId),
      ),
      database,
    )
    if (Option.isSome(control)) {
      yield* control.value.publish
      yield* control.value.reconcile
    }
    return tokens.length
  })
