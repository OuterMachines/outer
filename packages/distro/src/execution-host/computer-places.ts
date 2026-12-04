import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type PlaceDeclaration,
  PlaceDeclarationSchema,
} from "@outer/gate/contracts/place"
import {
  type ExecutionConfinementClass,
  ExecutionConfinementClassSchema,
} from "@outer/gate/contracts/execution-host"
import {
  fleetOwnerFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  ComputerSystemSchema,
  type ComputerSystem,
  ComputerIdentityRefSchema,
} from "@outer/gate/contracts/computer-identity"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Schema, Struct } from "effect"
import { offeredPlaceReports } from "#outer/execution-host/offered-places"
import { announceAnotherComputersPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import { PlaceRegistry } from "#outer/execution-host/registry"
import {
  journalDigest,
  journalRefusal,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/seated-stream"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import {
  computerSystemOf,
  GatewayMachineProbe,
} from "#outer/vm-place/machine-facts"

const COMPUTER_PLACES_OFFERED = "fleet.computer.places.offered"
const COMPUTER_PLACES_OFFERED_VERSION = 2

const KEPT_ON_ITS_COMPUTER = ["folderViews", "standing"] as const

export const placeFieldsOlderComputersWrite = {
  poolSize: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}

const ComputerPlacesOfferedSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
  system: Schema.optional(ComputerSystemSchema),
  places: Schema.Array(
    Schema.Struct({
      ...Struct.omit(PlaceDeclarationSchema.fields, KEPT_ON_ITS_COMPUTER),
      confinement: ExecutionConfinementClassSchema,
      ...placeFieldsOlderComputersWrite,
    }),
  ),
})

const subjectOf = (computerId: string) => `computer-places:${computerId}`

export const computerPlacesOfferedKind = defineJournalKind({
  kind: COMPUTER_PLACES_OFFERED,
  version: COMPUTER_PLACES_OFFERED_VERSION,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Binding a Space's places and launching a Task's list know which places each of the person's other computers offers, even while that computer is offline. The computer also reports its OS and architecture for the read-only computers.json view, so a Task can choose a compatible computer.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's other computers binds a Space's places and picks a compatible computer for a Task from what this computer offers while it is offline.",
  },
  schema: ComputerPlacesOfferedSchema,
  subject: (value) => Effect.succeed(subjectOf(value.computer.computerId)),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.author.kind === "runtime" &&
    entry.admittedBy.computer.computerId === value.computer.computerId &&
    entry.content.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "domain_refused",
            "A computer states only its own system and places, on its person's own stream.",
          ),
        ),
  summary: ({ value }) =>
    value.places.length === 0
      ? "This computer offers no places."
      : `This computer offers ${value.places.map((place) => place.displayName).join(", ")}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
  admitted: ({ value, database }) =>
    announceAnotherComputersPlacesChanged({
      computerId: value.computer.computerId,
      database,
    }),
})

export type ComputerPlaces = {
  readonly computerId: string
  readonly entryId: string
  readonly system?: ComputerSystem
  readonly places: ReadonlyArray<
    Omit<PlaceDeclaration, (typeof KEPT_ON_ITS_COMPUTER)[number]> & {
      readonly confinement: ExecutionConfinementClass
    }
  >
}

export function latestByComputer<
  Value extends { readonly computer: { readonly computerId: string } },
>(
  entries: ReadonlyArray<{
    readonly entryId: string
    readonly authoredAt: string
    readonly value: Value
  }>,
) {
  const latest = new Map<string, (typeof entries)[number]>()
  for (const entry of entries) {
    const prior = latest.get(entry.value.computer.computerId)
    if (
      prior === undefined ||
      prior.authoredAt < entry.authoredAt ||
      (prior.authoredAt === entry.authoredAt &&
        compareCanonicalText(prior.entryId, entry.entryId) < 0)
    )
      latest.set(entry.value.computer.computerId, entry)
  }
  return latest
}

const offeredDecoded = new Map<
  string,
  typeof ComputerPlacesOfferedSchema.Type
>()

export function readComputerPlaces(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: FleetOwnerRef
}) {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database: input.database,
      scope: fleetOwnerFactScope(input.person),
      groups: ["configuration"],
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        COMPUTER_PLACES_OFFERED,
        COMPUTER_PLACES_OFFERED_VERSION,
      ),
    })
    const decoded = yield* Effect.forEach(
      entries.filter((entry) => entry.kind === COMPUTER_PLACES_OFFERED),
      (entry) =>
        Effect.suspend(() => {
          const known = offeredDecoded.get(entry.entryId)
          return known !== undefined
            ? Effect.succeed(known)
            : Schema.decodeUnknownEffect(ComputerPlacesOfferedSchema)(
                entry.value,
              ).pipe(
                Effect.tap((decoded) =>
                  Effect.sync(() => offeredDecoded.set(entry.entryId, decoded)),
                ),
              )
        }).pipe(
          Effect.map((value) => ({
            entryId: entry.entryId,
            authoredAt: entry.authoredAt,
            value,
          })),
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "A computer's stored places are invalid.",
              cause,
            ),
          ),
        ),
    )
    return [...latestByComputer(decoded).values()].map(
      (entry): ComputerPlaces => ({
        computerId: entry.value.computer.computerId,
        entryId: entry.entryId,
        ...(entry.value.system === undefined
          ? {}
          : { system: entry.value.system }),
        places: entry.value.places,
      }),
    )
  })
}

export const publishComputerPlaces = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const host = yield* database.db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
  const personId = host?.personId ?? null
  if (personId === null) return false
  const person = personRef(personId)
  const computer = yield* (yield* LocalComputerIdentity).current()
  const system = computerSystemOf(yield* (yield* GatewayMachineProbe).observe)
  const places = (yield* offeredPlaceReports(yield* PlaceRegistry))
    .filter(
      (report) =>
        report.computerId === computer.computerId &&
        report.joined === undefined,
    )
    .map((report) => ({
      ...Struct.omit(report.declared, KEPT_ON_ITS_COMPUTER),
      confinement: report.confinement,
    }))
    .toSorted((left, right) =>
      compareCanonicalText(left.placeId, right.placeId),
    )
  const recorded = (yield* readComputerPlaces({ database, person })).find(
    (listed) => listed.computerId === computer.computerId,
  )
  if (
    recorded !== undefined &&
    canonicalJson(recorded.system ?? null) === canonicalJson(system) &&
    canonicalJson(recorded.places) === canonicalJson(places)
  )
    return false
  const value = yield* computerPlacesOfferedKind.encode({
    computer: { computerId: computer.computerId },
    system,
    places,
  })
  const idempotencyKey = yield* journalDigest("computer-places.offered", {
    computerId: computer.computerId,
    after: recorded?.entryId ?? null,
    previous: recorded?.places ?? null,
    previousSystem: recorded?.system ?? null,
    system,
    places,
  })
  yield* (yield* Journal).commit({
    owner: person,
    kind: computerPlacesOfferedKind.kind,
    subject: subjectOf(computer.computerId),
    idempotencyKey,
    input: value,
    author: { kind: "runtime", personId: personId },
    decide: Effect.succeed([
      {
        kind: computerPlacesOfferedKind,
        value,
        changes: [],
        causes: [],
        content: [],
      },
    ]),
  })
  return true
})
