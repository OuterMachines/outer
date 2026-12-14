import { personRef } from "@outer/gate/contracts/context-identity"
import { placeKey, PlaceIdSchema } from "@outer/gate/contracts/place"
import {
  PlaceSizeRangeSchema,
  PlaceSizeSchema,
} from "@outer/gate/contracts/place-requirements"
import {
  fleetOwnerFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Option, Schema } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { latestByComputer } from "#outer/execution-host/latest-by-computer"
import { announceAnotherComputersPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import {
  type PlaceVmFact,
  readLocalPlaceVmFacts,
} from "#outer/execution-host/space-vm-place"
import {
  journalDigest,
  journalReadableRecordSchemaVersions,
  journalRefusal,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/record-reads"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const COMPUTER_VM_PLACES = "fleet.computer.places.vms"
const COMPUTER_VM_PLACES_VERSION = 1

const ComputerVmPlaceSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  directNetwork: Schema.Boolean,
  sizes: Schema.NullOr(PlaceSizeRangeSchema),
  defaultSize: Schema.NullOr(PlaceSizeSchema),
  pluginId: Schema.optional(Schema.NonEmptyString),
})
type ComputerVmPlace = typeof ComputerVmPlaceSchema.Type

const ComputerVmPlacesSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
  places: Schema.Array(ComputerVmPlaceSchema),
})

const subjectOf = (computerId: string) => `computer-vm-places:${computerId}`

export const computerVmPlacesKind = defineJournalKind({
  kind: COMPUTER_VM_PLACES,
  version: COMPUTER_VM_PLACES_VERSION,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "A Space's place settings on each of the person's computers show a VM another of their computers runs as a VM, with the sizes and network that computer offers it at, and check a size chosen for it against them, even while that computer is asleep or off.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's other computers shows and checks the settings of a VM this computer runs from what this computer last said about it while it is asleep or off.",
  },
  schema: ComputerVmPlacesSchema,
  subject: (value) => Effect.succeed(subjectOf(value.computer.computerId)),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.author.kind === "runtime" &&
    entry.writtenBy.computer.computerId === value.computer.computerId &&
    entry.content.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "A computer states only its own VMs, on its person's own stream.",
          ),
        ),
  summary: ({ value }) =>
    value.places.length === 0
      ? "This computer runs no VMs."
      : `This computer runs ${value.places.map((place) => place.placeId).join(", ")} as VMs.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
  admitted: ({ value, database }) =>
    announceAnotherComputersPlacesChanged({
      computerId: value.computer.computerId,
      database,
    }),
})

type ComputerVmPlaces = {
  readonly computerId: string
  readonly entryId: string
  readonly places: ReadonlyArray<ComputerVmPlace>
}

export function readComputerVmPlaces(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: FleetOwnerRef
}) {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database: input.database,
      scope: fleetOwnerFactScope(input.person),
      groups: ["configuration"],
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        COMPUTER_VM_PLACES,
        COMPUTER_VM_PLACES_VERSION,
      ),
    })
    const decoded = yield* Effect.forEach(
      entries.filter((entry) => entry.kind === COMPUTER_VM_PLACES),
      (entry) =>
        Schema.decodeUnknownEffect(ComputerVmPlacesSchema)(entry.value).pipe(
          Effect.map((value) => ({
            entryId: entry.entryId,
            authoredAt: entry.authoredAt,
            value,
          })),
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "A computer's stored VMs are invalid.",
              cause,
            ),
          ),
        ),
    )
    return [...latestByComputer(decoded).values()].map(
      (entry): ComputerVmPlaces => ({
        computerId: entry.value.computer.computerId,
        entryId: entry.entryId,
        places: entry.value.places,
      }),
    )
  })
}

const hostPerson = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
    .pipe(Effect.map((host) => Option.fromNullishOr(host?.personId)))

const statedOf = (placeId: string, fact: PlaceVmFact): ComputerVmPlace => ({
  placeId,
  directNetwork: fact.vm.directNetwork,
  sizes: fact.vm.sizes,
  defaultSize: fact.vm.defaultSize,
  ...(fact.pluginId === undefined ? {} : { pluginId: fact.pluginId }),
})

export const publishComputerVmPlaces = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const personId = yield* hostPerson(database)
  if (Option.isNone(personId)) return false
  const person = personRef(personId.value)
  const computer = yield* (yield* LocalComputerIdentity).current()
  const recorded = (yield* readComputerVmPlaces({
    database,
    person,
  })).find((listed) => listed.computerId === computer.computerId)
  const live = yield* readLocalPlaceVmFacts
  if (Option.isNone(live)) return false
  const stated = new Map(
    (recorded?.places ?? []).map((place) => [place.placeId, place] as const),
  )
  for (const [placeId, fact] of live.value)
    stated.set(placeId, statedOf(placeId, fact))
  const places = [...stated.values()].toSorted((left, right) =>
    compareCanonicalText(left.placeId, right.placeId),
  )
  if (
    recorded !== undefined &&
    canonicalJson(recorded.places) === canonicalJson(places)
  )
    return false
  const value = yield* computerVmPlacesKind.encode({
    computer: { computerId: computer.computerId },
    places,
  })
  const idempotencyKey = yield* journalDigest("computer-vm-places", {
    computerId: computer.computerId,
    after: recorded?.entryId ?? null,
    places,
  })
  yield* (yield* Journal).commit({
    owner: person,
    kind: computerVmPlacesKind.kind,
    subject: subjectOf(computer.computerId),
    idempotencyKey,
    input: value,
    author: { kind: "runtime", personId: personId.value },
    decide: Effect.succeed([
      {
        kind: computerVmPlacesKind,
        value,
        changes: [],
        causes: [],
        content: [],
      },
    ]),
  })
  return true
})

const publishedPlaceVmFacts = Effect.gen(function* () {
  const found = new Map<string, PlaceVmFact>()
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  if (Option.isNone(database)) return found
  const personId = yield* hostPerson(database.value)
  if (Option.isSome(personId))
    for (const computer of yield* readComputerVmPlaces({
      database: database.value,
      person: personRef(personId.value),
    }))
      for (const place of computer.places)
        found.set(placeKey(place.placeId, computer.computerId), {
          vm: {
            available: true,
            directNetwork: place.directNetwork,
            sizes: place.sizes,
            defaultSize: place.defaultSize,
          },
          ...(place.pluginId === undefined ? {} : { pluginId: place.pluginId }),
        })
  return found
})

export const readPublishedPlaceVmFacts = publishedPlaceVmFacts.pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "The VMs the person's computers stated could not be read; places show without their VM sizes until the next read.",
      cause,
    ).pipe(Effect.as(new Map<string, PlaceVmFact>())),
  ),
)

export const readPlaceVmFacts = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  const computers = yield* Effect.serviceOption(LocalComputerIdentity)
  if (Option.isNone(database) || Option.isNone(computers))
    return new Map<string, PlaceVmFact>()
  const found = yield* publishedPlaceVmFacts
  const here = (yield* computers.value.current()).computerId
  const live = yield* readLocalPlaceVmFacts
  if (Option.isSome(live))
    for (const [placeId, fact] of live.value)
      found.set(placeKey(placeId, here), fact)
  return found
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "The VMs of the person's computers could not be read; their places show without VM settings until the next read.",
      cause,
    ).pipe(Effect.as(new Map<string, PlaceVmFact>())),
  ),
)
