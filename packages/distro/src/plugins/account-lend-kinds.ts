import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  RecipientEnvelopeCiphertextSchema,
  RecipientEnvelopeParametersSchema,
} from "@outer/gate/contracts/recipient-envelope"
import { Clock, Effect, PubSub, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { journalRefusal, type JournalEntry } from "#outer/journal/entry"
import { STOPPING_NOT_AWAY_MILLIS } from "#outer/lead/away-rule"
import { defineJournalKind } from "#outer/journal/registry"

export const LEND_ANSWER_WAIT_MILLIS = STOPPING_NOT_AWAY_MILLIS
const LEND_CLOCKS_APART_MILLIS = 30_000
export const LEND_ASK_FRESH_MILLIS =
  LEND_ANSWER_WAIT_MILLIS + LEND_CLOCKS_APART_MILLIS

const Text = Schema.NonEmptyString.check(Schema.isMaxLength(256))
const AccountVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const LendAskedSchema = Schema.Struct({
  askId: Text,
  accountId: Text,
  version: AccountVersion,
  keeper: ComputerIdentityRefSchema,
  borrower: ComputerIdentityRefSchema,
  rejected: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  ).annotate({
    description:
      "The SHA-256 of the lent access the provider refused on the borrowing computer, so the keeper refreshes it; null when the borrower only wants fresh access.",
  }),
})
export type LendAsked = Schema.Schema.Type<typeof LendAskedSchema>

export const rejectedAccessDigest = (access: string) =>
  sha256Hex([access]).pipe(Effect.map((digest) => `sha256:${digest}`))

export const LendAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("lent"),
    version: AccountVersion,
    parameters: RecipientEnvelopeParametersSchema,
    ciphertext: RecipientEnvelopeCiphertextSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["authority", "not_kept", "unavailable"]),
    version: AccountVersion,
    message: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  }),
])
export type LendAnswer = Schema.Schema.Type<typeof LendAnswerSchema>

export const LendAnsweredSchema = Schema.Struct({
  askId: Text,
  accountId: Text,
  borrower: ComputerIdentityRefSchema,
  answer: LendAnswerSchema,
})

export type LendAskedHere = {
  readonly personId: string
  readonly entry: JournalEntry
  readonly asked: LendAsked
  readonly receivedAt: number
}

const asksByDatabase = new WeakMap<object, PubSub.PubSub<LendAskedHere>>()

const asksOf = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = asksByDatabase.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.sliding<LendAskedHere>(256)
    asksByDatabase.set(database.db, hub)
    return hub
  })

export const openLendAsks = (database: SqliteGatewayDatabaseService) =>
  asksOf(database)

const plain = (entry: JournalEntry) =>
  entry.stream === null &&
  entry.changes.length === 0 &&
  entry.content.length === 0

const refusedUnless = (holds: boolean, message: string) =>
  holds ? Effect.void : Effect.fail(journalRefusal("domain_refused", message))

const lendKind = {
  group: "fleet_trust",
  scope: "context",
  disclosure: "private",
  continuity: {
    reader: "person-computers",
    why: "The computer that keeps a sign-in answers another of the person's computers that asks to borrow it, and the borrower reads the answer sealed to it.",
  },
  resetFold: () => Effect.void,
} as const

export const lendAskedKind = defineJournalKind({
  ...lendKind,
  kind: "plugin.account.lend.asked",
  version: 1,
  consumer:
    "The computer that keeps one of the person's sign-ins lends short-lived access to the computer of the person that asks, sealed to that computer's recipient key.",
  schema: LendAskedSchema,
  subject: (value) => Effect.succeed(value.askId),
  validate: ({ entry, value }) =>
    refusedUnless(
      entry.writtenBy.computer.computerId === value.borrower.computerId &&
        value.keeper.computerId !== value.borrower.computerId &&
        plain(entry),
      "A computer asks to borrow a sign-in only for itself, from another of the person's computers.",
    ),
  summary: ({ value }) =>
    `Asked ${value.keeper.computerId} to lend a sign-in it keeps.`,
  fold: ({ entry, value, database, localComputerId }) => {
    const scope = entry.scope
    if (value.keeper.computerId !== localComputerId || scope.kind !== "context")
      return Effect.void
    return afterSqliteTransactionCommit(
      Effect.gen(function* () {
        const hub = yield* asksOf(database)
        yield* PubSub.publish(hub, {
          personId: scope.context.contextIdentityId,
          entry,
          asked: value,
          receivedAt: yield* Clock.currentTimeMillis,
        })
      }),
      database,
      `plugin-account-lend-asked:${value.askId}`,
    )
  },
})

export const lendAnsweredKind = defineJournalKind({
  ...lendKind,
  kind: "plugin.account.lend.answered",
  version: 1,
  consumer:
    "The computer that asked to borrow a sign-in takes the access sealed to it, or tells the person why the keeper did not lend it.",
  schema: LendAnsweredSchema,
  subject: (value) => Effect.succeed(value.askId),
  validate: ({ entry, value }) =>
    refusedUnless(
      entry.writtenBy.computer.computerId !== value.borrower.computerId &&
        plain(entry),
      "Only the computer that keeps a sign-in answers a request to borrow it.",
    ),
  summary: ({ value }) =>
    value.answer.kind === "lent"
      ? `Lent a sign-in to ${value.borrower.computerId}.`
      : `Did not lend a sign-in to ${value.borrower.computerId}.`,
  fold: () => Effect.void,
})

export const lendKinds = [lendAskedKind, lendAnsweredKind] as const
