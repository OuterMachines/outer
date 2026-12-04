import { createHash, createPrivateKey } from "node:crypto"
import {
  type ContextIdentityRef,
  currentContextMembers,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  type FleetFactJsonValue,
  fleetOwnerFactScope,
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
import { and, eq, inArray, sql } from "drizzle-orm"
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
  openRecipientEnvelope,
  recipientKeyFingerprint,
  recipientPublicKeyFromSpki,
  sealRecipientEnvelope,
} from "#outer/crypto/recipient-sealed-envelope"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import {
  outerPluginAccountRemovals,
  outerPluginAccounts,
} from "#outer/database/identity-auth-schema"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { PersonMembers } from "#outer/fleet/person-members"
import { FleetSpaceCredentialRecipientKey } from "#outer/fleet/space-credential-recipient-key"
import {
  FleetCredentialCustodyError,
  personAccountRecordRef,
  publishFleetCredentialFact,
} from "#outer/fleet/space-credential-fact-admission"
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
import * as Crypto from "@outer/utils/crypto"

export class PersonAccountCustodyError extends Data.TaggedError(
  "PersonAccountCustodyError",
)<{
  readonly message: string
}> {}

type Held<A> = { readonly factId: string; readonly record: A }
type Grant = Held<FleetPersonAccountGrant>

const SEAL_DOMAIN = new TextEncoder().encode(PERSON_ACCOUNT_SEAL_DOMAIN)
const RESEAL_STEP_MILLIS = 30_000
const RECORD_VALUE = sql<string>`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value')`
const ENVELOPE_GRANT = sql<string>`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.header.grantFactId')`
const RECEIPT_GRANT = sql<string>`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.grantFactId')`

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

function chainHeads(grants: ReadonlyArray<Grant>) {
  const byFactId = new Map(grants.map((grant) => [grant.factId, grant]))
  const valid = (tip: Grant) => {
    let entry: Grant | undefined = tip
    let steps = 0
    while (entry !== undefined && steps <= grants.length) {
      if (
        entry.record.accountId !== tip.record.accountId ||
        !same(entry.record.owner, tip.record.owner) ||
        entry.record.revocationGeneration !==
          tip.record.revocationGeneration - steps
      )
        return false
      if (entry.record.previousFactId === null)
        return entry.record.revocationGeneration === 1
      const previous: Grant | undefined = byFactId.get(
        entry.record.previousFactId,
      )
      if (previous?.record.status === "revoked") return false
      entry = previous
      steps += 1
    }
    return false
  }
  const heads = new Map<string, Grant>()
  for (const grant of grants) {
    if (!valid(grant)) continue
    const known = heads.get(grant.record.accountId)
    const better =
      known === undefined ||
      grant.record.revocationGeneration > known.record.revocationGeneration ||
      (grant.record.revocationGeneration ===
        known.record.revocationGeneration &&
        ((grant.record.status === "revoked" &&
          known.record.status !== "revoked") ||
          (grant.record.status === known.record.status &&
            (grant.record.issuedAt > known.record.issuedAt ||
              (grant.record.issuedAt === known.record.issuedAt &&
                grant.factId < known.factId)))))
    if (better) heads.set(grant.record.accountId, grant)
  }
  return heads
}

const makePersonAccountCustody = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const keys = yield* FleetSpaceCredentialRecipientKey
  const local = yield* LocalComputerIdentity
  const computerKey = yield* ComputerKeyService
  const verifier = yield* FleetEd25519Verifier
  const authors = yield* CertifiedComputerAuthorLifecycle
  const owners = yield* FleetOwnerPublicAuthority
  const members = yield* PersonMembers
  const pairings = yield* OuterComputerPairingRepository
  const crypto = yield* Crypto.Crypto
  const turn = yield* Semaphore.make(1)
  const sealedAccess = new Map<string, string | null>()
  const resealSeen = new Map<string, number>()
  const warned = new Set<string>()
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
  const publish = (input: Parameters<typeof publishFleetCredentialFact>[0]) =>
    publishFleetCredentialFact(input).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.provideService(FleetFactRepository, facts),
      Effect.provideService(FleetOwnerPublicAuthority, owners),
      Effect.provideService(LocalComputerIdentity, local),
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.provideService(CertifiedComputerAuthorLifecycle, authors),
      Effect.provideService(Crypto.Crypto, crypto),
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
        const recipient: FleetCredentialRecipientRef = {
          computer: entry.record.computer,
          keyFactId: entry.factId,
          keyFingerprint: entry.record.fingerprint,
          keyGeneration: entry.record.generation,
          certificateFrontierId: entry.record.certificateFrontierId,
          certificateFingerprint: entry.record.certificateFingerprint,
          certificateGeneration: entry.record.certificateGeneration,
        }
        if (
          Option.isSome(
            yield* keys.resolve(owner, recipient).pipe(Effect.option),
          )
        )
          recipients.push(recipient)
      }
      const current = new Set(computerIds)
      const ended = new Set(
        view.standings.flatMap((standing) =>
          standing.member.kind === "computer" &&
          standing.until !== null &&
          !current.has(standing.member.computerId)
            ? [standing.member.computerId]
            : [],
        ),
      )
      return { recipients, ended }
    })

  const recipientsFor = (
    known: Effect.Success<ReturnType<typeof recipientsOf>>,
    head: Grant | undefined,
  ) => {
    const byComputer = new Map(
      (head?.record.recipients ?? [])
        .filter((recipient) => !known.ended.has(recipient.computer.computerId))
        .map((recipient) => [recipient.computer.computerId, recipient]),
    )
    for (const recipient of known.recipients)
      byComputer.set(recipient.computer.computerId, recipient)
    return [...byComputer.values()].toSorted((left, right) =>
      left.computer.computerId < right.computer.computerId ? -1 : 1,
    )
  }

  const readHeads = (personId: string) =>
    Effect.gen(function* () {
      const scoped = and(
        eq(outerFleetFacts.scopeKind, "context"),
        eq(outerFleetFacts.scopeIdentityId, personId),
        eq(outerFleetFacts.recordFamily, "fleet_trust"),
      )
      const grants = (yield* database.db
        .select({ factId: outerFleetFacts.factId, value: RECORD_VALUE })
        .from(outerFleetFacts)
        .where(
          and(
            scoped,
            eq(
              outerFleetFacts.recordSchemaVersion,
              PERSON_ACCOUNT_GRANT_VERSION,
            ),
          ),
        )
        .all()).flatMap((row) =>
        Option.match(decodeRecord(row.value), {
          onNone: () => [],
          onSome: (record) =>
            "schemaVersion" in record &&
            record.schemaVersion === PERSON_ACCOUNT_GRANT_VERSION &&
            record.owner.contextIdentityId === personId
              ? [{ factId: row.factId, record }]
              : [],
        }),
      )
      const heads = chainHeads(grants)
      const headIds = [...heads.values()].map((head) => head.factId)
      if (headIds.length === 0)
        return {
          heads,
          envelopes: new Array<Held<FleetPersonAccountEnvelope>>(),
          receipts: new Array<Held<FleetPersonAccountReceipt>>(),
        }
      const envelopes = (yield* database.db
        .select({ factId: outerFleetFacts.factId, value: RECORD_VALUE })
        .from(outerFleetFacts)
        .where(
          and(
            scoped,
            eq(
              outerFleetFacts.recordSchemaVersion,
              PERSON_ACCOUNT_ENVELOPE_VERSION,
            ),
            inArray(ENVELOPE_GRANT, headIds),
          ),
        )
        .all()).flatMap((row) =>
        Option.match(decodeRecord(row.value), {
          onNone: () => [],
          onSome: (record) =>
            "header" in record ? [{ factId: row.factId, record }] : [],
        }),
      )
      const receipts = (yield* database.db
        .select({ factId: outerFleetFacts.factId, value: RECORD_VALUE })
        .from(outerFleetFacts)
        .where(
          and(
            scoped,
            eq(
              outerFleetFacts.recordSchemaVersion,
              PERSON_ACCOUNT_RECEIPT_VERSION,
            ),
            inArray(RECEIPT_GRANT, headIds),
          ),
        )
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

  const certificateExpiry = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const certified = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: owner,
        computer,
      })
      return { computer, certified }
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
        suite: "X25519-HKDF-SHA256-AES-256-GCM.v1" as const,
        issuedAt: yield* now,
        expiresAt: input.grant.record.expiresAt,
      }
      const plaintext = new TextEncoder().encode(input.plaintext)
      const sealed = yield* sealRecipientEnvelope({
        destinationPublicKey: yield* recipientPublicKeyFromSpki(
          key.publicKeySpkiBase64Url,
        ),
        plaintext,
        keyDerivationInfo: SEAL_DOMAIN,
        authenticatedData: (parameters) => bytes({ header, parameters }),
      }).pipe(Effect.ensuring(Effect.sync(() => plaintext.fill(0))))
      const record = yield* Schema.decodeUnknownEffect(
        FleetPersonAccountEnvelopeSchema,
      )({ header, ...sealed })
      const published = yield* publish({
        owner: input.owner,
        scope: fleetOwnerFactScope(input.owner),
        family: "fleet_trust",
        version: PERSON_ACCOUNT_ENVELOPE_VERSION,
        recordRef: personAccountRecordRef(input.grant.record.accountId),
        record,
        parents: [input.grant.factId, input.recipient.keyFactId],
      })
      return published.envelope.factId
    })

  const publishReceipt = (input: {
    readonly owner: ContextIdentityRef
    readonly grant: Grant
    readonly installedEnvelopeFactId: string | null
  }) =>
    Effect.gen(function* () {
      const { computer, certified } = yield* certificateExpiry(input.owner)
      const record = yield* Schema.decodeUnknownEffect(
        FleetPersonAccountReceiptSchema,
      )({
        schemaVersion: PERSON_ACCOUNT_RECEIPT_VERSION,
        owner: input.owner,
        accountId: input.grant.record.accountId,
        accountVersion: input.grant.record.accountVersion,
        revocationGeneration: input.grant.record.revocationGeneration,
        grantFactId: input.grant.factId,
        issuer: computer,
        installedEnvelopeFactId: input.installedEnvelopeFactId,
        issuedAt: yield* now,
        expiresAt: certified.identity.expiresAt,
      })
      yield* publish({
        owner: input.owner,
        scope: fleetOwnerFactScope(input.owner),
        family: "fleet_trust",
        version: PERSON_ACCOUNT_RECEIPT_VERSION,
        recordRef: personAccountRecordRef(input.grant.record.accountId),
        record,
        parents: [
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
      const { computer, certified } = yield* certificateExpiry(input.owner)
      const recipients = input.account === null ? [] : input.recipients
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
        issuer: computer,
        issuerCertificateFingerprint: certified.identity.signingKeyFingerprint,
        recipients,
        issuedAt: yield* now,
        expiresAt: certified.identity.expiresAt,
      })
      const published = yield* publish({
        owner: input.owner,
        scope: fleetOwnerFactScope(input.owner),
        family: "fleet_trust",
        version: PERSON_ACCOUNT_GRANT_VERSION,
        recordRef: personAccountRecordRef(input.accountId),
        record,
        parents: [
          ...recipients.map((recipient) => recipient.keyFactId),
          ...(input.head === undefined ? [] : [input.head.factId]),
        ],
      })
      const grant: Grant = { factId: published.envelope.factId, record }
      if (input.account === null) {
        yield* publishReceipt({
          owner: input.owner,
          grant,
          installedEnvelopeFactId: null,
        })
        return grant
      }
      const plaintext = yield* encodeAccount(input.account)
      let ownEnvelope: string | null = null
      for (const recipient of recipients) {
        const factId = yield* sealFor({
          owner: input.owner,
          grant,
          recipient,
          plaintext,
        })
        if (recipient.computer.computerId === computer.computerId)
          ownEnvelope = factId
      }
      sealedAccess.set(grant.factId, accessDigest(input.account))
      yield* publishReceipt({
        owner: input.owner,
        grant,
        installedEnvelopeFactId: ownEnvelope,
      })
      return grant
    })

  const openSealed = (envelope: FleetPersonAccountEnvelope) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      if (envelope.header.recipient.computer.computerId !== computer.computerId)
        return yield* refused("The envelope is sealed to another computer.")
      const material = yield* computerKey.recipientKeyPair()
      const key = yield* Effect.try(() =>
        createPrivateKey({
          key: Buffer.from(material.privateKeyPkcs8Base64Url, "base64url"),
          format: "der",
          type: "pkcs8",
        }),
      )
      if (
        (yield* recipientKeyFingerprint(key)) !==
        envelope.header.recipient.keyFingerprint
      )
        return yield* refused(
          "The envelope is sealed to a key this computer no longer holds.",
        )
      const opened = yield* openRecipientEnvelope({
        destinationPrivateKey: key,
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
      sealedAccess.set(head.factId, digest)
      return digest
    })

  const holders = (
    state: Effect.Success<ReturnType<typeof readHeads>>,
    head: Grant,
    within: ReadonlySet<string>,
  ) =>
    [
      ...new Set([
        head.record.issuer.computerId,
        ...state.receipts.flatMap((receipt) =>
          receipt.record.grantFactId === head.factId &&
          receipt.record.installedEnvelopeFactId !== null
            ? [receipt.record.issuer.computerId]
            : [],
        ),
      ]),
    ]
      .filter((computerId) => within.has(computerId))
      .toSorted()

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
      const { certified } = yield* certificateExpiry(owner)
      let published = 0
      for (const row of rows) {
        const head = state.heads.get(row.accountId)
        if (head?.record.status === "revoked") continue
        if (head !== undefined && row.version < head.record.accountVersion)
          continue
        const recipients = recipientsFor(known, head)
        const changed =
          head === undefined || row.version > head.record.accountVersion
        const stale =
          head !== undefined &&
          !changed &&
          (!same(head.record.recipients, recipients) ||
            (at >= midpoint(head.record.issuedAt, head.record.expiresAt) &&
              certified.identity.expiresAt > head.record.expiresAt))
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
      .selectDistinct({ personId: outerFleetFacts.scopeIdentityId })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, "context"),
          eq(outerFleetFacts.recordFamily, "fleet_trust"),
          eq(outerFleetFacts.recordSchemaVersion, PERSON_ACCOUNT_GRANT_VERSION),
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
