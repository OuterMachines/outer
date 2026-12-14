import { canonicalJson } from "@outer/utils/canonical-json"
import { journalDigest } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  fleetOwnerFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { PlaceIdSchema, placeKey } from "@outer/gate/contracts/place"
import { PlaceGpusSchema } from "@outer/gate/contracts/place-requirements"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Schema } from "effect"
import { latestByComputer } from "#outer/execution-host/latest-by-computer"
import { announceAnotherComputersPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import {
  journalReadableRecordSchemaVersions,
  journalRefusal,
} from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/record-reads"

const kind = "fleet.computer.places.gpus"
const version = 1
const gpuPlaces = Schema.Struct({
  computer: ComputerIdentityRefSchema,
  places: Schema.Array(
    Schema.Struct({ placeId: PlaceIdSchema, gpus: PlaceGpusSchema }),
  ).check(
    Schema.makeFilter((entries) =>
      entries.every(
        (entry, index) =>
          index === 0 || entries[index - 1]!.placeId < entry.placeId,
      )
        ? undefined
        : "List each Place once in order.",
    ),
  ),
})
const subjectOf = (computer: string) => "computer-place-gpus:" + computer

export const computerJobGpusKind = defineJournalKind({
  kind,
  version,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "The owner can choose a GPU for independent jobs on another computer.",
  continuity: {
    reader: "person-computers",
    why: "The owner's computers can show the last offered GPUs when a worker is asleep.",
  },
  schema: gpuPlaces,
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
            "A computer states only its own GPU inventory.",
          ),
        ),
  summary: ({ value }) =>
    String(value.places.length) + " Places offer GPUs for independent jobs.",
  fold: () => Effect.void,
  resetFold: () => Effect.void,
  admitted: ({ value, database }) =>
    announceAnotherComputersPlacesChanged({
      computerId: value.computer.computerId,
      database,
    }),
})

function inventories(
  database: SqliteGatewayDatabaseService,
  person: FleetOwnerRef,
) {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database,
      scope: fleetOwnerFactScope(person),
      groups: ["configuration"],
      recordSchemaVersions: journalReadableRecordSchemaVersions(kind, version),
    })
    const decoded = yield* Effect.forEach(
      entries.filter((entry) => entry.kind === kind),
      (entry) =>
        Schema.decodeUnknownEffect(gpuPlaces)(entry.value).pipe(
          Effect.map((value) => ({
            entryId: entry.entryId,
            authoredAt: entry.authoredAt,
            value,
          })),
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "A computer's GPU inventory is invalid.",
              cause,
            ),
          ),
        ),
    )
    return latestByComputer(decoded)
  })
}

export function recordedJobGpus(
  database: SqliteGatewayDatabaseService,
  person: FleetOwnerRef | null,
) {
  return Effect.gen(function* () {
    const offered = new Map<string, typeof PlaceGpusSchema.Type>()
    if (person === null) return offered
    for (const [computerId, entry] of yield* inventories(database, person)) {
      for (const place of entry.value.places)
        offered.set(placeKey(place.placeId, computerId), place.gpus)
    }
    return offered
  })
}

export function publishJobGpus(input: {
  database: SqliteGatewayDatabaseService
  person: ContextIdentityOwnerPrincipalRef
  computerId: string
  places: (typeof gpuPlaces.Type)["places"]
}) {
  return Effect.gen(function* () {
    const { database, person, computerId, places } = input
    const prior = (yield* inventories(database, person)).get(computerId)
    if (canonicalJson(prior?.value.places ?? []) === canonicalJson(places))
      return
    const value = yield* computerJobGpusKind.encode({
      computer: { computerId },
      places,
    })
    const idempotencyKey = yield* journalDigest("computer-places.gpus", {
      computerId,
      after: prior?.entryId ?? null,
      places,
    })
    yield* (yield* Journal).commit({
      owner: person,
      kind,
      subject: subjectOf(computerId),
      idempotencyKey,
      input: value,
      author: { kind: "runtime", personId: person.contextIdentityId },
      decide: Effect.succeed([
        {
          kind: computerJobGpusKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
