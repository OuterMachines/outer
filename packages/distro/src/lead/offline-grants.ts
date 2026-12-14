import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"
import {
  LeadTermRefSchema,
  LeadVersionSchema,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, like } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { outerLeadObjects } from "#outer/lead/lead-schema"

export const grantsKey = (lead: string) => `computer/${lead}/offline-grants`
export const schemaGrant = Schema.Struct({
  domain: Schema.Literal("outer.offline-access.v1"),
  owner: ContextIdentityIdSchema,
  term: LeadTermRefSchema,
  grants: Schema.Array(
    Schema.Struct({
      issuedAt: Schema.Int,
      expiresAt: Schema.Int,
      host: ComputerIdSchema,
      peer: ComputerIdSchema,
      policy: LeadVersionSchema,
      spaceId: Schema.NonEmptyString,
      rules: Schema.NullOr(LeadVersionSchema),
    }),
  ).check(Schema.isMaxLength(512)),
})
export const signedGrant = Schema.Struct({
  value: schemaGrant,
  signature: Schema.NonEmptyString,
})

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(signedGrant))

export function leadGrantedOfflineAccess(
  owner: string,
  term: typeof LeadTermRefSchema.Type,
  spaceId?: string,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ value: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, owner),
          eq(outerLeadObjects.key, grantsKey(term.lead)),
        ),
      )
      .get()
    if (!row) return false
    const decoded = Option.getOrUndefined(decode(row.value))?.value
    if (
      !decoded ||
      decoded.owner !== owner ||
      decoded.term.lead !== term.lead ||
      decoded.term.term !== term.term ||
      !decoded.grants.length
    )
      return false
    const policies = yield* database.db
      .select({ key: outerLeadObjects.key, version: outerLeadObjects.version })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, owner),
          like(outerLeadObjects.key, "computer/%/offline-policy"),
        ),
      )
      .all()
    const versions = new Map(policies.map(({ key, version }) => [key, version]))
    const now = yield* Clock.currentTimeMillis
    return decoded.grants.some(
      (grant) =>
        (spaceId === undefined ||
          (grant.spaceId === spaceId && grant.expiresAt > now)) &&
        versions.get(`computer/${grant.host}/offline-policy`) === grant.policy,
    )
  }).pipe(Effect.orElseSucceed(() => true))
}
