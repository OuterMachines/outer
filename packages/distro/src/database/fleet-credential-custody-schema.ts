import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const outerFleetSpaceCredentialInstallations = sqliteTable(
  "outer_fleet_space_credential_installations",
  {
    ownerId: text("owner_id").notNull(),
    spaceId: text("space_id").notNull(),
    credentialId: text("credential_id").notNull(),
    computerId: text("computer_id").notNull(),
    revocationGeneration: integer("revocation_generation").notNull(),
    grantFactId: text("grant_fact_id").notNull(),
    envelopeFactId: text("envelope_fact_id").notNull(),
    recipientKeyFactId: text("recipient_key_fact_id").notNull(),
    secretRef: text("secret_ref").notNull(),
    installedAt: text("installed_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.ownerId,
        table.spaceId,
        table.credentialId,
        table.computerId,
        table.revocationGeneration,
      ],
    }),
  ],
)

export const outerFleetSpaceCredentialAttemptTokens = sqliteTable(
  "outer_fleet_space_credential_attempt_tokens",
  {
    tokenId: text("token_id").primaryKey(),
    bindingJson: text("binding_json").notNull(),
    tokenDigest: text("token_digest").notNull(),
    secretRef: text("secret_ref").notNull(),
    providerNarrowing: text("provider_narrowing").notNull(),
    revokedAt: text("revoked_at"),
  },
)

export const fleetCredentialCustodyCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "product.fleet-credential-custody",
    owner: "@outer/distro/fleet",
    tables: [
      outerFleetSpaceCredentialInstallations,
      outerFleetSpaceCredentialAttemptTokens,
    ],
  })
