import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { and, eq, like } from "drizzle-orm"
import { outerLeadBackfill, outerLeadObjects } from "#outer/lead/lead-schema"
import { computerSyncFaults } from "#outer/lead/task-sync-faults"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  LEAD_WRITE_SCHEMA,
  type LeadObject,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LEAD_COMPUTER_STATUS_SCHEMA,
  LeadComputerStatusValueSchema,
  leadComputerStatusKey,
  type LeadComputerGoing,
  type LeadComputerState,
  type LeadComputerStatusValue,
  type LeadComputerStatusView,
} from "@outer/gate/contracts/lead-computer-status"
import type { SignedComputerAddresses } from "@outer/gate/contracts/computer-addresses"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Equal,
  Option,
  Schema,
  type Types,
} from "effect"
import { localComputerAddresses } from "#outer/computers/computer-address-exchange"
import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { LEAD_CHANNEL_OFFERS_HERE } from "#outer/lead/lead-channel-invites"
import { writeServicesForOwner } from "#outer/lead/computer-services-object"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  afterGatewayStarted,
  gatewayHasStarted,
} from "#outer/runtime/gateway-started"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { OuterUsersRepository } from "#outer/users/repository"

const STATUS_WRITE_TRIES = 3
const STARTING_WRITE_WITHIN = "2 seconds"

const decodeStatus = Schema.decodeUnknownOption(LeadComputerStatusValueSchema)

type GoingHere = { now: LeadComputerGoing | undefined }

const goingHere: GoingHere = { now: undefined }

type StoppingHere = { say: Effect.Effect<void> }

const stoppingHere: StoppingHere = { say: Effect.void }

export const sayStopping = Effect.suspend(() => stoppingHere.say)

const statusObject = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const answer = yield* clients.of(owner).read({
      keys: [leadComputerStatusKey(yield* clients.computer)],
    })
    return answer.outcome === "read"
      ? Option.fromUndefinedOr(answer.objects[0])
      : Option.none<LeadObject>()
  })

const releaseHere = Effect.try(
  () => currentRuntimeExecutableIdentity().releaseVersion,
).pipe(
  Effect.option,
  Effect.map((version) =>
    Option.isSome(version) && version.value !== undefined
      ? { version: version.value }
      : null,
  ),
)

const stateHere = Effect.gen(function* () {
  if (yield* gatewayUpdateProbation) return "updating" as const
  return (yield* gatewayHasStarted) ? ("ready" as const) : ("starting" as const)
})

const addressesHere = localComputerAddresses.pipe(
  Effect.map(Option.some),
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.failCause(cause)
      : Effect.logWarning(
          "This computer could not sign its address list for its status.",
          { cause: Cause.pretty(cause) },
        ).pipe(Effect.as(Option.none<SignedComputerAddresses>())),
  ),
)

const sameAddresses = (
  held: SignedComputerAddresses | null,
  here: SignedComputerAddresses | null,
) =>
  held === null || here === null
    ? held === here
    : held.payload.generation === here.payload.generation &&
      held.signature === here.signature

const historyCompleteHere = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return true
    const row = yield* database.value.db
      .select({ state: outerLeadBackfill.state })
      .from(outerLeadBackfill)
      .where(eq(outerLeadBackfill.owner, leadOwnerId(owner)))
      .get()
      .pipe(Effect.orElseSucceed(() => undefined))
    return row?.state !== "running"
  })

const announcedHere = new Set<string>()
const writeStatus = (owner: LeadOwner, state: LeadComputerState) =>
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const client = clients.of(owner)
    const signer = yield* LeadSigner
    const here = yield* clients.computer
    const key = leadComputerStatusKey(here)
    const release = yield* releaseHere
    const signed = yield* addressesHere
    const historyComplete = yield* historyCompleteHere(owner)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const measured = Option.isSome(database)
      ? yield* computerSyncFaults(database.value, leadOwnerId(owner))
      : undefined
    for (let tried = 0; tried < STATUS_WRITE_TRIES; tried += 1) {
      const current = yield* statusObject(owner)
      const version = Option.isSome(current) ? current.value.version : null
      const held = Option.isSome(current)
        ? decodeStatus(current.value.value)
        : Option.none<LeadComputerStatusValue>()
      const addresses = Option.getOrElse(signed, () =>
        Option.isSome(held) ? held.value.addresses : null,
      )
      const syncFaults =
        measured !== undefined
          ? measured.faults
          : Option.isSome(held)
            ? held.value.syncFaults
            : undefined
      const syncCatchingUp =
        measured !== undefined
          ? measured.catchingUp
          : Option.isSome(held)
            ? held.value.syncCatchingUp
            : undefined
      const announced = announcedHere.has(leadOwnerId(owner))
      if (
        announced &&
        Option.isSome(held) &&
        held.value.state === state &&
        held.value.release?.version === release?.version &&
        sameAddresses(held.value.addresses, addresses) &&
        held.value.offlineProtocol === 1 &&
        held.value.offers.join(",") === LEAD_CHANNEL_OFFERS_HERE.join(",") &&
        (held.value.historyComplete ?? true) === historyComplete &&
        Equal.equals(held.value.syncFaults ?? [], syncFaults ?? []) &&
        Equal.equals(held.value.syncCatchingUp, syncCatchingUp) &&
        held.value.going?.kind === goingHere.now?.kind &&
        held.value.going?.at === goingHere.now?.at
      )
        return
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const value: Types.Mutable<LeadComputerStatusValue> = {
        schema: LEAD_COMPUTER_STATUS_SCHEMA,
        state,
        release,
        since:
          announced && Option.isSome(held) && held.value.state === state
            ? held.value.since
            : at,
        addresses,
        offers: LEAD_CHANNEL_OFFERS_HERE,
        offlineProtocol: 1,
        historyComplete,
      }
      if (syncFaults !== undefined && syncFaults.length > 0)
        value.syncFaults = syncFaults
      if (syncCatchingUp !== undefined) value.syncCatchingUp = syncCatchingUp
      if (goingHere.now !== undefined) value.going = goingHere.now
      const write = yield* signer.write({
        schema: LEAD_WRITE_SCHEMA,
        author: here,
        owner,
        key,
        expected: version,
        value,
        content: [],
        writtenAt: at,
      })
      const answer = yield* client.write({ write })
      if (answer.outcome === "written") {
        announcedHere.add(leadOwnerId(owner))
        return
      }
      if (answer.reason !== "version_moved") {
        yield* Effect.logWarning("This computer's lead refused its status.", {
          reason: answer.reason,
          message: answer.message,
        })
        return
      }
    }
  })

const writeStatusHere = (owner: LeadOwner) =>
  Effect.gen(function* () {
    yield* writeStatus(owner, yield* stateHere)
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not write its status to its lead.",
        { cause: Cause.pretty(cause) },
      ),
    ),
  )

export const refreshStatusForOwner = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const clients = yield* Effect.serviceOption(LeadClients)
    const signer = yield* Effect.serviceOption(LeadSigner)
    const keys = yield* Effect.serviceOption(ComputerKeyService)
    if (Option.isNone(clients) || Option.isNone(signer) || Option.isNone(keys))
      return
    yield* writeStatusHere(owner).pipe(
      Effect.provideService(LeadClients, clients.value),
      Effect.provideService(LeadSigner, signer.value),
      Effect.provideService(ComputerKeyService, keys.value),
    )
  })

export const writeStatusForNewOwner = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const clients = yield* Effect.serviceOption(LeadClients)
    const signer = yield* Effect.serviceOption(LeadSigner)
    if (Option.isNone(clients) || Option.isNone(signer)) return
    yield* writeStatusHere(owner).pipe(
      Effect.provideService(LeadClients, clients.value),
      Effect.provideService(LeadSigner, signer.value),
    )
    yield* writeServicesForOwner(owner)
  })

const writeStatusForEveryOwner = Effect.gen(function* () {
  for (const personId of yield* (yield* OuterUsersRepository).listActivePersons())
    yield* writeStatusHere(personRef(personId))
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("This computer could not write its status to its lead.", {
      cause: Cause.pretty(cause),
    }),
  ),
)

const STATUS_LOOKED_AT_EVERY = Duration.seconds(30)

export const sayGoing = (kind: LeadComputerGoing["kind"] | undefined) =>
  Effect.gen(function* () {
    goingHere.now =
      kind === undefined
        ? undefined
        : { kind, at: new Date(yield* Clock.currentTimeMillis).toISOString() }
    const clients = yield* Effect.serviceOption(LeadClients)
    const signer = yield* Effect.serviceOption(LeadSigner)
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    const keys = yield* Effect.serviceOption(ComputerKeyService)
    if (
      Option.isNone(clients) ||
      Option.isNone(signer) ||
      Option.isNone(users) ||
      Option.isNone(keys)
    )
      return
    yield* writeStatusForEveryOwner.pipe(
      Effect.provideService(LeadClients, clients.value),
      Effect.provideService(LeadSigner, signer.value),
      Effect.provideService(OuterUsersRepository, users.value),
      Effect.provideService(ComputerKeyService, keys.value),
      Effect.timeoutOption(STARTING_WRITE_WITHIN),
    )
  })

export const startComputerStatusObject = Effect.gen(function* () {
  const context = yield* Effect.context<
    LeadClients | LeadSigner | OuterUsersRepository
  >()
  stoppingHere.say = sayGoing("stopping").pipe(
    Effect.provide(context),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not tell its lead it is stopping.",
        { cause: Cause.pretty(cause) },
      ),
    ),
  )
  yield* writeStatusForEveryOwner.pipe(
    Effect.timeoutOption(STARTING_WRITE_WITHIN),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not write its status to its lead.",
        { cause: Cause.pretty(cause) },
      ),
    ),
  )
  yield* Effect.forkScoped(
    writeStatusForEveryOwner.pipe(
      Effect.andThen(
        Effect.forever(
          Effect.sleep(STATUS_LOOKED_AT_EVERY).pipe(
            Effect.andThen(writeStatusForEveryOwner),
          ),
        ),
      ),
      afterGatewayStarted,
    ),
  )
})

const STATUS_KEY = /^computer\/([^/]+)\/status$/u

export const goingComputers = (
  owner: LeadOwner,
  computers: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const going = new Set<string>()
    if (computers.length === 0) return Option.some(going)
    const answer = yield* (yield* LeadClients)
      .of(owner)
      .read({ keys: computers.map(leadComputerStatusKey) })
    if (answer.outcome !== "read") return Option.none<Set<string>>()
    for (const object of answer.objects) {
      const computer = STATUS_KEY.exec(object.key)?.[1]
      const value = decodeStatus(object.value)
      if (
        computer !== undefined &&
        Option.isSome(value) &&
        value.value.going !== undefined
      )
        going.add(computer)
    }
    return Option.some(going)
  }).pipe(Effect.orElseSucceed(() => Option.none<Set<string>>()))

export const incompleteHistoryComputers = (
  owner: LeadOwner,
  computers: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const incomplete = new Set<string>()
    if (computers.length === 0) return incomplete
    const answer = yield* (yield* LeadClients)
      .of(owner)
      .read({ keys: computers.map(leadComputerStatusKey) })
    if (answer.outcome !== "read") return incomplete
    for (const object of answer.objects) {
      const computer = STATUS_KEY.exec(object.key)?.[1]
      const value = decodeStatus(object.value)
      if (
        computer !== undefined &&
        Option.isSome(value) &&
        value.value.historyComplete === false
      )
        incomplete.add(computer)
    }
    return incomplete
  }).pipe(Effect.orElseSucceed(() => new Set<string>()))

const decodeStoredStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerStatusValueSchema),
)
export const statusViewsOf = (owner: LeadOwner) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, leadOwnerId(owner)),
          like(outerLeadObjects.key, "computer/%/status"),
        ),
      )
      .all()
    const views = new Map<string, LeadComputerStatusView>()
    for (const row of rows) {
      const computer = STATUS_KEY.exec(row.key)?.[1]
      const held = decodeStoredStatus(row.valueJson)
      if (computer === undefined || Option.isNone(held)) continue
      const { state, release, since, offers, syncFaults, syncCatchingUp } =
        held.value
      const view: Types.Mutable<LeadComputerStatusView> = {
        state,
        release,
        since,
        offers,
        version: row.version,
        revision: row.revision,
      }
      if (syncFaults !== undefined) view.syncFaults = syncFaults
      if (syncCatchingUp !== undefined) view.syncCatchingUp = syncCatchingUp
      views.set(computer, view)
    }
    return views
  }).pipe(Effect.orElseSucceed(() => new Map<string, LeadComputerStatusView>()))
