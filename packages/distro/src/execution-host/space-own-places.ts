import { PlaceIdSchema } from "@outer/gate/contracts/place"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  type ComputerIdentityRef,
  ComputerIdentityRefSchema,
} from "@outer/gate/contracts/computer-identity"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  fleetOwnerFactScope,
  type FleetFactEnvelope,
} from "@outer/gate/contracts/fleet-fact"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Context, Effect, Layer, Option, PubSub, Schema } from "effect"
import { Journal } from "#outer/journal/journal"
import {
  decodeJournalEntryHeader,
  journalDigest,
  journalRefusal,
  parseJournalRecordSchemaVersion,
  type JournalEntry,
} from "#outer/journal/entry"
import { mergeableSettingOutranks } from "#outer/journal/mergeable-setting"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/seated-stream"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { computerPlacesOfferedKind } from "#outer/execution-host/computer-places"
import { computerPlacesProvisioningKind } from "#outer/execution-host/computer-place-provisioning"
import {
  computerAddedKind,
  computerRemovedKind,
} from "#outer/computers/computer-journal"

const SPACE_OWN_PLACE_SET = "space.place.own.set"

export class SpaceOwnPlaceRevisions extends Context.Service<
  SpaceOwnPlaceRevisions,
  {
    readonly of: (spaceId: string) => number
    readonly advance: (spaceId: string) => Effect.Effect<void>
    readonly admitted: (
      facts: ReadonlyArray<FleetFactEnvelope>,
    ) => Effect.Effect<void>
  }
>()("@outer/distro/SpaceOwnPlaceRevisions") {}

export const spaceOwnPlaceRevisionsLayer = Layer.sync(
  SpaceOwnPlaceRevisions,
  () => {
    const revisions = new Map<string, number>()
    let every = 0
    const advance = (spaceId: string) =>
      Effect.sync(() => {
        revisions.set(spaceId, (revisions.get(spaceId) ?? 0) + 1)
      })
    const advanceEvery = Effect.sync(() => {
      every += 1
    })
    return SpaceOwnPlaceRevisions.of({
      of: (spaceId) => every + (revisions.get(spaceId) ?? 0),
      advance,
      admitted: (facts) =>
        plansMovedBy(facts).pipe(
          Effect.flatMap((moved) =>
            moved.every
              ? advanceEvery
              : Effect.forEach(moved.spaces, advance, { discard: true }),
          ),
          Effect.catch(() => advanceEvery),
        ),
    })
  },
)

function plansMovedBy(facts: ReadonlyArray<FleetFactEnvelope>) {
  return Effect.gen(function* () {
    const offers = new Set([
      computerPlacesOfferedKind.kind,
      computerPlacesProvisioningKind.kind,
      computerAddedKind.kind,
      computerRemovedKind.kind,
    ])
    const spaces = new Set<string>()
    for (const fact of facts) {
      const kind = parseJournalRecordSchemaVersion(
        fact.payload.recordSchemaVersion,
      )?.kind
      if (kind !== undefined && offers.has(kind)) return { every: true, spaces }
      if (kind !== SPACE_OWN_PLACE_SET) continue
      const entry = yield* decodeJournalEntryHeader(fact)
      const value = yield* Schema.decodeUnknownEffect(SpaceOwnPlaceSetSchema)(
        entry.value,
      )
      spaces.add(value.spaceId)
    }
    return { every: false, spaces }
  })
}

const SpaceOwnPlaceSetSchema = Schema.Struct({
  spaceId: Schema.String.check(Schema.isMinLength(1)),
  placeId: PlaceIdSchema,
  computer: ComputerIdentityRefSchema,
  ownedBy: ContextIdentityOwnerPrincipalRefSchema,
  attached: Schema.Boolean,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
type SpaceOwnPlaceSet = Schema.Schema.Type<typeof SpaceOwnPlaceSetSchema>

const spaceOwnPlaceSubject = (value: {
  readonly spaceId: string
  readonly placeId: string
  readonly computer: ComputerIdentityRef
}) =>
  `space-own-place:${value.spaceId}:${value.placeId}:${value.computer.computerId}`

const attachedDigest = (attached: boolean) =>
  journalDigest("space-own-place.attached", { attached })

const ownPlaceChangeHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openOwnPlaceChanges(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = ownPlaceChangeHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<string>()
    const raced = ownPlaceChangeHubs.get(database.db)
    if (raced !== undefined) return raced
    ownPlaceChangeHubs.set(database.db, hub)
    return hub
  })
}

const announceOwnPlaceChange = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly spaceId: string
}) =>
  afterSqliteTransactionCommit(
    openOwnPlaceChanges(input.database).pipe(
      Effect.flatMap((hub) => PubSub.publish(hub, input.spaceId)),
      Effect.asVoid,
    ),
    input.database,
    `own-place-changed:${input.entry.entryId}`,
  )

export const spaceOwnPlaceSetKind = defineJournalKind({
  kind: SPACE_OWN_PLACE_SET,
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "The one place check: a person attaching their own place (this computer) to a Space is their standing permission for Tasks there, kept in their own Context and never in the Space's rules file; the person asks when they attached or detached it.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers knows whether the person lets a Space's Tasks use their own place, and shows when they attached or detached it, while the computer they changed it on is asleep.",
  },
  schema: SpaceOwnPlaceSetSchema,
  subject: (value) => Effect.succeed(spaceOwnPlaceSubject(value)),
  validate: ({ entry, value }) =>
    Effect.gen(function* () {
      const change = entry.changes[0]
      const digest = yield* attachedDigest(value.attached).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "The own-place attachment digest is invalid.",
            cause,
          ),
        ),
      )
      if (
        entry.author.kind !== "person" ||
        entry.changes.length !== 1 ||
        change?.ref !== "attached" ||
        change.to !== digest ||
        (change.from === null) !== (value.revision === 1)
      )
        yield* journalRefusal(
          "domain_refused",
          "Only the person whose place it is attaches it to a Space, naming the attachment it replaces.",
        )
    }),
  summary: ({ value }) =>
    value.attached
      ? `Attached their own ${value.placeId} place to the Space.`
      : `Detached their own ${value.placeId} place from the Space.`,
  fold: ({ entry, value, causes, database }) =>
    Effect.gen(function* () {
      yield* announceOwnPlaceChange({
        database,
        entry,
        spaceId: value.spaceId,
      })
      const previousId = entry.changes[0]?.from
      if (previousId === null || previousId === undefined)
        return yield* Effect.void
      const previous = causes.find((cause) => cause.entryId === previousId)
      if (
        previous === undefined ||
        previous.kind !== entry.kind ||
        previous.subject !== entry.subject ||
        canonicalJson(previous.scope) !== canonicalJson(entry.scope)
      )
        return yield* journalRefusal(
          "domain_refused",
          "An own-place attachment cites the attachment it replaces.",
        )
      const decoded = yield* Schema.decodeUnknownEffect(SpaceOwnPlaceSetSchema)(
        previous.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "The replaced own-place attachment is invalid.",
            cause,
          ),
        ),
      )
      if (value.revision !== decoded.revision + 1)
        return yield* journalRefusal(
          "domain_refused",
          "An own-place attachment revision follows the one it replaces.",
        )
      return yield* Effect.void
    }),
  resetFold: () => Effect.void,
})

type KeptAttachment = {
  readonly entry: JournalEntry
  readonly value: SpaceOwnPlaceSet
}

function readPersonOwnPlaces(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly person: Schema.Schema.Type<
    typeof ContextIdentityOwnerPrincipalRefSchema
  >
}) {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database: input.database,
      scope: fleetOwnerFactScope(input.person),
      groups: ["configuration"],
    })
    const kept = new Map<string, KeptAttachment>()
    for (const entry of entries) {
      if (entry.kind !== SPACE_OWN_PLACE_SET) continue
      const value = yield* Schema.decodeUnknownEffect(SpaceOwnPlaceSetSchema)(
        entry.value,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A stored own-place attachment is invalid.",
            cause,
          ),
        ),
      )
      if (value.spaceId !== input.spaceId) continue
      const prior = kept.get(entry.subject)
      if (
        prior === undefined ||
        mergeableSettingOutranks(
          { revision: value.revision, entryId: entry.entryId },
          { revision: prior.value.revision, entryId: prior.entry.entryId },
        )
      )
        kept.set(entry.subject, { entry, value })
    }
    return [...kept.values()]
  })
}

export function readSpaceOwnPlaces(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const people =
      input.owner.kind === "context_identity"
        ? [input.owner]
        : (yield* currentCollectiveMembers(
            input.database,
            input.owner.collectiveContextId,
          ).pipe(
            Effect.mapError((cause) =>
              journalRefusal(
                "invalid_entry",
                "The collective's members could not be read.",
                cause,
              ),
            ),
          )).map((member) => ({
            kind: "context_identity" as const,
            contextIdentityId: member.contextIdentityId,
          }))
    const kept = yield* Effect.forEach(people, (person) =>
      readPersonOwnPlaces({
        database: input.database,
        spaceId: input.spaceId,
        person,
      }),
    )
    return kept.flat()
  })
}

export function setSpaceOwnPlace(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly person: {
    readonly personId: string
    readonly ownedBy: Schema.Schema.Type<
      typeof ContextIdentityOwnerPrincipalRefSchema
    >
  }
  readonly placeId: Schema.Schema.Type<typeof PlaceIdSchema>
  readonly computer: ComputerIdentityRef
  readonly attached: boolean
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const subject = spaceOwnPlaceSubject({
      spaceId: input.spaceId,
      placeId: input.placeId,
      computer: input.computer,
    })
    const current = (yield* readPersonOwnPlaces({
      database: input.database,
      spaceId: input.spaceId,
      person: input.person.ownedBy,
    })).find((candidate) => candidate.entry.subject === subject)
    if (current !== undefined && current.value.attached === input.attached)
      return current.value
    const value = {
      spaceId: input.spaceId,
      placeId: input.placeId,
      computer: input.computer,
      ownedBy: input.person.ownedBy,
      attached: input.attached,
      revision: (current?.value.revision ?? 0) + 1,
    }
    yield* journal.commit({
      owner: input.person.ownedBy,
      subject,
      kind: spaceOwnPlaceSetKind.kind,
      idempotencyKey: `${subject}:${value.revision}`,
      input: value,
      author: { kind: "person", personId: input.person.personId },
      decide: Effect.gen(function* () {
        return [
          {
            kind: spaceOwnPlaceSetKind,
            value: yield* spaceOwnPlaceSetKind.encode(value),
            changes: [
              {
                ref: "attached",
                from: current?.entry.entryId ?? null,
                to: yield* attachedDigest(input.attached),
              },
            ],
            causes:
              current === undefined
                ? []
                : [
                    {
                      factId: current.entry.entryId,
                      payloadDigest: current.entry.entryId,
                    },
                  ],
            content: [],
          },
        ]
      }),
    })
    const revisions = yield* Effect.serviceOption(SpaceOwnPlaceRevisions)
    if (Option.isSome(revisions)) yield* revisions.value.advance(input.spaceId)
    yield* wakeWaitingAttempts(["owner"])
    return value
  })
}
