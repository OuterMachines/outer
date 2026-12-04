import {
  type AuthoringAddress,
  AuthoringAddressSchema,
} from "@outer/gate/contracts/space-thread"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerAuthoringAddressEvidenceRefs,
  outerAuthoringAddresses,
} from "#outer/database/authoring-admission-schema"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { wantRecordsNow } from "#outer/fleet/fleet-changes"
import {
  JournalRefusal,
  journalPersistence,
  journalRefusal,
} from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

export const AUTHORING_ADDRESS_RECORDED = "authoring.address-recorded"

export function ownerColumns(
  owner:
    | { readonly kind: "context_identity"; readonly contextIdentityId: string }
    | { readonly kind: "collective"; readonly collectiveContextId: string },
) {
  return owner.kind === "context_identity"
    ? { kind: owner.kind, id: owner.contextIdentityId }
    : { kind: owner.kind, id: owner.collectiveContextId }
}

export function authoringAddressRows(address: AuthoringAddress) {
  const viewer = ownerColumns(address.viewer)
  return {
    address: {
      authoringAddressId: address.addressRef.authoringAddressId,
      schemaVersion: address.schemaVersion,
      viewerKind: viewer.kind,
      viewerId: viewer.id,
      sourceKind: address.sourceScope.kind,
      sourceRootId: address.sourceScope.rootRef.taskId,
      rootId: address.rootRef.taskId,
      taskId: address.taskRef.taskId,
      turnId: address.turnId,
      returnPolicy: address.returnPolicy,
      createdAt: address.createdAt,
    },
    evidence: address.commissionEvidenceRefs.map((evidence, ordinal) => ({
      authoringAddressId: address.addressRef.authoringAddressId,
      ordinal,
      evidenceKind: evidence.kind,
      taskId: evidence.taskId,
      evidenceId: evidence.evidenceId,
      contentAddress:
        "contentAddress" in evidence ? (evidence.contentAddress ?? null) : null,
    })),
  }
}

const tasksAskedFor = new WeakMap<object, Set<string>>()

function askForTask(
  database: SqliteGatewayDatabaseService,
  spaceId: string | null,
  rows: ReturnType<typeof authoringAddressRows>,
) {
  const asked = tasksAskedFor.get(database.db) ?? new Set<string>()
  tasksAskedFor.set(database.db, asked)
  if (spaceId === null || asked.has(rows.address.authoringAddressId))
    return Effect.void
  asked.add(rows.address.authoringAddressId)
  return afterSqliteTransactionCommit(
    wantRecordsNow(database, spaceId, [
      ...new Set([rows.address.taskId, rows.address.rootId]),
    ]),
    database,
    `authoring-address-task-wanted:${rows.address.authoringAddressId}`,
  )
}

function keepAuthoringAddress(
  database: SqliteGatewayDatabaseService,
  address: AuthoringAddress,
  spaceId: string | null,
) {
  const rows = authoringAddressRows(address)
  return Effect.gen(function* () {
    const kept = yield* database.db
      .select({ id: outerAuthoringAddresses.authoringAddressId })
      .from(outerAuthoringAddresses)
      .where(
        eq(
          outerAuthoringAddresses.authoringAddressId,
          rows.address.authoringAddressId,
        ),
      )
      .get()
    if (kept === undefined) {
      const task = yield* database.db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          and(
            eq(taskRows.taskId, rows.address.taskId),
            eq(taskRows.rootId, rows.address.rootId),
          ),
        )
        .get()
      if (task === undefined) {
        yield* askForTask(database, spaceId, rows)
        yield* Effect.fail(
          journalRefusal(
            "awaits_record",
            `The authoring address of turn ${address.turnId} waits for its Task ${rows.address.taskId} to arrive on this computer.`,
          ),
        )
      }
    }
    yield* database.db
      .insert(outerAuthoringAddresses)
      .values(rows.address)
      .onConflictDoNothing()
    yield* database.db
      .insert(outerAuthoringAddressEvidenceRefs)
      .values(rows.evidence)
      .onConflictDoNothing()
  }).pipe(
    Effect.catchIf(
      (cause) => !(cause instanceof JournalRefusal),
      (cause) =>
        Effect.fail(
          journalPersistence("An authoring address could not be kept.")(cause),
        ),
    ),
  )
}

export const authoringAddressRecordedKind = defineJournalKind({
  kind: AUTHORING_ADDRESS_RECORDED,
  version: 1,
  group: "authoring",
  scope: "space",
  disclosure: "private",
  consumer:
    "The Space conversation's turn on whichever of the person's computers runs it: the authoring address its admission recorded lets that turn make, steer and settle the Tasks it commissions there, also while the computer that admitted it is away.",
  continuity: {
    reader: "space-computers",
    why: "Whichever computer holding the Space runs the Space conversation's turn makes, steers and settles the Tasks it commissions with this address while the computer that admitted the turn is away.",
  },
  schema: AuthoringAddressSchema,
  subject: (value) => Effect.succeed(value.addressRef.authoringAddressId),
  validate: ({ entry, value }) =>
    entry.scope.kind === "space" &&
    entry.subject === value.addressRef.authoringAddressId &&
    entry.content.length === 0 &&
    entry.changes.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "An authoring address is recorded under its own id in the Space its admission placed it in, and carries nothing else.",
          ),
        ),
  summary: ({ value }) =>
    `Recorded the authoring address of turn ${value.turnId}.`,
  fold: ({ entry, value, database }) =>
    keepAuthoringAddress(
      database,
      value,
      entry.scope.kind === "space" ? entry.scope.space.spaceId : null,
    ),
  resetFold: () => Effect.void,
})
