import { personRef } from "@outer/gate/contracts/context-identity"
import { fleetOwnerFactScope } from "@outer/gate/contracts/fleet-fact"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, inArray } from "drizzle-orm"
import {
  Cause,
  Clock,
  Effect,
  Option,
  PubSub,
  Schema,
  Stream,
  type Types,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import { resolveJournalEntry } from "#outer/journal/content"
import { journalScopeIdentityId } from "#outer/journal/entry"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { outerRecords } from "#outer/lead/records-schema"
import { LentAccessSchema } from "#outer/plugins/account-borrow"
import {
  LEND_ANSWER_WAIT_MILLIS,
  LEND_ASK_FRESH_MILLIS,
  type LendAnswer,
  LendAskedSchema,
  type LendAskedHere,
  lendAnsweredKind,
  lendAskedKind,
  openLendAsks,
  rejectedAccessDigest,
} from "#outer/plugins/account-lend-kinds"
import {
  accountComputers,
  commitLendRecord,
  lendRecordsOf,
  sealLentAccess,
} from "#outer/plugins/account-sealing"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  FleetSpaceCredentialRecipientKey,
  recipientRefOf,
} from "#outer/fleet/space-credential-recipient-key"

const answerFor = (input: LendAskedHere) =>
  Effect.gen(function* () {
    const { asked, personId } = input
    const person = personRef(personId)
    const pair = (yield* accountComputers(personId)).find(
      (candidate) => candidate.peer.computerId === asked.borrower.computerId,
    )
    if (pair === undefined)
      return {
        kind: "refused",
        code: "authority",
        version: 0,
        message:
          "A sign-in is lent only to the computers of the person who signed in.",
      } satisfies LendAnswer
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerPluginAccounts)
      .where(
        and(
          eq(outerPluginAccounts.personId, personId),
          eq(outerPluginAccounts.accountId, asked.accountId),
        ),
      )
      .get()
    if (
      row === undefined ||
      row.custody !== "computer" ||
      row.providerId === null
    )
      return {
        kind: "refused",
        code: "not_kept",
        version: row?.version ?? 0,
        message:
          row === undefined
            ? "That account was removed from this computer."
            : "This computer does not keep that sign-in.",
      } satisfies LendAnswer
    const providerId = row.providerId
    const request = { personId, providerId, connectionId: row.accountId }
    const users = yield* OuterUsersRepository
    const read = users
      .listProviderAuthCredentials({
        personId,
        providerIds: new Set([providerId]),
        pinned: { providerId, connectionId: row.accountId },
      })
      .pipe(
        Effect.map((records) =>
          records.find((record) => record.connectionId === row.accountId),
        ),
      )
    const before = (yield* read)?.credential
    const freshness = yield* ProviderCredentialFreshness
    const rejectedHere =
      asked.rejected !== null &&
      before?.type === "oauth" &&
      (yield* rejectedAccessDigest(before.access)) === asked.rejected
    const freshened = yield* (
      rejectedHere && before?.type === "oauth"
        ? freshness.refreshAfterUnauthorized({
            ...request,
            rejectedAccess: before.access,
          })
        : freshness.ensureFresh(request)
    ).pipe(Effect.result)
    const credential = (yield* read)?.credential
    if (freshened._tag === "Failure" || credential?.type !== "oauth")
      return {
        kind: "refused",
        code: "unavailable",
        version: row.version,
        message:
          freshened._tag === "Failure"
            ? freshened.failure.message
            : "This computer holds no sign-in to lend for that account.",
      } satisfies LendAnswer
    const access: Types.Mutable<typeof LentAccessSchema.Type> = {
      access: credential.access,
    }
    if (credential.expires !== undefined) access.expires = credential.expires
    if (credential.accountId !== undefined)
      access.accountId = credential.accountId
    if (credential.enterpriseUrl !== undefined)
      access.enterpriseUrl = credential.enterpriseUrl
    const recipientKeys = yield* FleetSpaceCredentialRecipientKey
    const held = yield* recipientKeys
      .current(person, asked.borrower.computerId)
      .pipe(Effect.orElseSucceed(() => null))
    const recipient =
      held === null
        ? Option.none<{ readonly publicKey: string }>()
        : yield* recipientKeys
            .resolve(person, recipientRefOf(held))
            .pipe(Effect.option)
    if (Option.isNone(recipient))
      return {
        kind: "refused",
        code: "unavailable",
        version: row.version,
        message: `${pair.peer.displayName} has not published a recipient key this computer can seal a sign-in to yet.`,
      } satisfies LendAnswer
    const sealed = yield* sealLentAccess({
      recipientKey: recipient.value.publicKey,
      askId: asked.askId,
      person,
      borrower: asked.borrower.computerId,
      accountId: row.accountId,
      plaintext: yield* Schema.encodeEffect(
        Schema.fromJsonString(LentAccessSchema),
      )(access),
    })
    return {
      kind: "lent",
      version: row.version,
      parameters: sealed.parameters,
      ciphertext: sealed.ciphertext,
    } satisfies LendAnswer
  })

const answerLend = (input: LendAskedHere) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    if (input.receivedAt + LEND_ANSWER_WAIT_MILLIS <= now)
      return yield* Effect.logInfo(
        "A request to borrow a sign-in this computer keeps waited here longer than its borrower waits for an answer, so it was not answered.",
        { askId: input.asked.askId, borrower: input.asked.borrower.computerId },
      )
    const person = personRef(input.personId)
    const answered = yield* lendRecordsOf({
      person,
      askId: input.asked.askId,
      kind: lendAnsweredKind.kind,
    })
    if (answered.length > 0) return yield* Effect.void
    const answer = yield* answerFor(input).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "This computer could not read a sign-in it keeps to lend it, so it tells the borrower it cannot lend it now.",
              { askId: input.asked.askId, cause },
            ).pipe(
              Effect.as({
                kind: "refused",
                code: "unavailable",
                version: input.asked.version,
                message:
                  "The computer that keeps this sign-in could not read it just now.",
              } satisfies LendAnswer),
            ),
      ),
    )
    yield* commitLendRecord({
      kind: lendAnsweredKind,
      person,
      subject: input.asked.askId,
      idempotencyKey: `${input.asked.askId}:answered`,
      value: {
        askId: input.asked.askId,
        accountId: input.asked.accountId,
        borrower: input.asked.borrower,
        answer,
      },
    })
    return yield* Effect.logInfo(
      answer.kind === "lent"
        ? "This computer lent a sign-in it keeps to another of the person's computers, sealed to that computer."
        : "This computer did not lend a sign-in another of the person's computers asked for.",
      {
        askId: input.asked.askId,
        borrower: input.asked.borrower.computerId,
        answer: answer.kind,
      },
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "This computer could not answer a request to borrow a sign-in it keeps; the borrower is told it did not answer.",
            { askId: input.asked.askId, cause },
          ),
    ),
  )

const decodeAsked = Schema.decodeUnknownOption(LendAskedSchema)

const asksHeldHere = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const here = (yield* (yield* LocalComputerIdentity).current()).computerId
  const startedAt = yield* Clock.currentTimeMillis
  const since = new Date(startedAt - LEND_ASK_FRESH_MILLIS).toISOString()
  const people = yield* database.db
    .select({ contextIdentityId: outerContextIdentities.contextIdentityId })
    .from(outerContextIdentities)
    .all()
  const held: Array<LendAskedHere> = []
  for (const { contextIdentityId } of people) {
    const scope = fleetOwnerFactScope(personRef(contextIdentityId))
    const rows = yield* database.db
      .select({
        recordJson: outerRecords.recordJson,
        revision: outerRecords.revision,
      })
      .from(outerRecords)
      .innerJoin(
        outerLeadFeed,
        and(
          eq(outerLeadFeed.owner, leadOwnerId(personRef(contextIdentityId))),
          eq(outerLeadFeed.revision, outerRecords.revision),
        ),
      )
      .where(
        and(
          eq(outerRecords.scopeKind, scope.kind),
          eq(outerRecords.scopeIdentityId, journalScopeIdentityId(scope)),
          eq(outerRecords.recordFamily, lendAskedKind.group),
          inArray(
            outerRecords.recordSchemaVersion,
            lendAskedKind.recordSchemaVersions,
          ),
          gte(outerLeadFeed.at, since),
        ),
      )
      .all()
    for (const row of rows) {
      const entry = yield* decodeStoredRecord(row.recordJson).pipe(
        Effect.flatMap((record) =>
          resolveJournalEntry({ record, revision: row.revision }, database),
        ),
        Effect.option,
      )
      if (Option.isNone(entry)) continue
      const asked = decodeAsked(entry.value.value)
      if (Option.isSome(asked) && asked.value.keeper.computerId === here)
        held.push({
          personId: contextIdentityId,
          entry: entry.value,
          asked: asked.value,
          receivedAt: startedAt,
        })
    }
  }
  return held
})

export const answerLendAsks = Effect.scoped(
  Effect.gen(function* () {
    const asks = yield* openLendAsks(yield* SqliteGatewayDatabase)
    const arriving = yield* PubSub.subscribe(asks)
    const held = yield* asksHeldHere.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "This computer could not read the requests to borrow a sign-in it keeps that arrived before it started; it answers those that arrive from now on.",
              { cause },
            ).pipe(Effect.as([])),
      ),
    )
    yield* Effect.forEach(held, answerLend, { discard: true })
    yield* Stream.fromSubscription(arriving).pipe(Stream.runForEach(answerLend))
  }),
)
