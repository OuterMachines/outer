import {
  ACCOUNT_INVITE_LIFETIME_MS,
  ACCOUNT_INVITE_WRONG_GUESS_LIMIT,
  type AccountInviteRefusalCode,
  AccountInviteCreatedSchema,
} from "@outer/gate/contracts/account-invite"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, desc, eq, gt, isNull, lt } from "drizzle-orm"
import { Clock, Data, Effect, Exit, Schema } from "effect"
import {
  formatAppPairingCode,
  mintAppPairingCode,
  normalizeAppPairingCode,
} from "#outer/apps/pairing-code"
import { outerAccountInvites } from "#outer/database/identity-auth-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import * as Crypto from "@outer/utils/crypto"

const RETAINED_AFTER_EXPIRY_MS = 7 * 24 * 60 * 60 * 1_000

export class AccountInviteRefused extends Data.TaggedError(
  "AccountInviteRefused",
)<{
  readonly code: AccountInviteRefusalCode
  readonly message: string
}> {}

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

const codeHash = (code: string) =>
  FleetEd25519Verifier.pipe(
    Effect.flatMap((verifier) =>
      verifier.sha256(
        new TextEncoder().encode(
          canonicalJson({
            schemaVersion: "outer.account-invite-code.v1",
            code: normalizeAppPairingCode(code),
          }),
        ),
      ),
    ),
    Effect.orDie,
  )

const decodeCreated = Schema.decodeUnknownEffect(AccountInviteCreatedSchema)

export function createAccountInvite(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const { db } = database
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const at = yield* nowIso
        yield* db
          .delete(outerAccountInvites)
          .where(
            lt(
              outerAccountInvites.expiresAt,
              new Date(Date.parse(at) - RETAINED_AFTER_EXPIRY_MS).toISOString(),
            ),
          )
          .run()
        const id = `account-invite:${yield* crypto.randomUUIDv4}`
        const code = yield* mintAppPairingCode
        const expiresAt = new Date(
          Date.parse(at) + ACCOUNT_INVITE_LIFETIME_MS,
        ).toISOString()
        yield* db
          .insert(outerAccountInvites)
          .values({
            id,
            invitedByPersonId: input.personId,
            codeHash: yield* codeHash(code),
            status: "waiting",
            wrongGuesses: 0,
            createdAt: at,
            updatedAt: at,
            expiresAt,
          })
          .run()
        return yield* decodeCreated({
          inviteId: id,
          code: formatAppPairingCode(code),
          expiresAt,
        })
      }),
      database,
    )
  }).pipe(Effect.orDie)
}

type Redemption =
  | { readonly kind: "redeemed"; readonly inviteId: string }
  | { readonly kind: "refused"; readonly refusal: AccountInviteRefused }

const refusedWith = (code: AccountInviteRefusalCode, message: string) =>
  ({
    kind: "refused",
    refusal: new AccountInviteRefused({ code, message }),
  }) as const satisfies Redemption

export function accountInviteCodeRequired() {
  return new AccountInviteRefused({
    code: "invite_code_required",
    message:
      "Creating an account here needs an invite. Ask this Outer's admin for an invite link or code.",
  })
}

function redeemAccountInvite(code: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const hash = yield* codeHash(code)
    const outcome = yield* withSqliteTransaction(
      Effect.gen(function* () {
        const at = yield* nowIso
        const row = yield* db
          .select()
          .from(outerAccountInvites)
          .where(eq(outerAccountInvites.codeHash, hash))
          .orderBy(desc(outerAccountInvites.createdAt))
          .limit(1)
          .get()
        if (row === undefined) {
          const live = yield* db
            .select()
            .from(outerAccountInvites)
            .where(
              and(
                eq(outerAccountInvites.status, "waiting"),
                gt(outerAccountInvites.expiresAt, at),
              ),
            )
            .all()
          for (const invite of live) {
            const wrongGuesses = invite.wrongGuesses + 1
            yield* db
              .update(outerAccountInvites)
              .set({
                wrongGuesses,
                status:
                  wrongGuesses >= ACCOUNT_INVITE_WRONG_GUESS_LIMIT
                    ? "spent"
                    : "waiting",
                updatedAt: at,
              })
              .where(eq(outerAccountInvites.id, invite.id))
              .run()
          }
          return refusedWith(
            "invite_code_invalid",
            "That invite code is not right. Check it, or ask this Outer's admin for a new invite.",
          )
        }
        if (row.status === "used")
          return refusedWith(
            "invite_code_used",
            "That invite was already used. Ask this Outer's admin for a new one.",
          )
        if (row.status === "spent")
          return refusedWith(
            "invite_code_spent",
            "That invite stopped working after too many wrong tries. Ask this Outer's admin for a new one.",
          )
        if (row.expiresAt <= at)
          return refusedWith(
            "invite_code_expired",
            "That invite has expired. Ask this Outer's admin for a new one.",
          )
        yield* db
          .update(outerAccountInvites)
          .set({
            status: "used",
            usedAt: at,
            updatedAt: at,
          })
          .where(eq(outerAccountInvites.id, row.id))
          .run()
        return { kind: "redeemed", inviteId: row.id } as const
      }),
      database,
    ).pipe(Effect.orDie)
    if (outcome.kind === "refused") return yield* outcome.refusal
    return outcome.inviteId
  })
}

function releaseAccountInvite(inviteId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .update(outerAccountInvites)
      .set({
        status: "waiting",
        usedAt: null,
        joinedPersonId: null,
        updatedAt: yield* nowIso,
      })
      .where(
        and(
          eq(outerAccountInvites.id, inviteId),
          eq(outerAccountInvites.status, "used"),
          isNull(outerAccountInvites.joinedPersonId),
        ),
      )
      .run()
  }).pipe(Effect.orDie)
}

function recordInvitedPerson(inviteId: string, personId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .update(outerAccountInvites)
      .set({ joinedPersonId: personId, updatedAt: yield* nowIso })
      .where(eq(outerAccountInvites.id, inviteId))
      .run()
  }).pipe(Effect.orDie)
}

export function joinedWithInvite<A extends { readonly personId: string }, E, R>(
  code: string,
  join: Effect.Effect<A, E, R>,
) {
  return redeemAccountInvite(code).pipe(
    Effect.flatMap((inviteId) =>
      join.pipe(
        Effect.tap((joined) => recordInvitedPerson(inviteId, joined.personId)),
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) ? Effect.void : releaseAccountInvite(inviteId),
        ),
      ),
    ),
  )
}
