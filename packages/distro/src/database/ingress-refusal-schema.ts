import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerIngressRefusals = sqliteTable(
  "outer_ingress_refusals",
  {
    refusalId: text("refusal_id").primaryKey(),
    kind: text("kind").notNull(),
    ownerPrincipalRef: text("owner_principal_ref"),
    arrivalId: text("arrival_id"),
    attemptRef: text("attempt_ref"),
    sourceInstanceRef: text("source_instance_ref"),
    payloadDigest: text("payload_digest"),
    contentFingerprint: text("content_fingerprint").notNull(),
    recordedAt: text("recorded_at").notNull(),
    refusalJson: text("refusal_json").notNull(),
  },
  (table) => [
    index("outer_ingress_refusals_arrival_idx").on(
      table.arrivalId,
      table.recordedAt,
    ),
    index("outer_ingress_refusals_attempt_idx").on(
      table.attemptRef,
      table.recordedAt,
    ),
    index("outer_ingress_refusals_owner_idx").on(
      table.ownerPrincipalRef,
      table.recordedAt,
    ),
  ],
)
