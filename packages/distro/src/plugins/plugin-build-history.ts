import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import type { ProductPluginUpdateHistory } from "@outer/gate/contracts/product-plugin-lifecycle"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Clock, Effect, Option, Schema } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import {
  journalDigest,
  journalReadableRecordSchemaVersions,
  journalRefusal,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { readJournalEntries } from "#outer/journal/seated-stream"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const PLUGIN_BUILDS_MOVED = "fleet.computer.plugin-builds.moved"
const PLUGIN_BUILDS_MOVED_VERSION = 1
const UPDATE_HISTORY_LIMIT = 50

const PluginBuildsMovedSchema = Schema.Struct({
  computer: ComputerIdentityRefSchema,
  moves: Schema.Array(
    Schema.Struct({
      pluginId: Schema.NonEmptyString,
      from: GatewayContentAddressSchema,
      to: GatewayContentAddressSchema,
    }),
  ),
})

const subjectOf = (computerId: string) => `computer-plugin-builds:${computerId}`

export const pluginBuildsMovedKind = defineJournalKind({
  kind: PLUGIN_BUILDS_MOVED,
  version: PLUGIN_BUILDS_MOVED_VERSION,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "A person asks what an update pass changed on each of their computers, and which builds it moved from what to what.",
  continuity: {
    reader: "person-computers",
    why: "The person's other computers show what an update pass changed on this computer, which never goes stale, while this computer is asleep; it is written only when a pass moves a build.",
  },
  schema: PluginBuildsMovedSchema,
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
            "A computer states only the plugin builds it moved itself, on its person's own stream.",
          ),
        ),
  summary: ({ value }) =>
    `This computer moved ${value.moves.map((move) => move.pluginId).join(", ")} to another build.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

const hostOwner = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const host = yield* database.db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
  return host?.personId ?? null
})

export function recordPluginBuildsMoved(input: {
  readonly before: ReadonlyMap<string, { readonly checksum: string }>
  readonly after: ReadonlyMap<string, { readonly checksum: string }>
}) {
  return Effect.gen(function* () {
    const moves = [...input.after]
      .flatMap(([pluginId, row]) => {
        const from = input.before.get(pluginId)?.checksum
        return from === undefined || from === row.checksum
          ? []
          : [{ pluginId, from, to: row.checksum }]
      })
      .toSorted((left, right) =>
        compareCanonicalText(left.pluginId, right.pluginId),
      )
    if (moves.length === 0) return
    const journal = yield* Effect.serviceOption(Journal)
    const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
    const personId = yield* hostOwner
    if (Option.isNone(journal) || Option.isNone(verifier) || personId === null)
      return
    const computer = yield* (yield* LocalComputerIdentity).current()
    const value = yield* pluginBuildsMovedKind.encode({
      computer: { computerId: computer.computerId },
      moves,
    })
    const idempotencyKey = yield* journalDigest("plugin-builds.moved", {
      computerId: computer.computerId,
      at: yield* Clock.currentTimeMillis,
      moves,
    }).pipe(Effect.provideService(FleetEd25519Verifier, verifier.value))
    yield* journal.value
      .commit({
        owner: personRef(personId),
        kind: pluginBuildsMovedKind.kind,
        subject: subjectOf(computer.computerId),
        idempotencyKey,
        input: value,
        author: { kind: "runtime", personId },
        decide: Effect.succeed([
          {
            kind: pluginBuildsMovedKind,
            value,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
      .pipe(Effect.provideService(FleetEd25519Verifier, verifier.value))
  })
}

export const readPluginUpdateHistory = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const personId = yield* hostOwner
  const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
  if (personId === null || Option.isNone(verifier))
    return { updates: [] } satisfies ProductPluginUpdateHistory
  const entries = yield* readJournalEntries({
    database,
    scope: fleetOwnerFactScope(personRef(personId)),
    groups: ["configuration"],
    recordSchemaVersions: journalReadableRecordSchemaVersions(
      PLUGIN_BUILDS_MOVED,
      PLUGIN_BUILDS_MOVED_VERSION,
    ),
  }).pipe(Effect.provideService(FleetEd25519Verifier, verifier.value))
  const updates = yield* Effect.forEach(
    entries
      .filter((entry) => entry.kind === PLUGIN_BUILDS_MOVED)
      .toSorted((left, right) =>
        compareCanonicalText(right.authoredAt, left.authoredAt),
      )
      .slice(0, UPDATE_HISTORY_LIMIT),
    (entry) =>
      Schema.decodeUnknownEffect(PluginBuildsMovedSchema)(entry.value).pipe(
        Effect.map((value) => ({
          at: entry.authoredAt,
          computerId: value.computer.computerId,
          moves: value.moves,
        })),
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A computer's stored plugin update is invalid.",
            cause,
          ),
        ),
      ),
  )
  return { updates } satisfies ProductPluginUpdateHistory
})
