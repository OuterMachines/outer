import {
  type ContextIdentityRef,
  currentComputerMember,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { fleetOwnerFactScope } from "@outer/gate/contracts/fleet-fact"
import type {
  RecipientEnvelopeCiphertext,
  RecipientEnvelopeParameters,
} from "@outer/gate/contracts/recipient-envelope"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option } from "effect"
import {
  openForRecipient,
  sealForRecipient,
} from "#outer/crypto/recipient-sealed-envelope"
import { PersonMembers } from "#outer/fleet/person-members"
import { resolveJournalEntry } from "#outer/journal/content"
import type { JournalEntry } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import type { TypedJournalKind } from "#outer/journal/registry"

export class PluginAccountCopyError extends Data.TaggedError(
  "PluginAccountCopyError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const LEND_SEAL_INFO = new TextEncoder().encode("outer.plugin-account-lend.v2")

export function accountComputers(personId: string) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    const view = yield* (yield* PersonMembers).view(personRef(personId)).pipe(
      Effect.mapError(
        (cause) =>
          new PluginAccountCopyError({
            message: "The person's members could not be read on this computer.",
            cause,
          }),
      ),
    )
    return (yield* (yield* OuterComputerPairingRepository).listActivePairedComputers(
      {
        personId,
      },
    )).filter(
      (pair) =>
        pair.peer.computerId !== local.computerId &&
        currentComputerMember(view, pair.peer.computerId)?.key.keyId ===
          pair.peerKey.keyId,
    )
  })
}

function binding(input: {
  readonly askId: string
  readonly person: ContextIdentityRef
  readonly borrower: string
  readonly accountId: string
  readonly parameters: RecipientEnvelopeParameters
}) {
  return new TextEncoder().encode(
    canonicalJson({
      schema: "outer.plugin-account-lend.v2",
      askId: input.askId,
      person: input.person.contextIdentityId,
      borrower: input.borrower,
      accountId: input.accountId,
      parameters: input.parameters,
    }),
  )
}

export function sealLentAccess(input: {
  readonly recipientKey: string
  readonly askId: string
  readonly person: ContextIdentityRef
  readonly borrower: string
  readonly accountId: string
  readonly plaintext: string
}) {
  const plaintext = new TextEncoder().encode(input.plaintext)
  return sealForRecipient({
    recipientKey: input.recipientKey,
    plaintext,
    keyDerivationInfo: LEND_SEAL_INFO,
    authenticatedData: (parameters) => binding({ ...input, parameters }),
  }).pipe(Effect.ensuring(Effect.sync(() => plaintext.fill(0))))
}

export function openLentAccess(input: {
  readonly askId: string
  readonly person: ContextIdentityRef
  readonly accountId: string
  readonly parameters: RecipientEnvelopeParameters
  readonly ciphertext: RecipientEnvelopeCiphertext
}) {
  return Effect.gen(function* () {
    const local = yield* (yield* LocalComputerIdentity).current()
    const recipient = yield* (yield* ComputerKeyService).recipientKeyPair()
    const opened = yield* openForRecipient({
      privateKey: recipient.privateKey,
      parameters: input.parameters,
      ciphertext: input.ciphertext,
      keyDerivationInfo: LEND_SEAL_INFO,
      authenticatedData: binding({ ...input, borrower: local.computerId }),
    })
    const text = new TextDecoder().decode(opened)
    opened.fill(0)
    return text
  })
}

export function commitLendRecord<Value>(input: {
  readonly kind: TypedJournalKind<Value>
  readonly person: ContextIdentityRef
  readonly subject: string
  readonly idempotencyKey: string
  readonly value: Value
}) {
  return Effect.gen(function* () {
    const encoded = yield* input.kind.encode(input.value)
    yield* (yield* Journal).commit({
      owner: input.person,
      kind: input.kind.kind,
      subject: input.subject,
      idempotencyKey: input.idempotencyKey,
      input: encoded,
      author: { kind: "runtime", for: input.person },
      decide: Effect.succeed([
        {
          kind: input.kind,
          value: encoded,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

export function lendRecordsOf(input: {
  readonly person: ContextIdentityRef
  readonly askId: string
  readonly kind: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* readJournalSubjectRecords({
      database,
      scope: fleetOwnerFactScope(input.person),
      groups: ["fleet_trust"],
      subject: input.askId,
    })
    const found: Array<JournalEntry> = []
    for (const row of rows) {
      const entry = yield* decodeStoredRecord(row.recordJson).pipe(
        Effect.flatMap((record) =>
          resolveJournalEntry({ record, revision: row.revision }, database),
        ),
        Effect.option,
      )
      if (Option.isSome(entry) && entry.value.kind === input.kind)
        found.push(entry.value)
    }
    return found
  })
}
