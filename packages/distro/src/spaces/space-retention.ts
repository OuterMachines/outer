import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq, inArray, or } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerAdmissionReceiptBoundaryRefs,
  outerAdmissionReceipts,
  outerAuthoringAddressEvidenceRefs,
  outerAuthoringAddresses,
} from "#outer/database/authoring-admission-schema"
import {
  outerSpaceMembershipRevisions,
  outerSpaceRegistrationRevisions,
} from "#outer/database/space-schema"

export function listTaskAdmissionRecordsRetainedBeyondErasure(
  rootIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    if (rootIds.length === 0) return []
    const { db } = yield* SqliteGatewayDatabase
    const erasing = new Set(rootIds)
    const retainedBy = (rootId: string | null) =>
      rootId !== null && !erasing.has(rootId)
    return (yield* db
      .select({
        receiptId: outerAdmissionReceipts.receiptId,
        rootId: outerAdmissionReceipts.rootId,
        dedicatedRootId: outerAdmissionReceipts.dedicatedRootId,
        sourceRootId: outerAdmissionReceipts.sourceRootId,
      })
      .from(outerAdmissionReceipts)
      .where(
        or(
          inArray(outerAdmissionReceipts.rootId, [...erasing]),
          inArray(outerAdmissionReceipts.dedicatedRootId, [...erasing]),
          inArray(outerAdmissionReceipts.sourceRootId, [...erasing]),
        ),
      )
      .all()).filter(
      (receipt) =>
        retainedBy(receipt.rootId) || retainedBy(receipt.dedicatedRootId),
    )
  })
}

export function eraseTaskAdmissionRecordsForRetention(rootId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const receipts = db
      .select({ id: outerAdmissionReceipts.receiptId })
      .from(outerAdmissionReceipts)
      .where(
        or(
          eq(outerAdmissionReceipts.rootId, rootId),
          eq(outerAdmissionReceipts.dedicatedRootId, rootId),
          eq(outerAdmissionReceipts.sourceRootId, rootId),
        ),
      )
    yield* db
      .delete(outerAdmissionReceiptBoundaryRefs)
      .where(inArray(outerAdmissionReceiptBoundaryRefs.receiptId, receipts))
      .run()
    yield* db
      .delete(outerAdmissionReceipts)
      .where(inArray(outerAdmissionReceipts.receiptId, receipts))
      .run()
    const addresses = db
      .select({ id: outerAuthoringAddresses.authoringAddressId })
      .from(outerAuthoringAddresses)
      .where(eq(outerAuthoringAddresses.rootId, rootId))
    yield* db
      .delete(outerAuthoringAddressEvidenceRefs)
      .where(
        inArray(
          outerAuthoringAddressEvidenceRefs.authoringAddressId,
          addresses,
        ),
      )
      .run()
    yield* db
      .delete(outerAuthoringAddresses)
      .where(eq(outerAuthoringAddresses.rootId, rootId))
      .run()
  })
}

export function eraseSpaceHistoryForRetention(spaceId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .delete(outerSpaceRegistrationRevisions)
      .where(
        or(
          eq(outerSpaceRegistrationRevisions.destinationSpaceId, spaceId),
          eq(outerSpaceRegistrationRevisions.custodySpaceId, spaceId),
        ),
      )
      .run()
    yield* db
      .delete(outerSpaceMembershipRevisions)
      .where(eq(outerSpaceMembershipRevisions.spaceId, spaceId))
      .run()
  })
}
