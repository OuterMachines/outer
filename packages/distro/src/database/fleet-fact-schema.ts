import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import { sql, type SQLWrapper } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core"

const digestCheck = (column: SQLWrapper) =>
  sql`length(${column}) = 71 AND substr(${column}, 1, 7) = 'sha256:' AND substr(${column}, 8) NOT GLOB '*[^0-9a-f]*'`

export const FACT_ENTRY_KIND_PATH = "$.payload.payload.kind"

export const factEntryValuePath = (path: `$.${string}`) =>
  `$.payload.payload.value.value${path.slice(1)}`

export const factEnvelopeValue = (envelope: SQLWrapper, path: string) =>
  sql`json_extract(${envelope}, ${sql.raw(`'${path}'`)})`

export const CONVERSATION_PROJECTED_VALUES = [
  "$.attemptId",
  "$.toolCallId",
  "$.toolName",
  "$.phase",
  "$.taskId",
] as const

export const CONVERSATION_PROJECTION_INDEX =
  "outer_fleet_facts_conversation_projection_idx"

export const outerFleetFacts = sqliteTable(
  "outer_fleet_facts",
  {
    factId: text("fact_id").primaryKey(),
    payloadDigest: text("payload_digest").notNull(),
    contextIdentityId: text("context_identity_id").notNull(),
    scopeKind: text("scope_kind", {
      enum: ["context", "space", "collective"],
    }).notNull(),
    scopeIdentityId: text("scope_identity_id").notNull(),
    recordFamily: text("record_family").notNull(),
    recordSchemaVersion: text("record_schema_version").notNull(),
    recordRef: text("record_ref").notNull(),
    authorPrincipalId: text("author_principal_id").notNull(),
    authorComputerId: text("author_computer_id").notNull(),
    streamId: text("stream_id").notNull(),
    streamSequence: integer("stream_sequence").notNull(),
    previousFactId: text("previous_fact_id"),
    seatRecoveryGeneration: integer("seat_recovery_generation"),
    seatEpoch: integer("seat_epoch"),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    entitlementId: text("entitlement_id").notNull(),
    entitlementRevision: integer("entitlement_revision").notNull(),
    entitlementDigest: text("entitlement_digest").notNull(),
    entitlementFrontierDigest: text("entitlement_frontier_digest").notNull(),
    revocationFrontierDigest: text("revocation_frontier_digest").notNull(),
    retentionClass: text("retention_class").notNull(),
    retentionPolicyId: text("retention_policy_id").notNull(),
    retentionRevision: integer("retention_revision").notNull(),
    retentionPolicyDigest: text("retention_policy_digest").notNull(),
    requiredDurableCopies: integer("required_durable_copies").notNull(),
    envelopeJson: text("envelope_json").notNull(),
    commandId: text("command_id"),
    rootId: text("root_id"),
    valueRef: text("value_ref"),
    admittedAt: text("admitted_at").notNull(),
  },
  (table) => [
    uniqueIndex("outer_fleet_facts_author_stream_sequence_uidx").on(
      table.contextIdentityId,
      table.authorPrincipalId,
      table.authorComputerId,
      table.streamId,
      table.streamSequence,
    ),
    index("outer_fleet_facts_record_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordSchemaVersion,
      table.recordRef,
    ),
    index("outer_fleet_facts_law_frontier_idx").on(
      table.contextIdentityId,
      table.lawFrontierDigest,
    ),
    index("outer_fleet_facts_command_idx").on(
      table.commandId,
      table.scopeKind,
      table.scopeIdentityId,
      table.recordRef,
    ),
    index("outer_fleet_facts_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordRef,
    ),
    index("outer_fleet_facts_value_ref_idx")
      .on(
        table.scopeKind,
        table.scopeIdentityId,
        table.recordRef,
        table.valueRef,
      )
      .where(sql`${table.valueRef} IS NOT NULL`),
    index("outer_fleet_facts_family_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordFamily,
      table.recordRef,
    ),
    index("outer_fleet_facts_seat_lineage_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.recordRef,
      table.seatRecoveryGeneration,
      table.seatEpoch,
    ),
    index("outer_fleet_facts_task_idx").on(
      table.rootId,
      table.recordSchemaVersion,
      table.recordRef,
    ),
    index(CONVERSATION_PROJECTION_INDEX)
      .on(
        table.scopeKind,
        table.scopeIdentityId,
        table.recordRef,
        table.recordSchemaVersion,
        factEnvelopeValue(
          sql.identifier(table.envelopeJson.name),
          FACT_ENTRY_KIND_PATH,
        ),
        ...CONVERSATION_PROJECTED_VALUES.map((path) =>
          factEnvelopeValue(
            sql.identifier(table.envelopeJson.name),
            factEntryValuePath(path),
          ),
        ),
      )
      .where(sql`${table.recordFamily} = 'conversation'`),
    check(
      "outer_fleet_facts_identity_check",
      sql`${digestCheck(table.factId)} AND ${table.factId} = ${table.payloadDigest}`,
    ),
    check(
      "outer_fleet_facts_law_frontier_check",
      sql`${digestCheck(table.lawFrontierDigest)} AND ${digestCheck(table.entitlementDigest)} AND ${digestCheck(table.entitlementFrontierDigest)} AND ${digestCheck(table.revocationFrontierDigest)} AND ${digestCheck(table.retentionPolicyDigest)}`,
    ),
    check(
      "outer_fleet_facts_authority_revision_check",
      sql`${table.entitlementRevision} >= 1 AND ${table.retentionRevision} >= 1 AND ${table.requiredDurableCopies} BETWEEN 1 AND 16`,
    ),
    check(
      "outer_fleet_facts_stream_sequence_check",
      sql`${table.streamSequence} >= 1 AND ((${table.streamSequence} = 1 AND ${table.previousFactId} IS NULL) OR (${table.streamSequence} > 1 AND ${table.previousFactId} IS NOT NULL))`,
    ),
  ],
)

export const outerFleetFactEntitlements = sqliteTable(
  "outer_fleet_fact_entitlements",
  {
    contextIdentityId: text("context_identity_id").notNull(),
    entitlementId: text("entitlement_id").notNull(),
    entitlementRevision: integer("entitlement_revision").notNull(),
    entitlementDigest: text("entitlement_digest").notNull(),
    scopeKind: text("scope_kind", {
      enum: ["context", "space", "collective"],
    }).notNull(),
    scopeIdentityId: text("scope_identity_id").notNull(),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    revocationFrontierDigest: text("revocation_frontier_digest").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.contextIdentityId,
        table.entitlementId,
        table.entitlementRevision,
        table.entitlementDigest,
      ],
    }),
  ],
)

export const outerFleetFactAuthorSequences = sqliteTable(
  "outer_fleet_fact_author_sequences",
  {
    contextIdentityId: text("context_identity_id").notNull(),
    authorPrincipalId: text("author_principal_id").notNull(),
    authorComputerId: text("author_computer_id").notNull(),
    streamId: text("stream_id").notNull(),
    contiguousSequence: integer("contiguous_sequence").notNull(),
    contiguousFactId: text("contiguous_fact_id").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.contextIdentityId,
        table.authorPrincipalId,
        table.authorComputerId,
        table.streamId,
      ],
    }),
    index("outer_fleet_fact_author_sequences_computer_stream_idx").on(
      table.contextIdentityId,
      table.authorComputerId,
      table.streamId,
    ),
    foreignKey({
      name: "outer_fleet_fact_author_sequences_fact_fk",
      columns: [table.contiguousFactId],
      foreignColumns: [outerFleetFacts.factId],
    }).onDelete("restrict"),
    check(
      "outer_fleet_fact_author_sequences_value_check",
      sql`${table.contiguousSequence} >= 1`,
    ),
  ],
)

export const outerFleetFactStreams = sqliteTable(
  "outer_fleet_fact_streams",
  {
    streamNumber: integer("stream_number").primaryKey(),
    contextIdentityId: text("context_identity_id").notNull(),
    authorPrincipalId: text("author_principal_id").notNull(),
    authorComputerId: text("author_computer_id").notNull(),
    streamId: text("stream_id").notNull(),
  },
  (table) => [
    uniqueIndex("outer_fleet_fact_streams_author_stream_uidx").on(
      table.contextIdentityId,
      table.authorPrincipalId,
      table.authorComputerId,
      table.streamId,
    ),
  ],
)

export const outerFleetFactCausalEdges = sqliteTable(
  "outer_fleet_fact_causal_edges",
  {
    factId: text("fact_id").notNull(),
    parentFactId: text("parent_fact_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.factId, table.parentFactId] }),
    foreignKey({
      name: "outer_fleet_fact_causal_edges_fact_fk",
      columns: [table.factId],
      foreignColumns: [outerFleetFacts.factId],
    }).onDelete("cascade"),
    foreignKey({
      name: "outer_fleet_fact_causal_edges_parent_fk",
      columns: [table.parentFactId],
      foreignColumns: [outerFleetFacts.factId],
    }).onDelete("restrict"),
    check(
      "outer_fleet_fact_causal_edges_no_self_check",
      sql`${table.factId} <> ${table.parentFactId}`,
    ),
  ],
)

export const outerFleetFactFrontiers = sqliteTable(
  "outer_fleet_fact_frontiers",
  {
    frontierId: text("frontier_id").primaryKey(),
    contextIdentityId: text("context_identity_id").notNull(),
    scopeKind: text("scope_kind", {
      enum: ["context", "space", "collective"],
    }).notNull(),
    scopeIdentityId: text("scope_identity_id").notNull(),
    sourceComputerId: text("source_computer_id").notNull(),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    entitlementFrontierDigest: text("entitlement_frontier_digest").notNull(),
    admittedSetDigest: text("admitted_set_digest").notNull(),
    frontierJson: text("frontier_json").notNull(),
    observedAt: text("observed_at").notNull(),
  },
  (table) => [
    index("outer_fleet_fact_frontiers_law_idx").on(table.lawFrontierDigest),
    check(
      "outer_fleet_fact_frontiers_digest_check",
      sql`${digestCheck(table.frontierId)} AND ${digestCheck(table.lawFrontierDigest)} AND ${digestCheck(table.entitlementFrontierDigest)} AND ${digestCheck(table.admittedSetDigest)}`,
    ),
  ],
)

export const outerFleetFactFrontierMembers = sqliteTable(
  "outer_fleet_fact_frontier_members",
  {
    frontierId: text("frontier_id").notNull(),
    factId: text("fact_id").notNull(),
    closure: text("closure"),
  },
  (table) => [
    primaryKey({ columns: [table.frontierId, table.factId] }),
    index("outer_fleet_fact_frontier_members_fact_idx").on(
      table.factId,
      table.frontierId,
    ),
    foreignKey({
      name: "outer_fleet_fact_frontier_members_frontier_fk",
      columns: [table.frontierId],
      foreignColumns: [outerFleetFactFrontiers.frontierId],
    }).onDelete("cascade"),
    foreignKey({
      name: "outer_fleet_fact_frontier_members_fact_fk",
      columns: [table.factId],
      foreignColumns: [outerFleetFacts.factId],
    }).onDelete("restrict"),
  ],
)

export const outerFleetCertifiedComputerAuthorProjections = sqliteTable(
  "outer_fleet_certified_computer_author_projections",
  {
    factId: text("fact_id").primaryKey(),
    frontierId: text("frontier_id").notNull(),
    contextIdentityId: text("context_identity_id").notNull(),
    computerId: text("computer_id").notNull(),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    certificateRef: text("certificate_ref").notNull(),
    certificateDigest: text("certificate_digest").notNull(),
    generation: integer("generation").notNull(),
    issuedAt: text("issued_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
    identityJson: text("identity_json").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_fleet_certified_computer_author_projection_fact_fk",
      columns: [table.factId],
      foreignColumns: [outerFleetFacts.factId],
    }).onDelete("cascade"),
    foreignKey({
      name: "outer_fleet_certified_computer_author_projection_frontier_fk",
      columns: [table.frontierId],
      foreignColumns: [outerFleetFactFrontiers.frontierId],
    }).onDelete("restrict"),
    index("outer_fleet_certified_computer_author_projection_exact_idx").on(
      table.contextIdentityId,
      table.computerId,
      table.lawFrontierDigest,
    ),
    index("outer_fleet_certified_computer_author_projection_generation_idx").on(
      table.contextIdentityId,
      table.computerId,
      table.generation,
    ),
    check(
      "outer_fleet_certified_computer_author_projection_digest_check",
      sql`${digestCheck(table.lawFrontierDigest)} AND ${digestCheck(table.certificateDigest)}`,
    ),
    check(
      "outer_fleet_certified_computer_author_projection_generation_check",
      sql`${table.generation} >= 1`,
    ),
    check(
      "outer_fleet_certified_computer_author_projection_validity_check",
      sql`${table.expiresAt} > ${table.issuedAt}`,
    ),
  ],
)

export const outerFleetCertifiedComputerAuthorTransitions = sqliteTable(
  "outer_fleet_certified_computer_author_transitions",
  {
    factId: text("fact_id").primaryKey(),
    frontierId: text("frontier_id").notNull(),
    contextIdentityId: text("context_identity_id").notNull(),
    computerId: text("computer_id").notNull(),
    lawFrontierDigest: text("law_frontier_digest").notNull(),
    transitionDigest: text("transition_digest").notNull(),
    transitionKind: text("transition_kind", {
      enum: ["rotate", "supersede", "revoke"],
    }).notNull(),
    priorCertificateRef: text("prior_certificate_ref").notNull(),
    priorCertificateDigest: text("prior_certificate_digest").notNull(),
    priorGeneration: integer("prior_generation").notNull(),
    nextCertificateRef: text("next_certificate_ref"),
    nextCertificateDigest: text("next_certificate_digest"),
    nextGeneration: integer("next_generation"),
    effectiveAt: text("effective_at").notNull(),
    transitionJson: text("transition_json").notNull(),
  },
  (table) => [
    foreignKey({
      name: "outer_fleet_certified_computer_author_transition_fact_fk",
      columns: [table.factId],
      foreignColumns: [outerFleetFacts.factId],
    }).onDelete("cascade"),
    foreignKey({
      name: "outer_fleet_certified_computer_author_transition_frontier_fk",
      columns: [table.frontierId],
      foreignColumns: [outerFleetFactFrontiers.frontierId],
    }).onDelete("restrict"),
    index("outer_fleet_certified_computer_author_transition_exact_idx").on(
      table.contextIdentityId,
      table.computerId,
      table.lawFrontierDigest,
    ),
    check(
      "outer_fleet_certified_computer_author_transition_digest_check",
      sql`${digestCheck(table.lawFrontierDigest)} AND ${digestCheck(table.transitionDigest)} AND ${digestCheck(table.priorCertificateDigest)} AND (${table.nextCertificateDigest} IS NULL OR ${digestCheck(table.nextCertificateDigest)})`,
    ),
    check(
      "outer_fleet_certified_computer_author_transition_generation_check",
      sql`${table.priorGeneration} >= 1 AND ((${table.transitionKind} = 'revoke' AND ${table.nextGeneration} IS NULL AND ${table.nextCertificateRef} IS NULL AND ${table.nextCertificateDigest} IS NULL) OR (${table.transitionKind} IN ('rotate', 'supersede') AND ${table.nextGeneration} = ${table.priorGeneration} + 1 AND ${table.nextCertificateRef} IS NOT NULL AND ${table.nextCertificateDigest} IS NOT NULL))`,
    ),
  ],
)

export const outerFleetFactEquivocations = sqliteTable(
  "outer_fleet_fact_equivocations",
  {
    evidenceId: text("evidence_id").primaryKey(),
    contextIdentityId: text("context_identity_id").notNull(),
    authorPrincipalId: text("author_principal_id").notNull(),
    authorComputerId: text("author_computer_id").notNull(),
    streamId: text("stream_id").notNull(),
    fromSequence: integer("from_sequence").notNull(),
    firstFactId: text("first_fact_id").notNull(),
    secondFactId: text("second_fact_id").notNull(),
    firstEnvelopeJson: text("first_envelope_json").notNull(),
    secondEnvelopeJson: text("second_envelope_json").notNull(),
    detectedAt: text("detected_at").notNull(),
  },
  (table) => [
    index("outer_fleet_fact_equivocations_stream_idx").on(
      table.contextIdentityId,
      table.authorPrincipalId,
      table.authorComputerId,
      table.streamId,
    ),
    check(
      "outer_fleet_fact_equivocations_integrity_check",
      sql`${digestCheck(table.evidenceId)} AND ${digestCheck(table.firstFactId)} AND ${digestCheck(table.secondFactId)} AND ${table.firstFactId} <> ${table.secondFactId} AND ${table.fromSequence} >= 1`,
    ),
  ],
)

export const outerFleetReplicaBootstraps = sqliteTable(
  "outer_fleet_replica_bootstraps",
  {
    pairId: text("pair_id").notNull(),
    ownerKind: text("owner_kind", {
      enum: ["context_identity", "collective"],
    }).notNull(),
    ownerIdentityId: text("owner_identity_id").notNull(),
    ownerAuthorityJson: text("owner_authority_json").notNull(),
    spaceId: text("space_id").notNull(),
    issuerComputerId: text("issuer_computer_id").notNull(),
    localComputerId: text("local_computer_id").notNull(),
    pairingDigest: text("pairing_digest").notNull(),
    bootstrapDigest: text("bootstrap_digest").notNull(),
    issuerAuthorFrontierId: text("issuer_author_frontier_id")
      .notNull()
      .references(() => outerFleetFactFrontiers.frontierId, {
        onDelete: "restrict",
      }),
    lawBeneathJson: text("law_beneath_json"),
    admittedAt: text("admitted_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.pairId,
        table.ownerKind,
        table.ownerIdentityId,
        table.spaceId,
      ],
    }),
    check(
      "outer_fleet_replica_bootstrap_digests",
      sql`${digestCheck(table.pairingDigest)} AND ${digestCheck(table.bootstrapDigest)}`,
    ),
  ],
)

export const outerFleetMergedFrontiers = sqliteTable(
  "outer_fleet_merged_frontiers",
  {
    frontierId: text("frontier_id")
      .primaryKey()
      .references(() => outerFleetFactFrontiers.frontierId, {
        onDelete: "restrict",
      }),
    sourceFrontierIdsJson: text("source_frontier_ids_json").notNull(),
  },
)

export const outerJournalHolds = sqliteTable(
  "outer_journal_holds",
  {
    sequence: integer("sequence").notNull(),
    heldFactId: text("held_fact_id")
      .primaryKey()
      .references(() => outerFleetFacts.factId, { onDelete: "restrict" }),
    recordFamily: text("record_family").notNull(),
    recordSchemaVersion: text("record_schema_version").notNull(),
    heldAt: text("held_at").notNull(),
  },
  (table) => [
    check("outer_journal_holds_sequence_check", sql`${table.sequence} >= 1`),
  ],
)

export const outerJournalContent = sqliteTable(
  "outer_journal_content",
  {
    digest: text("digest").primaryKey(),
    scopeKind: text("scope_kind", {
      enum: ["context", "space", "collective"],
    }).notNull(),
    scopeIdentityId: text("scope_identity_id").notNull(),
    subject: text("subject").notNull(),
    nonce: text("nonce").notNull(),
    valueJson: text("value_json").notNull(),
    textsJson: text("texts_json"),
  },
  (table) => [
    index("outer_journal_content_subject_idx").on(
      table.scopeKind,
      table.scopeIdentityId,
      table.subject,
    ),
    check(
      "outer_journal_content_digest_check",
      sql`${digestCheck(table.digest)} AND json_valid(${table.valueJson})`,
    ),
  ],
)

export const outerJournalWithheldAsks = sqliteTable(
  "outer_journal_withheld_asks",
  {
    pairId: text("pair_id").notNull(),
    spaceId: text("space_id").notNull(),
    ruleId: text("rule_id").notNull(),
    authorComputerId: text("author_computer_id").notNull(),
    streamId: text("stream_id").notNull(),
    throughSequence: integer("through_sequence").notNull(),
    missingFromSequence: integer("missing_from_sequence"),
    spacesJson: text("spaces_json").notNull(),
    requestsJson: text("requests_json").notNull(),
    entitlementInputs: text("entitlement_inputs").notNull(),
    retryAtMillis: integer("retry_at_millis").notNull(),
    backoffMillis: integer("backoff_millis").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.pairId,
        table.spaceId,
        table.ruleId,
        table.authorComputerId,
        table.streamId,
      ],
    }),
    check(
      "outer_journal_withheld_asks_sequence_check",
      sql`${table.throughSequence} >= 0 AND (${table.missingFromSequence} IS NULL OR (${table.missingFromSequence} >= 1 AND ${table.missingFromSequence} <= ${table.throughSequence})) AND json_valid(${table.spacesJson}) AND json_valid(${table.requestsJson})`,
    ),
  ],
)

const fleetFactTables = {
  outerJournalHolds,
  outerJournalContent,
  outerJournalWithheldAsks,
  outerFleetMergedFrontiers,
  outerFleetReplicaBootstraps,
  outerFleetFactEquivocations,
  outerFleetFacts,
  outerFleetFactEntitlements,
  outerFleetFactAuthorSequences,
  outerFleetFactStreams,
  outerFleetFactCausalEdges,
  outerFleetFactFrontiers,
  outerFleetFactFrontierMembers,
  outerFleetCertifiedComputerAuthorProjections,
  outerFleetCertifiedComputerAuthorTransitions,
} as const

export const fleetFactCurrentSchemaModule: CurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "fleet.fact-frontier",
    owner: "@outer/distro/fleet",
    tables: Object.values(fleetFactTables),
  })
