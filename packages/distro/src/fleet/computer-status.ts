import {
  COMPUTER_STATUS_CHANGED_PEER_PATH,
  COMPUTER_STATUS_MAX_ASKED,
  COMPUTER_STATUS_PEER_PATH,
  COMPUTER_STATUS_SCHEMA_VERSION,
  type ComputerStatusChangedPeerNotice,
  ComputerStatusChangedPeerNoticeSchema,
  type ComputerStatusPeerReply,
  ComputerStatusPeerRequestSchema,
  SPACE_VM_REBUILD_PEER_PATH,
  SpaceVmRebuildPeerRequestSchema,
  SPACE_VM_SETUP_STATUS_PEER_PATH,
  type SpaceVmSetupStatusPeerReply,
  SpaceVmSetupStatusPeerRequestSchema,
  SPACE_PLACE_RUNNING_PEER_PATH,
  type SpacePlaceRunningPeerReply,
  SpacePlaceRunningPeerRequestSchema,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, Result, Schema } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { peerGapSentence, peerHeard } from "#outer/fleet/peer-protocol"
import {
  askComputer,
  ComputerPeerRequestError,
} from "#outer/fleet/computer-peer-request"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

const ASK_TIMEOUT = "5 seconds"
const NOTICE_TIMEOUT = "5 seconds"
const NOTICE_SETTLE = "500 millis"
const UNANSWERED_KEPT_MILLIS = 10_000

type ComputerStatusAsk = {
  readonly plugins?: boolean
  readonly places?: boolean
  readonly spaceSetups?: ReadonlyArray<string>
  readonly turns?: ReadonlyArray<{
    readonly taskId: string
    readonly turnIds: ReadonlyArray<string>
  }>
  readonly webhooks?: ReadonlyArray<string>
}

export type ComputerStatusAnswer = Extract<
  ComputerStatusPeerReply,
  { readonly kind: "status" }
>

export type ComputerStatusRead =
  | { readonly kind: "status"; readonly status: ComputerStatusAnswer }
  | { readonly kind: "unknown"; readonly message: string }

type ComputerStatusChange = {
  readonly plugins?: boolean
  readonly places?: boolean
  readonly spaces?: ReadonlyArray<string>
  readonly tasks?: ReadonlyArray<string>
}

type Unanswered = { readonly at: number }

const unanswered = new WeakMap<object, Map<string, Unanswered>>()

const unansweredOn = (database: SqliteGatewayDatabaseService) => {
  const held = unanswered.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, Unanswered>()
  unanswered.set(database.db, made)
  return made
}

export const cantReach = (name: string) =>
  `No access to ${name}, so how things stand on it now is not known.`

const peerServices = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  const local = yield* Effect.serviceOption(LocalComputerIdentity)
  const pairs = yield* Effect.serviceOption(OuterComputerPairingRepository)
  const availability = yield* Effect.serviceOption(ComputerAvailability)
  if (Option.isNone(database) || Option.isNone(local) || Option.isNone(pairs))
    return Option.none()
  return Option.some({
    database: database.value,
    local: local.value,
    pairs: pairs.value,
    availability,
  })
})

type PeerServices =
  Effect.Success<typeof peerServices> extends Option.Option<infer Services>
    ? Services
    : never

const withPeerServices = <A, E>(
  services: PeerServices,
  effect: Effect.Effect<
    A,
    E,
    | SqliteGatewayDatabase
    | LocalComputerIdentity
    | OuterComputerPairingRepository
  >,
) =>
  effect.pipe(
    Effect.provideService(SqliteGatewayDatabase, services.database),
    Effect.provideService(LocalComputerIdentity, services.local),
    Effect.provideService(OuterComputerPairingRepository, services.pairs),
  )

const awayNow = (services: PeerServices, computerId: string) =>
  Option.isNone(services.availability)
    ? Effect.succeed(false)
    : services.availability.value
        .away([computerId])
        .pipe(Effect.map((away) => away.has(computerId)))

export function askComputerStatus(input: {
  readonly personId: string
  readonly computerId: string
  readonly name: string
  readonly ask: ComputerStatusAsk
}) {
  return Effect.gen(function* () {
    const found = yield* peerServices
    if (Option.isNone(found))
      return {
        kind: "unknown",
        message: cantReach(input.name),
      } satisfies ComputerStatusRead
    const services = found.value
    const gap = peerGapSentence(services.database, {
      computerId: input.computerId,
      name: input.name,
    })
    if (gap !== undefined)
      return { kind: "unknown", message: gap } satisfies ComputerStatusRead
    const now = yield* Clock.currentTimeMillis
    const missed = unansweredOn(services.database).get(input.computerId)
    if (missed !== undefined && now - missed.at < UNANSWERED_KEPT_MILLIS)
      return {
        kind: "unknown",
        message: cantReach(input.name),
      } satisfies ComputerStatusRead
    if (yield* awayNow(services, input.computerId))
      return {
        kind: "unknown",
        message: cantReach(input.name),
      } satisfies ComputerStatusRead
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(ComputerStatusPeerRequestSchema)({
        schemaVersion: COMPUTER_STATUS_SCHEMA_VERSION,
        person,
        plugins: input.ask.plugins === true,
        places: input.ask.places === true,
        spaceSetups: (input.ask.spaceSetups ?? []).slice(
          0,
          COMPUTER_STATUS_MAX_ASKED,
        ),
        turns: (input.ask.turns ?? []).slice(0, COMPUTER_STATUS_MAX_ASKED),
        webhooks: (input.ask.webhooks ?? []).slice(
          0,
          COMPUTER_STATUS_MAX_ASKED,
        ),
      }),
    )
    const reply = yield* withPeerServices(
      services,
      askComputer({
        person,
        computerId: input.computerId,
        computerName: input.name,
        path: COMPUTER_STATUS_PEER_PATH,
        body,
        request: "computer-status.request",
        reply: "computer-status.reply",
        timeout: ASK_TIMEOUT,
      }),
    ).pipe(
      Effect.map(
        (answer): ComputerStatusRead =>
          answer.kind === "status"
            ? { kind: "status", status: answer }
            : { kind: "unknown", message: answer.message },
      ),
      Effect.result,
    )
    const answeredAt = yield* Clock.currentTimeMillis
    if (Result.isSuccess(reply)) {
      unansweredOn(services.database).delete(input.computerId)
      return reply.success
    }
    if (
      reply.failure instanceof ComputerPeerRequestError &&
      reply.failure.callUnknown === true
    ) {
      unansweredOn(services.database).delete(input.computerId)
      return {
        kind: "unknown",
        message: reply.failure.message,
      } satisfies ComputerStatusRead
    }
    unansweredOn(services.database).set(input.computerId, { at: answeredAt })
    return {
      kind: "unknown",
      message: cantReach(input.name),
    } satisfies ComputerStatusRead
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "How another computer stands now could not be asked.",
        cause,
      ).pipe(
        Effect.as<ComputerStatusRead>({
          kind: "unknown",
          message: cantReach(input.name),
        }),
      ),
    ),
  )
}

export function forgetUnanswered(computerId: string) {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isSome(database)) unansweredOn(database.value).delete(computerId)
  })
}

type PendingChange = {
  plugins: boolean
  places: boolean
  readonly spaces: Set<string>
  readonly tasks: Set<string>
  scheduled: boolean
}

const pendingChanges = new WeakMap<object, PendingChange>()

const pendingOn = (database: SqliteGatewayDatabaseService) => {
  const held = pendingChanges.get(database.db)
  if (held !== undefined) return held
  const made: PendingChange = {
    plugins: false,
    places: false,
    spaces: new Set(),
    tasks: new Set(),
    scheduled: false,
  }
  pendingChanges.set(database.db, made)
  return made
}

const hostOwnerOf = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
    .pipe(Effect.map((row) => row?.personId ?? null))

const sendPending = (services: PeerServices) =>
  Effect.gen(function* () {
    yield* Effect.sleep(NOTICE_SETTLE)
    const pending = pendingOn(services.database)
    const change = {
      plugins: pending.plugins,
      places: pending.places,
      spaces: [...pending.spaces].slice(0, COMPUTER_STATUS_MAX_ASKED),
      tasks: [...pending.tasks].slice(0, COMPUTER_STATUS_MAX_ASKED),
    }
    pending.plugins = false
    pending.places = false
    pending.spaces.clear()
    pending.tasks.clear()
    pending.scheduled = false
    yield* sendNotice(services, change, false)
  })

const sendNotice = (
  services: PeerServices,
  change: Omit<ComputerStatusChangedPeerNotice, "schemaVersion" | "person">,
  evenToAway: boolean,
) =>
  Effect.gen(function* () {
    const personId = yield* hostOwnerOf(services.database)
    if (personId === null) return
    const local = yield* services.local.current()
    const peers = (yield* services.pairs.listActivePairedComputers({
      personId,
    }))
      .map((pair) => pair.peer)
      .filter(
        (peer) =>
          peer.computerId !== local.computerId &&
          peerHeard(services.database, peer.computerId),
      )
    if (peers.length === 0) return
    const person = personRef(personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(ComputerStatusChangedPeerNoticeSchema)({
        schemaVersion: COMPUTER_STATUS_SCHEMA_VERSION,
        person,
        ...change,
      }),
    )
    yield* Effect.forEach(
      peers,
      (peer) =>
        Effect.gen(function* () {
          if (!evenToAway && (yield* awayNow(services, peer.computerId))) return
          yield* withPeerServices(
            services,
            askComputer({
              person,
              computerId: peer.computerId,
              computerName: peer.displayName,
              path: COMPUTER_STATUS_CHANGED_PEER_PATH,
              body,
              request: "computer-status.changed",
              reply: "computer-status.changed-reply",
              timeout: NOTICE_TIMEOUT,
            }),
          ).pipe(Effect.ignore)
        }),
      { concurrency: "unbounded", discard: true },
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The person's other computers were not told that how things stand on this computer changed; they see it on their next read.",
        cause,
      ),
    ),
  )

export const noticeComputerBack = peerServices.pipe(
  Effect.flatMap((found) =>
    Option.isNone(found)
      ? Effect.void
      : sendNotice(
          found.value,
          { plugins: false, places: false, spaces: [], tasks: [] },
          true,
        ).pipe(Effect.forkDetach, Effect.asVoid),
  ),
)

export function noticeComputerStatusChanged(change: ComputerStatusChange) {
  return Effect.gen(function* () {
    const found = yield* peerServices
    if (Option.isNone(found)) return
    const pending = pendingOn(found.value.database)
    if (change.plugins === true) pending.plugins = true
    if (change.places === true) pending.places = true
    for (const spaceId of change.spaces ?? []) pending.spaces.add(spaceId)
    for (const taskId of change.tasks ?? []) pending.tasks.add(taskId)
    if (pending.scheduled) return
    pending.scheduled = true
    yield* sendPending(found.value).pipe(Effect.forkDetach, Effect.asVoid)
  })
}

export function askSpaceVmRebuild(input: {
  readonly personId: string
  readonly computerId: string
  readonly name: string
  readonly spaceId: string
  readonly placeId: string
}) {
  return Effect.gen(function* () {
    const found = yield* peerServices
    if (Option.isNone(found)) return Option.some(cantReach(input.name))
    const gap = peerGapSentence(found.value.database, {
      computerId: input.computerId,
      name: input.name,
    })
    if (gap !== undefined) return Option.some(gap)
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(SpaceVmRebuildPeerRequestSchema)({
        schemaVersion: COMPUTER_STATUS_SCHEMA_VERSION,
        person,
        spaceId: input.spaceId,
        placeId: input.placeId,
      }),
    )
    return yield* withPeerServices(
      found.value,
      askComputer({
        person,
        computerId: input.computerId,
        computerName: input.name,
        path: SPACE_VM_REBUILD_PEER_PATH,
        body,
        request: "space-vm-rebuild.request",
        reply: "space-vm-rebuild.reply",
        timeout: "20 seconds",
      }),
    ).pipe(
      Effect.map((reply) =>
        reply.kind === "accepted"
          ? Option.none<string>()
          : Option.some(reply.message),
      ),
      Effect.catch((cause) => Effect.succeed(Option.some(cause.message))),
    )
  })
}

export function askSpaceVmSetupStatus(input: {
  readonly personId: string
  readonly computerId: string
  readonly name: string
  readonly spaceId: string
  readonly placeId: string
}) {
  return Effect.gen(function* () {
    const found = yield* peerServices
    if (Option.isNone(found))
      return {
        kind: "refused",
        message: cantReach(input.name),
      } satisfies SpaceVmSetupStatusPeerReply
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(SpaceVmSetupStatusPeerRequestSchema)({
        schemaVersion: COMPUTER_STATUS_SCHEMA_VERSION,
        person,
        spaceId: input.spaceId,
        placeId: input.placeId,
      }),
    )
    return yield* withPeerServices(
      found.value,
      askComputer({
        person,
        computerId: input.computerId,
        computerName: input.name,
        path: SPACE_VM_SETUP_STATUS_PEER_PATH,
        body,
        request: "space-vm-setup-status.request",
        reply: "space-vm-setup-status.reply",
        timeout: ASK_TIMEOUT,
      }),
    ).pipe(
      Effect.catch((cause) =>
        Effect.succeed<SpaceVmSetupStatusPeerReply>({
          kind: "refused",
          message: cause.message,
        }),
      ),
    )
  })
}

export function askSpacePlaceRunning(input: {
  readonly personId: string
  readonly computerId: string
  readonly name: string
  readonly spaceId: string
  readonly placeId: string
}) {
  return Effect.gen(function* () {
    const found = yield* peerServices
    if (Option.isNone(found))
      return {
        kind: "refused",
        message: cantReach(input.name),
      } satisfies SpacePlaceRunningPeerReply
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(SpacePlaceRunningPeerRequestSchema)({
        schemaVersion: COMPUTER_STATUS_SCHEMA_VERSION,
        person,
        spaceId: input.spaceId,
        placeId: input.placeId,
      }),
    )
    return yield* withPeerServices(
      found.value,
      askComputer({
        person,
        computerId: input.computerId,
        computerName: input.name,
        path: SPACE_PLACE_RUNNING_PEER_PATH,
        body,
        request: "space-place-running.request",
        reply: "space-place-running.reply",
        timeout: ASK_TIMEOUT,
      }),
    ).pipe(
      Effect.catch((cause) =>
        Effect.succeed<SpacePlaceRunningPeerReply>({
          kind: "refused",
          message: cause.message,
        }),
      ),
    )
  })
}
