import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Schema } from "effect"
import { journalRefusal } from "#outer/journal/entry"
import type { Journal } from "#outer/journal/journal"
import { readJournalEntries } from "#outer/journal/record-reads"
import { defineJournalKind } from "#outer/journal/registry"

export const PASSWORD_POLICY = "password.policy"

export const PasswordPolicySchema = Schema.Struct({
  credentialId: Schema.NonEmptyString,
  awsSigV4: Schema.Boolean,
  requireApproval: Schema.Boolean,
})
export type PasswordPolicy = Schema.Schema.Type<typeof PasswordPolicySchema>

export const passwordPolicyKind = defineJournalKind({
  kind: PASSWORD_POLICY,
  version: 1,
  group: "configuration",
  scope: "space",
  disclosure: "private",
  consumer:
    "Each computer holding a Space reads whether a saved password uses AWS SigV4 egress signing or requires person approval before opening, so agents enforce the same policy after restarts and on paired computers.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space applies the same AWS SigV4 mode and per-use approval requirement while the computer that saved the password is asleep.",
  },
  schema: PasswordPolicySchema,
  subject: (value) => Effect.succeed(`password-policy:${value.credentialId}`),
  validate: ({ entry }) =>
    entry.scope.kind === "space" &&
    entry.stream === null &&
    entry.content.length === 0 &&
    entry.changes.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A password policy belongs on its Space's configuration journal and carries no stream or content.",
          ),
        ),
  summary: ({ value }) =>
    `Updated password policy for ${value.credentialId} (awsSigV4=${String(value.awsSigV4)}, requireApproval=${String(value.requireApproval)}).`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

export function readPasswordPolicies(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: FleetOwnerRef
  readonly spaceId: string
}): Effect.Effect<ReadonlyMap<string, PasswordPolicy>> {
  return Effect.gen(function* () {
    const entries = yield* readJournalEntries({
      database: input.database,
      scope: {
        kind: "space",
        space: { kind: "space", spaceId: input.spaceId },
      },
      groups: ["configuration"],
    }).pipe(Effect.orElseSucceed(() => []))
    const policies = new Map<string, PasswordPolicy>()
    for (const entry of entries) {
      if (entry.kind !== PASSWORD_POLICY) continue
      const decoded = Schema.decodeUnknownOption(PasswordPolicySchema)(
        entry.value,
      )
      if (decoded._tag === "Some")
        policies.set(decoded.value.credentialId, decoded.value)
    }
    return policies
  })
}

export function recordPasswordPolicy(input: {
  readonly journal: Journal["Service"]
  readonly owner: FleetOwnerRef
  readonly spaceId: string
  readonly credentialId: string
  readonly awsSigV4: boolean
  readonly requireApproval: boolean
  readonly authorPersonId: string
}) {
  return Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    const value: PasswordPolicy = {
      credentialId: input.credentialId,
      awsSigV4: input.awsSigV4,
      requireApproval: input.requireApproval,
    }
    yield* input.journal.commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: PASSWORD_POLICY,
      subject: `password-policy:${input.credentialId}`,
      idempotencyKey: `${PASSWORD_POLICY}:${input.spaceId}:${input.credentialId}:${String(at)}:${String(input.awsSigV4)}:${String(input.requireApproval)}`,
      input: value,
      author: { kind: "runtime", personId: input.authorPersonId },
      decide: Effect.succeed([
        {
          kind: passwordPolicyKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
