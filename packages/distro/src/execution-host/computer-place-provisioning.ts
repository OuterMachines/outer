import { COMPUTER_PLACES_PROVISIONING_SUBJECT_PREFIX } from "@outer/gate/contracts/runtime-rpc"
import {
  type ComputerPlaceStatus,
  ComputerPlaceStatusSchema,
} from "@outer/gate/contracts/computer-setup"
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
  FleetEd25519Verifier,
  fleetOwnerFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { placeFieldsOlderComputersWrite } from "#outer/execution-host/computer-places"
import type { PlaceProvisioning } from "@outer/gate/contracts/space-messages"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Option, Schema, Struct, type Types } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { latestByComputer } from "#outer/execution-host/latest-by-computer"
import { announceAnotherComputersPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import {
  journalDigest,
  journalReadableRecordSchemaVersions,
  journalRefusal,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/record-reads"
import { namingComputer } from "#outer/computers/computer-wording"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const COMPUTER_PLACES_PROVISIONING = "fleet.computer.places.provisioning"
const COMPUTER_PLACES_PROVISIONING_VERSION = 1
const KEPT_ON_ITS_COMPUTER = ["standing"] as const
const DOWNLOAD_STEPS = 10
const UNSIZED_DOWNLOAD_STEP_BYTES = 100_000_000

const ComputerPlacesProvisioningSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
  provisionable: Schema.Array(
    Schema.Struct({
      ...Struct.omit(PlaceDeclarationSchema.fields, KEPT_ON_ITS_COMPUTER),
      confinement: ExecutionConfinementClassSchema,
      ...placeFieldsOlderComputersWrite,
    }),
  ),
  places: Schema.Array(ComputerPlaceStatusSchema),
})

export type ComputerPlaceProvisioningEntry = ComputerPlaceStatus

export type ProvisionablePlace = PlaceDeclaration & {
  readonly confinement: ExecutionConfinementClass
}

export type ComputerPlaceProvisioning = {
  readonly computerId: string
  readonly provisionable: ReadonlyArray<ProvisionablePlace>
  readonly places: ReadonlyArray<ComputerPlaceProvisioningEntry>
}

const subjectOf = (computerId: string) =>
  `${COMPUTER_PLACES_PROVISIONING_SUBJECT_PREFIX}${computerId}`

export const computerPlacesProvisioningKind = defineJournalKind({
  kind: COMPUTER_PLACES_PROVISIONING,
  version: COMPUTER_PLACES_PROVISIONING_VERSION,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "A Space's place settings on each of the person's computers show which places another of their computers can set up and whether each is set up yet, and the launch walk on each of them passes over a place that is not, even while that computer is offline. How far a setup has got, its stage, download, message and administrator step, is asked from that computer while it can be reached and is not written here; entries older builds wrote may still carry them, and nothing reads them. It never holds a password or other secret.",
  continuity: {
    reader: "person-computers",
    why: "The person's other computers list the places this computer can set up, so a Space can attach one while this computer is asleep, and pass over one that is not set up yet when they place a Task.",
  },
  schema: ComputerPlacesProvisioningSchema,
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
            "A computer states only how its own places are being set up, on its person's own stream.",
          ),
        ),
  summary: ({ value }) => {
    const unsettled = value.places.filter((place) => place.state !== "ready")
    return unsettled.length === 0
      ? "This computer is setting up no place."
      : `This computer is setting up ${unsettled.map((place) => `${place.placeId} (${place.state})`).join(", ")}.`
  },
  fold: () => Effect.void,
  resetFold: () => Effect.void,
  admitted: ({ value, database }) =>
    announceAnotherComputersPlacesChanged({
      computerId: value.computer.computerId,
      database,
    }),
})

export function placeProvisioningView(
  entry: ComputerPlaceProvisioningEntry,
  viewer: {
    readonly computerName: string
    readonly viewerOwnsComputer: boolean
    readonly elsewhere: boolean
  },
): PlaceProvisioning {
  const view: Types.Mutable<PlaceProvisioning> = {
    state: entry.state,
  }
  if (entry.stage !== undefined) view.stage = entry.stage
  if (entry.download !== undefined) view.download = entry.download
  if (entry.message !== undefined)
    view.message = viewer.elsewhere
      ? namingComputer(entry.message, viewer.computerName)
      : entry.message
  if (entry.administrator !== undefined)
    view.administrator = {
      computerName: viewer.computerName,
      canEnterPassword:
        viewer.viewerOwnsComputer && entry.administrator.canSudo,
      passwordRefused: entry.administrator.refused,
      command: entry.administrator.command,
    }
  return view
}

export function readComputerPlaceProvisioning(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: FleetOwnerRef
}) {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database: input.database,
      scope: fleetOwnerFactScope(input.person),
      groups: ["configuration"],
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        COMPUTER_PLACES_PROVISIONING,
        COMPUTER_PLACES_PROVISIONING_VERSION,
      ),
    })
    const decoded = yield* Effect.forEach(
      entries.filter((entry) => entry.kind === COMPUTER_PLACES_PROVISIONING),
      (entry) =>
        Schema.decodeUnknownEffect(ComputerPlacesProvisioningSchema)(
          entry.value,
        ).pipe(
          Effect.map((value) => ({
            entryId: entry.entryId,
            authoredAt: entry.authoredAt,
            value,
          })),
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "A computer's stored place setup is invalid.",
              cause,
            ),
          ),
        ),
    )
    return [...latestByComputer(decoded).values()].map(
      (entry): ComputerPlaceProvisioning & { readonly entryId: string } => ({
        entryId: entry.entryId,
        computerId: entry.value.computer.computerId,
        provisionable: entry.value.provisionable,
        places: entry.value.places,
      }),
    )
  })
}

const downloadStep = (
  download: NonNullable<ComputerPlaceProvisioningEntry["download"]>,
) =>
  download.expectedBytes === null || download.expectedBytes === 0
    ? Math.floor(download.receivedBytes / UNSIZED_DOWNLOAD_STEP_BYTES)
    : Math.floor(
        (download.receivedBytes * DOWNLOAD_STEPS) / download.expectedBytes,
      )

export const shownProvisioningMeaning = (
  places: ReadonlyArray<ComputerPlaceProvisioningEntry>,
) =>
  canonicalJson(
    places.map(({ download, ...entry }) =>
      download === undefined
        ? entry
        : { ...entry, downloadStep: downloadStep(download) },
    ),
  )

const recordedEntry = (
  entry: ComputerPlaceProvisioningEntry,
): ComputerPlaceProvisioningEntry => ({
  placeId: entry.placeId,
  state: entry.state,
})

const meaningOf = (input: {
  readonly provisionable: ReadonlyArray<ProvisionablePlace>
  readonly places: ReadonlyArray<ComputerPlaceProvisioningEntry>
}) =>
  canonicalJson({
    provisionable: input.provisionable,
    places: input.places.map(recordedEntry),
  })

export function publishComputerPlaceProvisioning(input: {
  readonly provisionable: ReadonlyArray<ProvisionablePlace>
  readonly places: ReadonlyArray<ComputerPlaceProvisioningEntry>
}) {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const journal = yield* Effect.serviceOption(Journal)
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
    if (
      Option.isNone(database) ||
      Option.isNone(journal) ||
      Option.isNone(localComputer) ||
      Option.isNone(verifier)
    )
      return false
    return yield* recordProvisioning({
      ...input,
      database: database.value,
      journal: journal.value,
      localComputer: localComputer.value,
    }).pipe(Effect.provideService(FleetEd25519Verifier, verifier.value))
  })
}

function recordProvisioning(input: {
  readonly provisionable: ReadonlyArray<ProvisionablePlace>
  readonly places: ReadonlyArray<ComputerPlaceProvisioningEntry>
  readonly database: SqliteGatewayDatabaseService
  readonly journal: Journal["Service"]
  readonly localComputer: LocalComputerIdentity["Service"]
}) {
  return Effect.gen(function* () {
    const host = yield* input.database.db
      .select({ personId: outerServerSettings.hostOwnerPersonId })
      .from(outerServerSettings)
      .get()
    const personId = host?.personId ?? null
    if (personId === null) return false
    const person = personRef(personId)
    const computer = yield* input.localComputer.current()
    const provisionable = input.provisionable
      .map((place) => Struct.omit(place, KEPT_ON_ITS_COMPUTER))
      .toSorted((left, right) =>
        compareCanonicalText(left.placeId, right.placeId),
      )
    const places = input.places
      .map(recordedEntry)
      .toSorted((left, right) =>
        compareCanonicalText(left.placeId, right.placeId),
      )
    const recorded = (yield* readComputerPlaceProvisioning({
      database: input.database,
      person,
    })).find((listed) => listed.computerId === computer.computerId)
    if (
      recorded !== undefined &&
      meaningOf(recorded) === meaningOf({ provisionable, places })
    )
      return false
    const value = yield* computerPlacesProvisioningKind.encode({
      computer: { computerId: computer.computerId },
      provisionable,
      places,
    })
    const idempotencyKey = yield* journalDigest(
      "computer-places.provisioning",
      {
        computerId: computer.computerId,
        previous: recorded?.entryId ?? null,
        provisionable,
        places,
      },
    )
    yield* input.journal.commit({
      owner: person,
      kind: computerPlacesProvisioningKind.kind,
      subject: subjectOf(computer.computerId),
      idempotencyKey,
      input: value,
      author: { kind: "runtime", personId },
      decide: Effect.succeed([
        {
          kind: computerPlacesProvisioningKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
    return true
  })
}
