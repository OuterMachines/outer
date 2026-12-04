import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  ComputerPeerSchema,
  PairedComputerApprovalSchema,
  type ComputerPeer,
} from "@outer/gate/contracts/computer-pairing"
import { ComputerIdentitySchema } from "@outer/gate/contracts/computer-identity"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { and, eq } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { outerPairedComputers } from "#outer/database/identity-auth-schema"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { announceFleetChange } from "#outer/fleet/fleet-changes"
import {
  announceFoldedComputerChanges,
  type FoldedComputerChange,
} from "#outer/computers/computer-arrivals"
import { resolveJournalEntry } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import { decodeStoredEnvelope } from "#outer/journal/stored-envelope"

export const COMPUTERS_SUBJECT = "computers"

export const ComputerAddedSchema = Schema.Struct({
  pairId: Schema.String,
  computer: ComputerPeerSchema,
  approver: ComputerPeerSchema,
  approval: PairedComputerApprovalSchema,
  replaces: Schema.NullOr(Schema.String),
})

export const ComputerRemovedReasonSchema = Schema.Literals([
  "removed",
  "replaced",
  "removed_by_computer",
])
export type ComputerRemovedReason = Schema.Schema.Type<
  typeof ComputerRemovedReasonSchema
>

export const ComputerRemovedSchema = Schema.Struct({
  pairId: Schema.String,
  computer: ComputerIdentitySchema,
  keyId: Schema.String,
  reason: ComputerRemovedReasonSchema,
})

const COMPUTERS_GROUP = "configuration"
const ADDED_KIND = "fleet.computer.added"
const REMOVED_KIND = "fleet.computer.removed"
const COMPUTER_KIND_VERSION = 1

const decodeAdded = Schema.decodeUnknownEffect(ComputerAddedSchema)
const decodeRemoved = Schema.decodeUnknownEffect(ComputerRemovedSchema)

const computerKey = (computerId: string, keyId: string) =>
  canonicalJson([computerId, keyId])

export const fleetPairId = (input: {
  readonly personId: string
  readonly self: { readonly computerId: string; readonly keyId: string }
  readonly peer: ComputerPeer
}) =>
  webCryptoFleetEd25519Verifier
    .sha256(
      new TextEncoder().encode(
        canonicalJson({
          schemaVersion: "outer.computer-fleet-pair.v1",
          owner: input.personId,
          computers: [
            computerKey(input.self.computerId, input.self.keyId),
            computerKey(
              input.peer.identity.computerId,
              input.peer.computerKey.keyId,
            ),
          ].toSorted(compareCanonicalText),
        }),
      ),
    )
    .pipe(Effect.map((digest) => `computer-pair:fleet:${digest.slice(7)}`))

const computerHistory = (
  database: SqliteGatewayDatabaseService,
  personId: string,
) =>
  Effect.gen(function* () {
    const rows = yield* database.db
      .select({ envelopeJson: outerFleetFacts.envelopeJson })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, "context"),
          eq(outerFleetFacts.scopeIdentityId, personId),
          eq(outerFleetFacts.recordFamily, COMPUTERS_GROUP),
          eq(outerFleetFacts.recordRef, COMPUTERS_SUBJECT),
        ),
      )
    const entries: Array<JournalEntry> = []
    for (const row of rows) {
      const read = yield* decodeStoredEnvelope(row.envelopeJson).pipe(
        Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
        Effect.option,
      )
      if (Option.isSome(read)) entries.push(read.value)
    }
    return entries.toSorted((left, right) =>
      left.authoredAt === right.authoredAt
        ? compareCanonicalText(left.entryId, right.entryId)
        : compareCanonicalText(left.authoredAt, right.authoredAt),
    )
  })

type FoldedComputers = {
  readonly members: ReadonlyMap<string, ComputerPeer>
  readonly addedAt: ReadonlyMap<string, string>
  readonly removed: ReadonlyMap<string, string>
  readonly removedComputers: ReadonlyMap<string, string>
}

const foldComputers = (history: ReadonlyArray<JournalEntry>) =>
  Effect.gen(function* () {
    const members = new Map<string, ComputerPeer>()
    const addedAt = new Map<string, string>()
    const removed = new Map<string, string>()
    const removedComputers = new Map<string, string>()
    for (const item of history) {
      if (item.kind === ADDED_KIND && item.version === COMPUTER_KIND_VERSION) {
        const decoded = yield* decodeAdded(item.value).pipe(Effect.option)
        if (Option.isNone(decoded)) continue
        const added = decoded.value
        const approver = computerKey(
          added.approver.identity.computerId,
          added.approver.computerKey.keyId,
        )
        if (!removed.has(approver)) {
          members.set(approver, added.approver)
          if (!addedAt.has(approver)) addedAt.set(approver, item.authoredAt)
        }
        const computer = computerKey(
          added.computer.identity.computerId,
          added.computer.computerKey.keyId,
        )
        removed.delete(computer)
        members.set(computer, added.computer)
        addedAt.set(computer, item.authoredAt)
      }
      if (
        item.kind === REMOVED_KIND &&
        item.version === COMPUTER_KIND_VERSION
      ) {
        const decoded = yield* decodeRemoved(item.value).pipe(Effect.option)
        if (Option.isNone(decoded)) continue
        const gone = decoded.value
        const key = computerKey(gone.computer.computerId, gone.keyId)
        members.delete(key)
        removed.set(key, item.authoredAt)
        removedComputers.set(key, gone.computer.computerId)
      }
    }
    return {
      members,
      addedAt,
      removed,
      removedComputers,
    } satisfies FoldedComputers
  })

const selfRemovedIn = (computers: FoldedComputers, self: string) =>
  ![...computers.members.values()].some(
    (peer) => peer.identity.computerId === self,
  ) &&
  [...computers.removed.keys()].some(
    (key) => computers.removedComputers.get(key) === self,
  )

const removedHereByStore = new WeakMap<object, Map<string, boolean>>()

const removedHereKept = (database: SqliteGatewayDatabaseService) => {
  const kept = removedHereByStore.get(database.db)
  if (kept !== undefined) return kept
  const made = new Map<string, boolean>()
  removedHereByStore.set(database.db, made)
  return made
}

export const computerRemovedHere = (
  database: SqliteGatewayDatabaseService,
  input: { readonly personId: string; readonly self: string },
) =>
  Effect.gen(function* () {
    const key = computerKey(input.self, input.personId)
    const kept = removedHereKept(database).get(key)
    if (kept !== undefined) return kept
    const removed = selfRemovedIn(
      yield* foldComputers(yield* computerHistory(database, input.personId)),
      input.self,
    )
    removedHereKept(database).set(key, removed)
    return removed
  })

export const computerRemovedFromPerson = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly personId: string
    readonly self: string
    readonly computerId: string
    readonly keyId: string
  },
) =>
  Effect.gen(function* () {
    const computers = yield* foldComputers(
      yield* computerHistory(database, input.personId),
    )
    const key = computerKey(input.computerId, input.keyId)
    return (
      !selfRemovedIn(computers, input.self) &&
      computers.removed.has(key) &&
      !computers.members.has(key)
    )
  })

export const computerFirstAddedAt = (
  database: SqliteGatewayDatabaseService,
  computerId: string,
) =>
  Effect.gen(function* () {
    const persons = yield* database.db
      .selectDistinct({ personId: outerPairedComputers.personId })
      .from(outerPairedComputers)
      .where(eq(outerPairedComputers.peerComputerId, computerId))
    let first: string | undefined
    for (const { personId } of persons)
      for (const item of yield* computerHistory(database, personId)) {
        if (item.kind !== ADDED_KIND || item.version !== COMPUTER_KIND_VERSION)
          continue
        const added = yield* decodeAdded(item.value).pipe(Effect.option)
        if (
          Option.isSome(added) &&
          (added.value.computer.identity.computerId === computerId ||
            added.value.approver.identity.computerId === computerId) &&
          (first === undefined || item.authoredAt < first)
        )
          first = item.authoredAt
      }
    return first
  })

const decodeStoredComputer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ComputerIdentitySchema),
)

const storedDisplayName = (peerComputerJson: string) =>
  decodeStoredComputer(peerComputerJson).pipe(
    Effect.map((computer) => computer.displayName),
    Effect.orElseSucceed(() => ""),
  )

const settleAddressBook = (
  entry: JournalEntry,
  database: SqliteGatewayDatabaseService,
  self: string | null,
) =>
  self === null || entry.scope.kind !== "context"
    ? Effect.void
    : settlePersonAddressBook(
        database,
        entry.scope.context.contextIdentityId,
        self,
      )

export const settlePersonAddressBook = (
  database: SqliteGatewayDatabaseService,
  personId: string,
  self: string,
) =>
  Effect.gen(function* () {
    const computers = yield* foldComputers(
      yield* computerHistory(database, personId),
    )
    const { members, addedAt, removed } = computers
    const selfMembers = [...members].filter(
      ([, peer]) => peer.identity.computerId === self,
    )
    const selfNewest = selfMembers
      .map(([key, peer]) => ({
        addedAt: addedAt.get(key) ?? "",
        keyId: peer.computerKey.keyId,
      }))
      .toSorted((left, right) =>
        compareCanonicalText(left.addedAt, right.addedAt),
      )
      .at(-1)
    const selfAddedAt = selfNewest?.addedAt ?? ""
    const selfRemoved = selfRemovedIn(computers, self)
    yield* afterSqliteTransactionCommit(
      Effect.sync(() => {
        removedHereKept(database).delete(computerKey(self, personId))
      }),
      database,
      `computer-removed-here:${personId}`,
    )
    const rows = yield* database.db
      .select()
      .from(outerPairedComputers)
      .where(eq(outerPairedComputers.personId, personId))
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    let changed = false
    const told: Array<FoldedComputerChange> = []
    for (const row of rows) {
      const removedAt = removed.get(
        computerKey(row.peerComputerId, row.peerKeyId),
      )
      if (
        row.status !== "active" ||
        removedAt === undefined ||
        (row.approval !== "fleet" && row.createdAt > removedAt)
      )
        continue
      yield* database.db
        .update(outerPairedComputers)
        .set({ status: "revoked", updatedAt: at, revokedAt: removedAt })
        .where(eq(outerPairedComputers.pairId, row.pairId))
      changed = true
      told.push({
        type: "fleet.computer_removed",
        personId,
        pairId: row.pairId,
        computerId: row.peerComputerId,
        displayName: yield* storedDisplayName(row.peerComputerJson),
      })
    }
    if (!selfRemoved && selfNewest !== undefined)
      for (const [key, peer] of members) {
        if (peer.identity.computerId === self) continue
        const pairId = yield* fleetPairId({
          personId,
          self: { computerId: self, keyId: selfNewest.keyId },
          peer,
        })
        const since = [addedAt.get(key) ?? "", selfAddedAt]
          .toSorted(compareCanonicalText)
          .at(-1)
        const active = rows.find(
          (row) =>
            row.peerComputerId === peer.identity.computerId &&
            row.status === "active",
        )
        if (
          active !== undefined &&
          active.approval === "fleet" &&
          active.peerKeyId === peer.computerKey.keyId &&
          active.pairId !== pairId &&
          !rows.some((row) => row.pairId === pairId)
        ) {
          yield* database.db
            .update(outerPairedComputers)
            .set({ pairId, updatedAt: at })
            .where(eq(outerPairedComputers.pairId, active.pairId))
          changed = true
        }
        if (
          active !== undefined ||
          rows.some(
            (row) =>
              row.peerComputerId === peer.identity.computerId &&
              row.peerKeyId === peer.computerKey.keyId &&
              row.revokedAt !== null &&
              since !== undefined &&
              row.revokedAt >= since,
          )
        )
          continue
        const values = {
          pairId,
          personId,
          peerComputerId: peer.identity.computerId,
          peerComputerJson: JSON.stringify(peer.identity),
          peerKeyId: peer.computerKey.keyId,
          peerPublicKey: peer.computerKey.publicKeyMultibase,
          peerRecipientKey: peer.recipientKey,
          peerGatewayUrl: peer.gatewayUrl,
          peerPointerJson: null,
          machineIdHash: null,
          approval: "fleet",
          status: "active",
          createdAt: at,
          updatedAt: at,
          revokedAt: null,
        }
        yield* database.db
          .insert(outerPairedComputers)
          .values(values)
          .onConflictDoUpdate({
            target: outerPairedComputers.pairId,
            set: values,
          })
          .run()
        changed = true
        if (compareCanonicalText(addedAt.get(key) ?? "", selfAddedAt) > 0)
          told.push({
            type: "fleet.computer_added",
            personId,
            pairId,
            computerId: peer.identity.computerId,
            displayName: peer.identity.displayName,
          })
      }
    if (changed) yield* announceFleetChange(database, "paired")
    yield* announceFoldedComputerChanges(database, told)
  }).pipe(
    Effect.mapError(
      journalPersistence("The person's paired computers could not be folded."),
    ),
  )

const contextOnly = (scope: { readonly kind: string }) =>
  scope.kind === "context"
    ? Effect.void
    : Effect.fail(
        journalRefusal(
          "domain_refused",
          "A computer joins or leaves a person's fleet on that person's own stream.",
        ),
      )

export const computerAddedKind = defineJournalKind({
  kind: ADDED_KIND,
  version: COMPUTER_KIND_VERSION,
  group: COMPUTERS_GROUP,
  scope: "context",
  disclosure: "private",
  consumer:
    "Every device of the person folds the computer and the computer that approved it into its paired computers, so each of the person's computers trusts every other one and holds all of the person's Spaces, and is told that a computer joined, with a way to remove it; a person asks which computers joined, when, how they were approved, and which earlier install of the same machine each one replaced.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's devices trusts the joined computer and holds the person's Spaces with it, from this entry alone, even while the computer that approved it is asleep.",
  },
  schema: ComputerAddedSchema,
  subject: () => Effect.succeed(COMPUTERS_SUBJECT),
  validate: ({ entry }) => contextOnly(entry.scope),
  summary: ({ value }) =>
    value.replaces === null
      ? `Added the computer ${value.computer.identity.displayName}.`
      : `Added the computer ${value.computer.identity.displayName}, replacing its earlier install.`,
  fold: ({ entry, database, localComputerId }) =>
    settleAddressBook(entry, database, localComputerId),
  resetFold: () => Effect.void,
})

export const computerRemovedKind = defineJournalKind({
  kind: REMOVED_KIND,
  version: COMPUTER_KIND_VERSION,
  group: COMPUTERS_GROUP,
  scope: "context",
  disclosure: "private",
  consumer:
    "Every device of the person revokes the computer's pairing, refuses entries it admitted after this entry, and re-seals Space credentials without it; a person asks when and why a computer was removed: by them, by the computer itself, or because the same machine was installed again.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's devices revokes the removed computer and refuses what it admitted afterwards, even while the computer that removed it is asleep.",
  },
  schema: ComputerRemovedSchema,
  subject: () => Effect.succeed(COMPUTERS_SUBJECT),
  validate: ({ entry }) => contextOnly(entry.scope),
  summary: ({ value }) =>
    value.reason === "replaced"
      ? `Removed the computer ${value.computer.displayName} because it was installed again.`
      : value.reason === "removed_by_computer"
        ? `The computer ${value.computer.displayName} left the fleet.`
        : `Removed the computer ${value.computer.displayName}.`,
  fold: ({ entry, database, localComputerId }) =>
    settleAddressBook(entry, database, localComputerId),
  resetFold: () => Effect.void,
})

export const ComputerWebhooksSchema = Schema.Struct({
  computerId: Schema.String,
  enabled: Schema.Boolean,
  revision: Schema.String,
})

export const computerWebhooksKind = defineJournalKind({
  kind: "fleet.computer.webhooks",
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "The person's computers reconcile the approved webhook exposure setting through the owning infrastructure provider and project its observed status into computers.json.",
  continuity: {
    reader: "person-computers",
    why: "Whichever of the person's computers manages its hosted computers applies the approved webhook setting, even while the computer where the person changed it is asleep.",
  },
  schema: ComputerWebhooksSchema,
  subject: () => Effect.succeed(COMPUTERS_SUBJECT),
  validate: ({ entry }) => contextOnly(entry.scope),
  summary: ({ value }) =>
    `${value.enabled ? "Enabled" : "Disabled"} webhook reception on ${value.computerId}.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export const computerKinds = [
  computerAddedKind,
  computerRemovedKind,
  computerWebhooksKind,
] as const
