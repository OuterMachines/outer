import {
  type PluginAccountResult,
  PluginAccountLendCommandSchema,
  PluginAccountResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Schema, type Types } from "effect"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import { sha256Hex } from "#outer/crypto/hash"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import {
  LEND_KEY_DERIVATION_INFO,
  LentAccessSchema,
} from "#outer/plugins/account-borrow"
import {
  addressedByPersonComputer,
  sealForComputer,
} from "#outer/plugins/account-sealing"
import { OuterUsersRepository } from "#outer/users/repository"

const decodeLendCommand = Schema.decodeUnknownEffect(
  PluginAccountLendCommandSchema,
  { onExcessProperty: "error" },
)

function answer(result: PluginAccountResult) {
  return asCommandPayload(PluginAccountResultSchema, result).pipe(
    Effect.map((encoded) => ({ result: encoded })),
  )
}

export function receiveLend(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeLendCommand(input.command.payload)
    const personId = payload.person.contextIdentityId
    const pair = yield* addressedByPersonComputer(input, payload)
    if (pair === undefined)
      return yield* answer({
        kind: "refused",
        code: "authority",
        version: 0,
        message:
          "A sign-in is lent only to the computers of the person who signed in.",
      })
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerPluginAccounts)
      .where(
        and(
          eq(outerPluginAccounts.personId, personId),
          eq(outerPluginAccounts.accountId, payload.accountId),
        ),
      )
      .get()
      .pipe(Effect.orDie)
    if (
      row === undefined ||
      row.custody !== "computer" ||
      row.providerId === null
    )
      return yield* answer({
        kind: "refused",
        code: "not_kept",
        version: row?.version ?? 0,
        message:
          row === undefined
            ? "That account was removed from this computer."
            : "This computer does not keep that sign-in.",
      })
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
      payload.rejected !== null &&
      before?.type === "oauth" &&
      (yield* sha256Hex([before.access])) === payload.rejected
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
      return yield* answer({
        kind: "refused",
        code: "unavailable",
        version: row.version,
        message:
          freshened._tag === "Failure"
            ? freshened.failure.message
            : "This computer holds no sign-in to lend for that account.",
      })
    const access: Types.Mutable<typeof LentAccessSchema.Type> = {
      access: credential.access,
    }
    if (credential.expires !== undefined) access.expires = credential.expires
    if (credential.accountId !== undefined)
      access.accountId = credential.accountId
    if (credential.enterpriseUrl !== undefined)
      access.enterpriseUrl = credential.enterpriseUrl
    const lent = yield* Schema.encodeEffect(
      Schema.fromJsonString(LentAccessSchema),
    )(access)
    return yield* answer({
      kind: "lent",
      version: row.version,
      sealed: yield* sealForComputer({
        recipientKeySpki: pair.peerRecipientKey,
        recipient: input.sourceComputer.computerId,
        commandId: payload.commandId,
        person: payload.person,
        accountId: row.accountId,
        info: LEND_KEY_DERIVATION_INFO,
        plaintext: lent,
      }),
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "This computer could not lend the person's sign-in yet.",
            cause,
          }),
    ),
  )
}
