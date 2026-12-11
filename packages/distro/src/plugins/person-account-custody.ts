import { createHash } from "node:crypto"
import {
  type ContextIdentityRef,
  currentContextMembers,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  type FleetFactJsonValue,
} from "@outer/gate/contracts/fleet-fact"
import {
  type FleetCredentialRecipientRef,
  type FleetPersonAccountEnvelope,
  FleetPersonAccountEnvelopeSchema,
  type FleetPersonAccountGrant,
  FleetPersonAccountGrantSchema,
  type FleetPersonAccountReceipt,
  FleetPersonAccountReceiptSchema,
  FleetPersonAccountRecordSchema,
  PERSON_ACCOUNT_ENVELOPE_VERSION,
  PERSON_ACCOUNT_GRANT_VERSION,
  PERSON_ACCOUNT_RECEIPT_VERSION,
  PERSON_ACCOUNT_SEAL_DOMAIN,
} from "@outer/gate/contracts/fleet-space-credential-custody"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, asc, eq, inArray, sql } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Semaphore,
} from "effect"
import {
  openForRecipient,
  recipientKeyFingerprint,
  sealForRecipient,
} from "#outer/crypto/recipient-sealed-envelope"
import { RECIPIENT_SEAL_SUITE } from "@outer/gate/contracts/recipient-envelope"
import {
  outerPluginAccountRemovals,
  outerPluginAccounts,
} from "#outer/database/identity-auth-schema"
import { PersonMembers } from "#outer/fleet/person-members"
import {
  credentialChain,
  FleetSpaceCredentialRecipientKey,
  recipientRefOf,
} from "#outer/fleet/space-credential-recipient-key"
import {
  commitCredentialRecord,
  type CredentialRecordCommit,
  credentialSigningKey,
  custodyExpiresAt,
  FleetCredentialCustodyError,
  personAccountEnvelopeKind,
  personAccountGrantKind,
  personAccountReceiptKind,
  personAccountRecordRef,
} from "#outer/fleet/space-credential-fact-admission"
import { Journal } from "#outer/journal/journal-service"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  type CustodyAccount,
  CustodyAccountSchema,
  custodyAccountOf,
  installAccountHere,
  removeAccountHere,
  sharedAccountRow,
  warmLentAccount,
} from "#outer/plugins/account-copies"
import { noteAccountTakenHere } from "#outer/plugins/account-changes"
import { modelAccountsMoved } from "#outer/users/model-accounts-changed"

export class PersonAccountCustodyError extends Data.TaggedError(
  "PersonAccountCustodyError",
)<{
  readonly message: string
}> {}

type Held<A> = { readonly factId: string; readonly record: A }
type Grant = Held<FleetPersonAccountGrant>

const SEAL_DOMAIN = new TextEncoder().encode(PERSON_ACCOUNT_SEAL_DOMAIN)
const RESEAL_STEP_MILLIS = 30_000
const GRANT_READ_BATCH = 500
const valueAt = (path: `$.${string}`) =>
  recordJsonValue(outerRecords.recordJson, recordEntryValuePath(path))
const RECORD_VALUE = sql<string>`json_extract(${outerRecords.recordJson}, '$.body.value.value')`
const ENVELOPE_GRANT = valueAt("$.header.grantFactId")
const RECEIPT_GRANT = valueAt("$.grantFactId")

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(FleetPersonAccountRecordSchema),
  { onExcessProperty: "error" },
)
const decodeAccount = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CustodyAccountSchema),
  { onExcessProperty: "error" },
)
const encodeAccount = Schema.encodeEffect(
  Schema.fromJsonString(CustodyAccountSchema),
)

const refused = (message: string) => new PersonAccountCustodyError({ message })
const same = (left: FleetFactJsonValue, right: FleetFactJsonValue) =>
  canonicalJson(left) === canonicalJson(right)
const bytes = (value: FleetFactJsonValue) =>
  new TextEncoder().encode(canonicalJson(value))
const midpoint = (issuedAt: string, expiresAt: string) =>
  new Date((Date.parse(issuedAt) + Date.parse(expiresAt)) / 2).toISOString()
const accessDigest = (account: CustodyAccount) =>
  account.lentAccess === null
    ? null
    : `sha256:${createHash("sha256").update(account.lentAccess.access).digest("hex")}`

function sealedTo(
  envelopes: ReadonlyArray<Held<FleetPersonAccountEnvelope>>,
  grant: Grant,
  recipient: FleetCredentialRecipientRef,
) {
  return envelopes.find(
    (envelope) =>
      envelope.record.header.grantFactId === grant.factId &&
      same(envelope.record.header.recipient, recipient),
  )
}

function chainHeads(grants: ReadonlyArray<Grant>) {
  const byAccount = new Map<string, Array<Grant>>()
  for (const grant of grants) {
    const held = byAccount.get(grant.record.accountId) ?? []
    held.push(grant)
    byAccount.set(grant.record.accountId, held)
  }
  const heads = new Map<string, Grant>()
  for (const [accountId, held] of byAccount) {
    const head = credentialChain({
      entries: held,
      generationOf: (grant) => grant.record.revocationGeneration,
      follows: (grant, previous) =>
        previous.record.status !== "revoked" &&
        same(grant.record.owner, previous.record.owner),
    }).at(-1)
    if (head !== undefined) heads.set(accountId, head)
  }
  return heads
}

const makePersonAccountCustody = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const keys = yield* FleetSpaceCredentialRecipientKey
  const local = yield* LocalComputerIdentity
  const computerKey = yield* ComputerKeyService
  const verifier = yield* FleetEd25519Verifier
  const journal = yield* Journal
  const members = yield* PersonMembers
  const pairings = yield* OuterComputerPairingRepository
  const turn = yield* Semaphore.make(1)
  const sealedAccess = new Map<string, string | null>()
  const resealSeen = new Map<string, number>()
  const decodedGrants = new Map<string, Map<string, Grant | null>>()
  const warned = new Set<string>()
  const leftOut = new Set<string>()
  const warnOnce =
    (key: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tap(() => Effect.sync(() => warned.delete(key))),
        Effect.mapError((cause) =>
          cause instanceof PersonAccountCustodyError ||
          cause instanceof FleetCredentialCustodyError
            ? cause.message
            : Predicate.hasProperty(cause, "_tag") &&
                Predicate.isString(cause._tag)
              ? cause._tag
              : "custody_unavailable",
        ),
        Effect.catch((reason) =>
          Effect.gen(function* () {
            if (!warned.has(key)) {
              if (warned.size > 1024) warned.clear()
              warned.add(key)
              yield* Effect.logWarning(
                "This computer could not seal or take one of the person's accounts yet; the next round tries again.",
                { step: key, reason },
              )
            }
            return false as const
          }),
        ),
      )
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((at) => new Date(at).toISOString()),
  )
  const commit = <Value>(input: CredentialRecordCommit<Value>) =>
    commitCredentialRecord(input).pipe(
      Effect.provideService(Journal, journal),
      Effect.provideService(FleetEd25519Verifier, verifier),
    )

  const recipientsOf = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      const view = yield* members.view(owner)
      const computerIds = [
        ...new Set(
          currentContextMembers(view).flatMap((standing) =>
            standing.member.kind === "computer"
              ? [standing.member.computerId]
              : [],
          ),
        ),
      ].toSorted()
      const recipients: Array<FleetCredentialRecipientRef> = []
      for (const computerId of computerIds) {
        const entry = yield* keys
          .current(owner, computerId)
          .pipe(Effect.orElseSucceed(() => null))
        if (entry === null || entry.record.status !== "active") continue
        const recipient = recipientRefOf(entry)
        if (
          Option.isSome(
            yield* keys.resolve(owner, recipient).pipe(Effect.option),
          )
        )
          recipients.push(recipient)
      }
      const resolved = new Set(
        recipients.map((recipient) => recipient.computer.computerId),
      )
      const unresolved = new Set(
        computerIds.filter((computerId) => !resolved.has(computerId)),
      )
      return { recipients, unresolved }
    })

  const namedNow = (
    known: Effect.Success<ReturnType<typeof recipientsOf>>,
    head: Grant,
  ) =>
    head.record.recipients.filter(
      (recipient) => !known.unresolved.has(recipient.computer.computerId),
    )

  const currentFor = (
    known: Effect.Success<ReturnType<typeof recipientsOf>>,
    head: Grant,
  ) => same(namedNow(known, head), known.recipients)

  const noteLeftOut = (input: {
    readonly personId: string
    readonly accountId: string
    readonly named: ReadonlyArray<FleetCredentialRecipientRef>
    readonly unresolved: ReadonlySet<string>
  }) =>
    Effect.gen(function* () {
      for (const recipient of input.named)
        leftOut.delete(`${input.accountId}:${recipient.computer.computerId}`)
      const fresh = [...input.unresolved].filter(
        (computerId) => !leftOut.has(`${input.accountId}:${computerId}`),
      )
      if (fresh.length === 0) return
      const names = new Map(
        (yield* pairings.listActivePairedComputers({
          personId: input.personId,
        })).map((pair) => [pair.peer.computerId, pair.peer.displayName]),
      )
      for (const computerId of fresh) {
        if (leftOut.size > 1024) leftOut.clear()
        leftOut.add(`${input.accountId}:${computerId}`)
        yield* Effect.logInfo(
          "One of the person's accounts was sealed to their other computers without one of them, whose key has not reached this computer yet; that computer gets the account once its key arrives.",
          {
            accountId: input.accountId,
            computer: names.get(computerId) ?? computerId,
            computerId,
          },
        )
      }
    })

  const readHeads = (personId: string) =>
    Effect.gen(function* () {
      const scoped = and(
        eq(outerRecords.scopeKind, "context"),
        eq(outerRecords.scopeIdentityId, personId),
        eq(outerRecords.recordFamily, personAccountGrantKind.group),
        recordTakesEffect,
      )
      const grantScope = and(
        scoped,
        eq(
          outerRecords.recordSchemaVersion,
          personAccountGrantKind.recordSchemaVersion,
        ),
      )
      const factIds = (yield* database.db
        .select({ factId: outerRecords.recordId })
        .from(outerRecords)
        .where(grantScope)
        .orderBy(asc(outerRecords.position))
        .all()).map((row) => row.factId)
      const known =
        decodedGrants.get(personId) ?? new Map<string, Grant | null>()
      const unread = factIds.filter((factId) => !known.has(factId))
      for (let start = 0; start < unread.length; start += GRANT_READ_BATCH)
        for (const row of yield* database.db
          .select({ factId: outerRecords.recordId, value: RECORD_VALUE })
          .from(outerRecords)
          .where(
            and(
              grantScope,
              inArray(
                outerRecords.recordId,
                unread.slice(start, start + GRANT_READ_BATCH),
              ),
            ),
          )
          .all())
          known.set(
            row.factId,
            Option.match(decodeRecord(row.value), {
              onNone: () => null,
              onSome: (record) =>
                "schemaVersion" in record &&
                record.schemaVersion === PERSON_ACCOUNT_GRANT_VERSION &&
                record.owner.contextIdentityId === personId
                  ? { factId: row.factId, record }
                  : null,
            }),
          )
      const current = new Map<string, Grant | null>()
      const grants: Array<Grant> = []
      for (const factId of factIds) {
        const grant = known.get(factId)
        if (grant === undefined) continue
        current.set(factId, grant)
        if (grant !== null) grants.push(grant)
      }
      decodedGrants.set(personId, current)
      const heads = chainHeads(grants)
      const headIds = [...heads.values()].map((head) => head.factId)
      if (headIds.length === 0)
        return {
          heads,
          envelopes: new Array<Held<FleetPersonAccountEnvelope>>(),
          receipts: new Array<Held<FleetPersonAccountReceipt>>(),
        }
      const envelopes = (yield* database.db
        .select({ factId: outerRecords.recordId, value: RECORD_VALUE })
        .from(outerRecords)
        .where(
          and(
            scoped,
            eq(
              outerRecords.recordSchemaVersion,
              personAccountEnvelopeKind.recordSchemaVersion,
            ),
            inArray(ENVELOPE_GRANT, headIds),
          ),
        )
        .orderBy(asc(outerRecords.position))
        .all()).flatMap((row) =>
        Option.match(decodeRecord(row.value), {
          onNone: () => [],
          onSome: (record) =>
            "header" in record ? [{ factId: row.factId, record }] : [],
        }),
      )
      const receipts = (yield* database.db
        .select({ factId: outerRecords.recordId, value: RECORD_VALUE })
        .from(outerRecords)
        .where(
          and(
            scoped,
            eq(
              outerRecords.recordSchemaVersion,
              personAccountReceiptKind.recordSchemaVersion,
            ),
            inArray(RECEIPT_GRANT, headIds),
          ),
        )
        .orderBy(asc(outerRecords.position))
        .all()).flatMap((row) =>
        Option.match(decodeRecord(row.value), {
          onNone: () => [],
          onSome: (record) =>
            "schemaVersion" in record &&
            record.schemaVersion === PERSON_ACCOUNT_RECEIPT_VERSION
              ? [{ factId: row.factId, record }]
              : [],
        }),
      )
      return { heads, envelopes, receipts }
    })

  const issuedNow = Effect.gen(function* () {
    const computer = yield* local.current()
    const issuedAt = yield* now
    return { computer, issuedAt, expiresAt: custodyExpiresAt(issuedAt) }
  })

  const sealFor = (input: {
    readonly owner: ContextIdentityRef
    readonly grant: Grant
    readonly recipient: FleetCredentialRecipientRef
    readonly plaintext: string
  }) =>
    Effect.gen(function* () {
      const key = yield* keys.resolve(input.owner, input.recipient)
      const computer = yield* local.current()
      const header = {
        schemaVersion: PERSON_ACCOUNT_ENVELOPE_VERSION,
        owner: input.owner,
        accountId: input.grant.record.accountId,
        accountVersion: input.grant.record.accountVersion,
        revocationGeneration: input.grant.record.revocationGeneration,
        grantFactId: input.grant.factId,
        recipient: input.recipient,
        issuer: computer,
        suite: RECIPIENT_SEAL_SUITE,
        issuedAt: yield* now,
        expiresAt: input.grant.record.expiresAt,
      }
      const plaintext = new TextEncoder().encode(input.plaintext)
      const sealed = yield* sealForRecipient({
        recipientKey: key.publicKey,
        plaintext,
        keyDerivationInfo: SEAL_DOMAIN,
        authenticatedData: (parameters) => bytes({ header, parameters }),
      }).pipe(Effect.ensuring(Effect.sync(() => plaintext.fill(0))))
      const record = yield* Schema.decodeUnknownEffect(
        FleetPersonAccountEnvelopeSchema,
      )({ header, ...sealed })
      return yield* commit({
        kind: personAccountEnvelopeKind,
        owner: input.owner,
        subject: personAccountRecordRef(input.grant.record.accountId),
        value: record,
        causes: [input.grant.factId, input.recipient.keyFactId],
      })
    })

  const publishReceipt = (input: {
    readonly owner: ContextIdentityRef
    readonly grant: Grant
    readonly installedEnvelopeFactId: string | null
  }) =>
    Effect.gen(function* () {
      const issued = yield* issuedNow
      const record = yield* Schema.decodeUnknownEffect(
        FleetPersonAccountReceiptSchema,
      )({
        schemaVersion: PERSON_ACCOUNT_RECEIPT_VERSION,
        owner: input.owner,
        accountId: input.grant.record.accountId,
        accountVersion: input.grant.record.accountVersion,
        revocationGeneration: input.grant.record.revocationGeneration,
        grantFactId: input.grant.factId,
        issuer: issued.computer,
        installedEnvelopeFactId: input.installedEnvelopeFactId,
        issuedAt: issued.issuedAt,
        expiresAt: issued.expiresAt,
      })
      yield* commit({
        kind: personAccountReceiptKind,
        owner: input.owner,
        subject: personAccountRecordRef(input.grant.record.accountId),
        value: record,
        causes: [
          input.grant.factId,
          ...(input.installedEnvelopeFactId === null
            ? []
            : [input.installedEnvelopeFactId]),
        ],
      })
    })

  const publishGeneration = (input: {
    readonly owner: ContextIdentityRef
    readonly accountId: string
    readonly accountVersion: number
    readonly head: Grant | undefined
    readonly recipients: ReadonlyArray<FleetCredentialRecipientRef>
    readonly account: CustodyAccount | null
  }) =>
    Effect.gen(function* () {
      const issued = yield* issuedNow
      const signing = yield* credentialSigningKey.pipe(
        Effect.provideService(ComputerKeyService, computerKey),
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
      const recipients = input.account === null ? [] : input.recipients
      for (const recipient of recipients)
        yield* keys.resolve(input.owner, recipient)
      const record = yield* Schema.decodeUnknownEffect(
        FleetPersonAccountGrantSchema,
      )({
        schemaVersion: PERSON_ACCOUNT_GRANT_VERSION,
        owner: input.owner,
        accountId: input.accountId,
        accountVersion: input.accountVersion,
        revocationGeneration:
          (input.head?.record.revocationGeneration ?? 0) + 1,
        previousFactId: input.head?.factId ?? null,
        status: input.account === null ? "revoked" : "active",
        issuer: issued.computer,
        issuerCertificateFingerprint: signing.fingerprint,
        recipients,
        issuedAt: issued.issuedAt,
        expiresAt: issued.expiresAt,
      })
      const grant: Grant = {
        factId: yield* commit({
          kind: personAccountGrantKind,
          owner: input.owner,
          subject: personAccountRecordRef(input.accountId),
          value: record,
          causes: [
            ...recipients.map((recipient) => recipient.keyFactId),
            ...(input.head === undefined ? [] : [input.head.factId]),
          ],
        }),
        record,
      }
      if (input.account === null) {
        yield* publishReceipt({
          owner: input.owner,
          grant,
          installedEnvelopeFactId: null,
        })
        return grant
      }
      yield* sealGeneration({
        owner: input.owner,
        grant,
        account: input.account,
        recipients,
        sealed: [],
        receipted: false,
      })
      if (sealedAccess.size > 1024) sealedAccess.clear()
      sealedAccess.set(grant.factId, accessDigest(input.account))
      yield* Effect.logInfo(
        "One of the person's accounts was sealed for the computers there are now.",
        {
          code: "person_account_sealed",
          accountId: input.accountId,
          generation: record.revocationGeneration,
          recipients: recipients.map(
            (recipient) => recipient.computer.computerId,
          ),
        },
      )
      return grant
    })

  const sealGeneration = (input: {
    readonly owner: ContextIdentityRef
    readonly grant: Grant
    readonly account: CustodyAccount
    readonly recipients: ReadonlyArray<FleetCredentialRecipientRef>
    readonly sealed: ReadonlyArray<Held<FleetPersonAccountEnvelope>>
    readonly receipted: boolean
  }) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const plaintext = yield* encodeAccount(input.account)
      let ownEnvelope: string | null = null
      for (const recipient of input.recipients) {
        const factId =
          sealedTo(input.sealed, input.grant, recipient)?.factId ??
          (yield* sealFor({
            owner: input.owner,
            grant: input.grant,
            recipient,
            plaintext,
          }))
        if (recipient.computer.computerId === computer.computerId)
          ownEnvelope = factId
      }
      if (!input.receipted)
        yield* publishReceipt({
          owner: input.owner,
          grant: input.grant,
          installedEnvelopeFactId: ownEnvelope,
        })
    })

  const unfinishedHere = (input: {
    readonly state: Effect.Success<ReturnType<typeof readHeads>>
    readonly head: Grant | undefined
    readonly accountVersion: number
    readonly known: Effect.Success<ReturnType<typeof recipientsOf>>
    readonly computerId: string
  }) => {
    const head = input.head
    if (
      head === undefined ||
      head.record.status !== "active" ||
      head.record.issuer.computerId !== input.computerId ||
      head.record.accountVersion !== input.accountVersion ||
      !currentFor(input.known, head)
    )
      return undefined
    const receipted = input.state.receipts.some(
      (receipt) =>
        receipt.record.grantFactId === head.factId &&
        receipt.record.issuer.computerId === input.computerId,
    )
    const sealedToAll = input.known.recipients.every(
      (recipient) =>
        sealedTo(input.state.envelopes, head, recipient) !== undefined,
    )
    return receipted && sealedToAll ? undefined : { head, receipted }
  }

  const openSealed = (envelope: FleetPersonAccountEnvelope) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      if (envelope.header.recipient.computer.computerId !== computer.computerId)
        return yield* refused("The envelope is sealed to another computer.")
      const material = yield* computerKey.recipientKeyPair()
      if (
        (yield* recipientKeyFingerprint(material.publicKey)) !==
        envelope.header.recipient.keyFingerprint
      )
        return yield* refused(
          "The envelope is sealed to a key this computer no longer holds.",
        )
      const opened = yield* openForRecipient({
        privateKey: material.privateKey,
        parameters: envelope.parameters,
        ciphertext: envelope.ciphertext,
        keyDerivationInfo: SEAL_DOMAIN,
        authenticatedData: bytes({
          header: envelope.header,
          parameters: envelope.parameters,
        }),
      })
      const account = yield* decodeAccount(
        new TextDecoder().decode(opened),
      ).pipe(Effect.ensuring(Effect.sync(() => opened.fill(0))))
      if (
        account.accountId !== envelope.header.accountId ||
        account.version !== envelope.header.accountVersion
      )
        return yield* refused(
          "The sealed account is not the account its envelope names.",
        )
      return account
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof PersonAccountCustodyError
          ? cause
          : refused("This computer could not open the account sealed to it."),
      ),
    )

  const ownEnvelope = (
    state: Effect.Success<ReturnType<typeof readHeads>>,
    head: Grant,
    computerId: string,
  ) =>
    state.envelopes.find(
      (entry) =>
        entry.record.header.grantFactId === head.factId &&
        entry.record.header.recipient.computer.computerId === computerId &&
        head.record.recipients.some((recipient) =>
          same(recipient, entry.record.header.recipient),
        ),
    )

  const sealedDigest = (
    state: Effect.Success<ReturnType<typeof readHeads>>,
    head: Grant,
    computerId: string,
  ) =>
    Effect.gen(function* () {
      if (sealedAccess.has(head.factId))
        return sealedAccess.get(head.factId) ?? null
      const sealed = ownEnvelope(state, head, computerId)
      if (sealed === undefined) return undefined
      const opened = yield* openSealed(sealed.record).pipe(Effect.option)
      if (Option.isNone(opened)) return undefined
      const digest = accessDigest(opened.value)
      if (sealedAccess.size > 1024) sealedAccess.clear()
      sealedAccess.set(head.factId, digest)
      return digest
    })

  const holders = (
    state: Effect.Success<ReturnType<typeof readHeads>>,
    head: Grant,
    within: ReadonlySet<string>,
    keeper: string | null,
  ) =>
    [
      ...new Set([
        ...(keeper === null ? [] : [keeper]),
        head.record.issuer.computerId,
        ...state.receipts
          .flatMap((receipt) =>
            receipt.record.grantFactId === head.factId &&
            receipt.record.installedEnvelopeFactId !== null
              ? [receipt.record.issuer.computerId]
              : [],
          )
          .toSorted(),
      ]),
    ].filter((computerId) => within.has(computerId))

  const resealTurn = (input: {
    readonly head: Grant
    readonly rank: number
    readonly at: number
  }) => {
    if (input.rank < 0) return false
    if (resealSeen.size > 1024) resealSeen.clear()
    const seen = resealSeen.get(input.head.factId) ?? input.at
    resealSeen.set(input.head.factId, seen)
    return input.at - seen >= input.rank * RESEAL_STEP_MILLIS
  }

  const takeGeneration = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
    readonly state: Effect.Success<ReturnType<typeof readHeads>>
    readonly head: Grant
    readonly row: { readonly version: number } | undefined
    readonly removals: ReadonlyArray<{
      readonly accountId: string
      readonly version: number
    }>
    readonly computerId: string
  }) =>
    Effect.gen(function* () {
      const { head, personId, owner } = input
      const accountId = head.record.accountId
      if (head.record.status === "revoked") {
        const removed = yield* removeAccountHere({
          personId,
          accountId,
          version: head.record.accountVersion,
        })
        yield* publishReceipt({
          owner,
          grant: head,
          installedEnvelopeFactId: null,
        })
        return removed.moved
      }
      if (
        (input.row !== undefined &&
          input.row.version > head.record.accountVersion) ||
        input.removals.some(
          (removal) =>
            removal.accountId === accountId &&
            removal.version > head.record.accountVersion,
        )
      )
        return false
      const sealed = ownEnvelope(input.state, head, input.computerId)
      if (sealed === undefined) return false
      const account = yield* openSealed(sealed.record)
      const installed = yield* installAccountHere({
        personId,
        account,
        localComputerId: input.computerId,
        receivedFrom: head.record.issuer.computerId,
      })
      if (sealedAccess.size > 1024) sealedAccess.clear()
      sealedAccess.set(head.factId, accessDigest(account))
      if (installed.installed && account.lentBy !== null)
        yield* warmLentAccount({ personId, account })
      yield* publishReceipt({
        owner,
        grant: head,
        installedEnvelopeFactId: installed.installed ? sealed.factId : null,
      })
      if (installed.installed)
        yield* noteAccountTakenHere(database, { personId, accountId })
      return installed.moved
    })

  const convergePerson = (personId: string) =>
    Effect.gen(function* () {
      const owner = personRef(personId)
      const computer = yield* local.current()
      yield* keys.ensure(owner)
      const known = yield* recipientsOf(owner)
      if (
        !known.recipients.some(
          (recipient) => recipient.computer.computerId === computer.computerId,
        )
      )
        return 0
      const rows = (yield* database.db
        .select()
        .from(outerPluginAccounts)
        .where(eq(outerPluginAccounts.personId, personId))
        .all()).filter(sharedAccountRow)
      const removals = yield* database.db
        .select()
        .from(outerPluginAccountRemovals)
        .where(eq(outerPluginAccountRemovals.personId, personId))
        .all()
      let state = yield* readHeads(personId)
      const at = yield* now
      const atMillis = Date.parse(at)
      let published = 0
      for (const row of rows) {
        const head = state.heads.get(row.accountId)
        if (head?.record.status === "revoked") continue
        if (head !== undefined && row.version < head.record.accountVersion)
          continue
        const recipients = known.recipients
        const unfinished = unfinishedHere({
          state,
          head,
          accountVersion: row.version,
          known,
          computerId: computer.computerId,
        })
        if (unfinished !== undefined) {
          const account = yield* custodyAccountOf(row, computer.computerId)
          if (Option.isNone(account)) continue
          const finished = yield* sealGeneration({
            owner,
            grant: unfinished.head,
            account: account.value,
            recipients,
            sealed: state.envelopes,
            receipted: unfinished.receipted,
          }).pipe(
            Effect.as(true),
            warnOnce(`seal:${row.accountId}:${row.version}`),
          )
          if (finished) {
            published += 1
            yield* noteLeftOut({
              personId,
              accountId: row.accountId,
              named: recipients,
              unresolved: known.unresolved,
            })
          }
          continue
        }
        const changed =
          head === undefined || row.version > head.record.accountVersion
        const stale =
          head !== undefined &&
          !changed &&
          (!currentFor(known, head) ||
            at >= midpoint(head.record.issuedAt, head.record.expiresAt))
        const mayKeep =
          row.custody === "computer" &&
          (row.importSource !== null || row.credentialType === "oauth")
        if (!changed && !stale && !mayKeep) continue
        const account = yield* custodyAccountOf(row, computer.computerId)
        if (Option.isNone(account)) continue
        const lendsHere =
          row.custody === "computer" &&
          account.value.lentBy === computer.computerId
        const refreshed =
          head !== undefined &&
          !changed &&
          lendsHere &&
          (yield* sealedDigest(state, head, computer.computerId)) !==
            accessDigest(account.value)
        const due =
          head !== undefined &&
          stale &&
          (lendsHere ||
            resealTurn({
              head,
              rank: holders(
                state,
                head,
                new Set(
                  recipients.map((recipient) => recipient.computer.computerId),
                ),
                account.value.lentBy,
              ).indexOf(computer.computerId),
              at: atMillis,
            }))
        if (!changed && !refreshed && !due) continue
        const sealed = yield* publishGeneration({
          owner,
          accountId: row.accountId,
          accountVersion: row.version,
          head,
          recipients,
          account: account.value,
        }).pipe(
          Effect.as(true),
          warnOnce(`seal:${row.accountId}:${row.version}`),
        )
        if (!sealed) continue
        if (head !== undefined) resealSeen.delete(head.factId)
        published += 1
        yield* noteLeftOut({
          personId,
          accountId: row.accountId,
          named: recipients,
          unresolved: known.unresolved,
        })
      }
      for (const removal of removals) {
        const head = state.heads.get(removal.accountId)
        if (
          head === undefined ||
          head.record.status === "revoked" ||
          removal.version <= head.record.accountVersion
        )
          continue
        const revoked = yield* publishGeneration({
          owner,
          accountId: removal.accountId,
          accountVersion: removal.version,
          head,
          recipients: [],
          account: null,
        }).pipe(
          Effect.as(true),
          warnOnce(`revoke:${removal.accountId}:${removal.version}`),
        )
        if (revoked) published += 1
      }
      if (published > 0) state = yield* readHeads(personId)
      let moved = false
      for (const head of state.heads.values()) {
        if (
          state.receipts.some(
            (receipt) =>
              receipt.record.grantFactId === head.factId &&
              receipt.record.issuer.computerId === computer.computerId,
          )
        )
          continue
        const row = rows.find(
          (held) => held.accountId === head.record.accountId,
        )
        const took = yield* takeGeneration({
          personId,
          owner,
          state,
          head,
          row,
          removals,
          computerId: computer.computerId,
        }).pipe(warnOnce(`take:${head.factId}`))
        moved ||= took
      }
      if (moved)
        yield* modelAccountsMoved({
          personId,
          reason: "plugin_account_custody",
        })
      return published
    })

  const people = Effect.gen(function* () {
    const paired = (yield* pairings.listActivePairedComputers()).map(
      (pair) => pair.personId,
    )
    const sealed = (yield* database.db
      .selectDistinct({ personId: outerRecords.scopeIdentityId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "context"),
          eq(outerRecords.recordFamily, personAccountGrantKind.group),
          eq(
            outerRecords.recordSchemaVersion,
            personAccountGrantKind.recordSchemaVersion,
          ),
          recordTakesEffect,
        ),
      )
      .all()).map((row) => row.personId)
    return [...new Set([...paired, ...sealed])].toSorted()
  })

  return {
    converge: () =>
      turn.withPermits(1)(
        Effect.gen(function* () {
          let published = 0
          for (const personId of yield* people)
            published += yield* convergePerson(personId).pipe(
              warnOnce(`person:${personId}`),
              Effect.map((count) => (count === false ? 0 : count)),
            )
          return published
        }),
      ),
  }
})

export class PersonAccountCustody extends Context.Service<
  PersonAccountCustody,
  Effect.Success<typeof makePersonAccountCustody>
>()("@outer/distro/PersonAccountCustody") {}

export const personAccountCustodyLayer = Layer.effect(
  PersonAccountCustody,
  makePersonAccountCustody,
)
