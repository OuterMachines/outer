import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { CollectiveContextIdSchema } from "@outer/gate/contracts/collective-context"
import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  fleetOwnerRefId,
  type FleetOwnerRef,
  type FleetFactJsonValue,
} from "@outer/gate/contracts/fleet-fact"
import {
  SPACE_CREDENTIAL_GRANT_VERSION,
  SPACE_CREDENTIAL_ENVELOPE_VERSION,
  SPACE_CREDENTIAL_RECEIPT_VERSION,
  SPACE_CREDENTIAL_SEAL_DOMAIN,
  FleetSpaceCredentialRecordSchema,
  FleetSpaceCredentialGrantV2Schema,
  FleetSpaceCredentialEnvelopeV2Schema,
  FleetSpaceCredentialReceiptSchema,
  type FleetSpaceCredentialEnvelopeV2,
  type FleetSpaceCredentialGrantV2,
  type FleetSpaceCredentialReceipt,
} from "@outer/gate/contracts/fleet-space-credential"
import type { FleetCredentialRecipientRef } from "@outer/gate/contracts/fleet-space-credential-custody"
import { FLEET_SPACE_CREDENTIAL_POLICY_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-replication-law"
import {
  PasswordFieldValuesSchema,
  PasswordSecretSchema,
} from "@outer/gate/contracts/passwords"
import {
  RuntimeSecretStoreService,
  SecretStoreRefSchema,
} from "@outer/services/secret-store"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  Semaphore,
} from "effect"
import { and, eq, inArray, type SQL } from "drizzle-orm"
import {
  GatewayProviderAuthCredentialSchema,
  type GatewayProviderAuthCredential,
} from "#outer/gateway/http/types"
import { outerFleetSpaceCredentialInstallations } from "#outer/database/fleet-credential-custody-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { sealForRecipient } from "#outer/crypto/recipient-sealed-envelope"
import { RECIPIENT_SEAL_SUITE } from "@outer/gate/contracts/recipient-envelope"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { journalSpaceScope } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import { readJournalEntries } from "#outer/journal/record-reads"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import {
  credentialChain,
  FleetSpaceCredentialRecipientKey,
} from "#outer/fleet/space-credential-recipient-key"
import {
  commitCredentialRecord,
  credentialSigningKey,
  credentialStage,
  CUSTODY_POLICY_REVISION,
  custodyDigest,
  custodyExpiresAt,
  refuseFleetCredential,
  spaceCredentialEnvelopeKind,
  spaceCredentialGrantKind,
  spaceCredentialReceiptKind,
  spaceCredentialRecordRef,
  SPACE_CREDENTIAL_REF_PREFIX,
  type CredentialRecordCommit,
  type FleetCredentialCustodyError,
} from "#outer/fleet/space-credential-fact-admission"
import { noteSpaceCredentialChanged } from "#outer/plugins/account-changes"

const SPACE_CREDENTIAL_ATTEMPT_LIFETIME_MS = 300_000
const CREDENTIAL_CHECK_KEPT_MS = 1_000
const CREDENTIAL_CHECKS_KEPT = 256
const renewalDue = (grant: {
  readonly issuedAt: string
  readonly expiresAt: string
}) =>
  new Date(
    (Date.parse(grant.issuedAt) + Date.parse(grant.expiresAt)) / 2,
  ).toISOString()
const valueAt = (path: `$.${string}`) =>
  recordJsonValue(outerRecords.recordJson, recordEntryValuePath(path))
const SUBJECT_FIELD = {
  name: valueAt("$.subject.name"),
  username: valueAt("$.subject.username"),
} as const
export type SpaceCredentialSubjectField = keyof typeof SUBJECT_FIELD
const GRANT_STATUS = valueAt("$.status").mapWith(String)
const GRANT_GENERATION = valueAt("$.revocationGeneration").mapWith(Number)

const activeAtNewestGeneration = (
  rows: ReadonlyArray<{
    readonly recordRef: string
    readonly status: string
    readonly generation: number
  }>,
) => {
  const newest = new Map<string, { generation: number; active: boolean }>()
  for (const row of rows) {
    if (!row.recordRef.startsWith(SPACE_CREDENTIAL_REF_PREFIX)) continue
    const known = newest.get(row.recordRef)
    const active = row.status === "active"
    if (known === undefined || row.generation > known.generation)
      newest.set(row.recordRef, { generation: row.generation, active })
    else if (row.generation === known.generation && active) known.active = true
  }
  return [...newest]
    .flatMap(([recordRef, head]) =>
      head.active ? [recordRef.slice(SPACE_CREDENTIAL_REF_PREFIX.length)] : [],
    )
    .toSorted()
}

export type SpaceCredentialIdentity = {
  readonly owner: FleetOwnerRef
  readonly spaceId: string
  readonly credentialId: string
}
const PasswordCredentialSchema = Schema.Struct({
  type: Schema.Literal("password"),
  secret: PasswordSecretSchema,
  fields: Schema.optionalKey(PasswordFieldValuesSchema),
})
const SecretCredentialSchema = Schema.Struct({
  type: Schema.Literal("secret"),
  value: Schema.String.check(Schema.isMinLength(1)),
})
const CustodyCredentialSchema = Schema.Union([
  GatewayProviderAuthCredentialSchema,
  PasswordCredentialSchema,
  SecretCredentialSchema,
])
export type CustodyCredential = Schema.Schema.Type<
  typeof CustodyCredentialSchema
>
const ProtectedCredentialSchema = Schema.Struct({
  grantFactId: Schema.String,
  credential: CustodyCredentialSchema,
})
const decodeRecord = Schema.decodeUnknownEffect(
  FleetSpaceCredentialRecordSchema,
  { onExcessProperty: "error" },
)
const bytes = (value: FleetFactJsonValue) =>
  new TextEncoder().encode(canonicalJson(value))
const same = (left: FleetFactJsonValue, right: FleetFactJsonValue) =>
  canonicalJson(left) === canonicalJson(right)

type Held<A> = { readonly factId: string; readonly record: A }
type Grant = Held<FleetSpaceCredentialGrantV2>
type Envelope = Held<FleetSpaceCredentialEnvelopeV2>
type Receipt = Held<FleetSpaceCredentialReceipt>

const makeFleetSpaceCredentialAuthority = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const keys = yield* FleetSpaceCredentialRecipientKey
  const local = yield* LocalComputerIdentity
  const secrets = yield* RuntimeSecretStoreService
  const verifier = yield* FleetEd25519Verifier
  const journal = yield* Journal
  const computerKey = yield* ComputerKeyService
  const turn = yield* Semaphore.make(1)
  const now = () =>
    Clock.currentTimeMillis.pipe(Effect.map((at) => new Date(at).toISOString()))
  const digest = (value: FleetFactJsonValue) =>
    custodyDigest(value).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
    )
  const commit = <Value>(input: CredentialRecordCommit<Value>) =>
    commitCredentialRecord(input).pipe(
      Effect.provideService(Journal, journal),
      Effect.provideService(FleetEd25519Verifier, verifier),
    )
  const records = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const entries = yield* readJournalEntries({
        database,
        scope: journalSpaceScope(identity.spaceId),
        groups: ["space_law"],
        subject: spaceCredentialRecordRef(identity.credentialId),
        recordSchemaVersions: [
          spaceCredentialGrantKind.recordSchemaVersion,
          spaceCredentialEnvelopeKind.recordSchemaVersion,
          spaceCredentialReceiptKind.recordSchemaVersion,
        ],
      })
      const grants: Array<Grant> = []
      const envelopes: Array<Envelope> = []
      const receipts: Array<Receipt> = []
      for (const entry of entries) {
        const record = yield* decodeRecord(entry.value)
        if ("header" in record)
          envelopes.push({ factId: entry.entryId, record })
        else if (record.schemaVersion === SPACE_CREDENTIAL_GRANT_VERSION)
          grants.push({ factId: entry.entryId, record })
        else receipts.push({ factId: entry.entryId, record })
      }
      return { grants, envelopes, receipts }
    }).pipe(credentialStage("space_credential_records"))
  const historyNow = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const all = yield* records(identity)
      const grants = credentialChain({
        entries: all.grants.filter(
          (entry) =>
            same(entry.record.owner, identity.owner) &&
            entry.record.spaceId === identity.spaceId &&
            entry.record.credentialId === identity.credentialId,
        ),
        generationOf: (entry) => entry.record.revocationGeneration,
        follows: (entry, previous) =>
          entry.record.credentialVersion >= previous.record.credentialVersion,
      })
      return { ...all, grants, grant: grants.at(-1) ?? null }
    })
  const authority = (identity: SpaceCredentialIdentity, issuer: string) =>
    Effect.gen(function* () {
      const at = yield* now()
      const recipients = yield* keys.recipients(identity.owner)
      const anchor = recipients.some(
        (recipient) => recipient.computer.computerId === issuer,
      )
        ? issuer
        : recipients[0]?.computer.computerId
      if (anchor === undefined) return yield* refuseFleetCredential()
      const durability = {
        schemaVersion: FLEET_SPACE_CREDENTIAL_POLICY_SCHEMA_VERSION,
        hostedAnchor: { computerId: anchor },
        requiredDurableCopies: 1,
        maximumAttemptLifetimeMillis: SPACE_CREDENTIAL_ATTEMPT_LIFETIME_MS,
      }
      return {
        at,
        recipients,
        durability,
        policyDigest: yield* digest({
          revision: CUSTODY_POLICY_REVISION,
          durability,
        }),
        recipientsDigest: yield* digest(recipients),
      }
    })
  const holds = (
    recipients: ReadonlyArray<FleetCredentialRecipientRef>,
    computerId: string,
  ) =>
    recipients.some((recipient) => recipient.computer.computerId === computerId)
  const namesDeparted = (identity: SpaceCredentialIdentity, grant: Grant) =>
    keys
      .computers(identity.owner)
      .pipe(
        Effect.map((computers) =>
          grant.record.recipients.some(
            (recipient) => !computers.has(recipient.computer.computerId),
          ),
        ),
      )
  const activeCredentialIds = (spaceId: string, subject?: SQL) =>
    database.db
      .select({
        recordRef: outerRecords.recordRef,
        status: GRANT_STATUS,
        generation: GRANT_GENERATION,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, spaceId),
          eq(outerRecords.recordFamily, spaceCredentialGrantKind.group),
          eq(
            outerRecords.recordSchemaVersion,
            spaceCredentialGrantKind.recordSchemaVersion,
          ),
          subject,
          recordTakesEffect,
        ),
      )
      .pipe(Effect.map(activeAtNewestGeneration))
  const currentNow = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const retained = yield* history(identity).pipe(
        credentialStage("space_credential_current_history"),
      )
      const grant = retained.grant
      const at = yield* now()
      if (
        grant === null ||
        grant.record.status !== "active" ||
        grant.record.expiresAt <= at
      )
        return yield* refuseFleetCredential()
      return { ...retained, grant, at }
    })
  const checkKey = (kind: string, identity: SpaceCredentialIdentity) =>
    JSON.stringify([
      kind,
      fleetOwnerRefId(identity.owner),
      identity.spaceId,
      identity.credentialId,
    ])
  const checkStamp = Clock.currentTimeMillis.pipe(
    Effect.map((at) => String(Math.floor(at / CREDENTIAL_CHECK_KEPT_MS))),
  )
  const keptHistories = tableReadFamily<
    Effect.Success<ReturnType<typeof historyNow>>
  >(CREDENTIAL_CHECKS_KEPT)(database)
  const keptChecks = tableReadFamily<
    Effect.Success<ReturnType<typeof currentNow>>
  >(CREDENTIAL_CHECKS_KEPT)(database)
  const history = (identity: SpaceCredentialIdentity) =>
    checkStamp.pipe(
      Effect.flatMap((stamp) =>
        keptHistories.read(
          checkKey("history", identity),
          stamp,
          historyNow(identity),
        ),
      ),
    )
  const current = (identity: SpaceCredentialIdentity) =>
    checkStamp.pipe(
      Effect.flatMap((stamp) =>
        keptChecks.read(
          checkKey("current", identity),
          stamp,
          currentNow(identity),
        ),
      ),
    )
  const envelopes = (state: Effect.Success<ReturnType<typeof current>>) => {
    const grant = state.grant
    const selected: Array<Envelope> = []
    for (const entry of state.envelopes) {
      const header = entry.record.header
      if (header.grantFactId !== grant.factId) continue
      const recipient = grant.record.recipients.find(
        (candidate) =>
          candidate.computer.computerId ===
          header.recipient.computer.computerId,
      )
      if (
        recipient === undefined ||
        selected.some(
          (sealed) =>
            sealed.record.header.recipient.computer.computerId ===
            recipient.computer.computerId,
        ) ||
        !same(header.recipient, recipient) ||
        !same(header.owner, grant.record.owner) ||
        header.spaceId !== grant.record.spaceId ||
        header.credentialId !== grant.record.credentialId ||
        header.credentialVersion !== grant.record.credentialVersion ||
        header.revocationGeneration !== grant.record.revocationGeneration ||
        header.issuedAt < grant.record.issuedAt ||
        header.expiresAt > grant.record.expiresAt ||
        header.expiresAt <= state.at ||
        !holds(grant.record.recipients, header.issuer.computerId)
      )
        continue
      selected.push(entry)
    }
    return selected
  }
  const matchingEnvelopes = (
    state: Effect.Success<ReturnType<typeof current>>,
    computerId: string,
  ) => {
    const grant = state.grant
    const recipient = grant.record.recipients.find(
      (candidate) => candidate.computer.computerId === computerId,
    )
    if (recipient === undefined) return []
    return state.envelopes.filter((entry) => {
      const header = entry.record.header
      return (
        header.grantFactId === grant.factId &&
        same(header.recipient, recipient) &&
        same(header.owner, grant.record.owner) &&
        header.spaceId === grant.record.spaceId &&
        header.credentialId === grant.record.credentialId &&
        header.credentialVersion === grant.record.credentialVersion &&
        header.revocationGeneration === grant.record.revocationGeneration &&
        header.issuedAt >= grant.record.issuedAt &&
        header.expiresAt <= grant.record.expiresAt &&
        header.expiresAt > state.at &&
        holds(grant.record.recipients, header.issuer.computerId)
      )
    })
  }
  const ownEnvelope = (
    state: Effect.Success<ReturnType<typeof current>>,
    computerId: string,
  ) =>
    envelopes(state).find(
      (entry) =>
        entry.record.header.recipient.computer.computerId === computerId,
    )
  const installation = (
    identity: SpaceCredentialIdentity,
    grantFactId: string,
  ) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      return yield* database.db
        .select()
        .from(outerFleetSpaceCredentialInstallations)
        .where(
          and(
            eq(
              outerFleetSpaceCredentialInstallations.ownerId,
              fleetOwnerRefId(identity.owner),
            ),
            eq(
              outerFleetSpaceCredentialInstallations.spaceId,
              identity.spaceId,
            ),
            eq(
              outerFleetSpaceCredentialInstallations.credentialId,
              identity.credentialId,
            ),
            eq(
              outerFleetSpaceCredentialInstallations.computerId,
              computer.computerId,
            ),
            eq(outerFleetSpaceCredentialInstallations.grantFactId, grantFactId),
          ),
        )
        .get()
    })
  const secretRef = (identity: SpaceCredentialIdentity, grantFactId: string) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      return yield* Schema.decodeUnknownEffect(SecretStoreRefSchema)(
        `space-credential/${(yield* digest({ owner: identity.owner, spaceId: identity.spaceId, credentialId: identity.credentialId, computer, grantFactId })).slice(7)}`,
      )
    })
  const save = (
    identity: SpaceCredentialIdentity,
    grant: Grant,
    credential: CustodyCredential,
  ) =>
    Effect.gen(function* () {
      const ref = yield* secretRef(identity, grant.factId)
      const existing = yield* secrets.get({
        ref,
        readerContext: { principal: "space-credential-authority" },
      })
      const value = yield* Schema.encodeEffect(
        Schema.fromJsonString(ProtectedCredentialSchema),
      )({ grantFactId: grant.factId, credential })
      if (existing !== null && existing.value !== value)
        return yield* refuseFleetCredential()
      yield* secrets.set({ ref, value })
      return ref
    })
  const savedFor = (identity: SpaceCredentialIdentity, grant: Grant) =>
    Effect.gen(function* () {
      const saved = yield* secrets.get({
        ref: yield* secretRef(identity, grant.factId),
        readerContext: { principal: "space-credential-authority" },
      })
      if (saved === null) return null
      const retained = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(ProtectedCredentialSchema),
        { onExcessProperty: "error" },
      )(saved.value)
      if (
        retained.grantFactId !== grant.factId ||
        retained.credential.type !== grant.record.subject.kind
      )
        return yield* refuseFleetCredential()
      return retained.credential
    })
  const openEnvelope = (envelope: Envelope, grant: Grant) =>
    Effect.gen(function* () {
      const plaintext = yield* keys.open({
        envelope: envelope.record,
        keyDerivationInfo: new TextEncoder().encode(
          SPACE_CREDENTIAL_SEAL_DOMAIN,
        ),
        authenticatedData: bytes({
          header: envelope.record.header,
          parameters: envelope.record.parameters,
        }),
      })
      const credential = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(CustodyCredentialSchema),
        { onExcessProperty: "error" },
      )(new TextDecoder().decode(plaintext)).pipe(
        Effect.ensuring(Effect.sync(() => plaintext.fill(0))),
      )
      if (credential.type !== grant.record.subject.kind)
        return yield* refuseFleetCredential()
      return credential
    })
  const sealedHere = (
    state: Effect.Success<ReturnType<typeof history>>,
    grant: Grant,
  ) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const recipient = grant.record.recipients.find(
        (candidate) => candidate.computer.computerId === computer.computerId,
      )
      const sealed = state.envelopes.find(
        (entry) =>
          recipient !== undefined &&
          entry.record.header.grantFactId === grant.factId &&
          same(entry.record.header.recipient, recipient) &&
          same(entry.record.header.owner, grant.record.owner) &&
          entry.record.header.spaceId === grant.record.spaceId &&
          entry.record.header.credentialId === grant.record.credentialId &&
          entry.record.header.credentialVersion ===
            grant.record.credentialVersion &&
          entry.record.header.revocationGeneration ===
            grant.record.revocationGeneration &&
          holds(grant.record.recipients, entry.record.header.issuer.computerId),
      )
      if (sealed === undefined) return yield* refuseFleetCredential()
      return yield* openEnvelope(sealed, grant)
    })
  const recovered = (identity: SpaceCredentialIdentity, grant: Grant) =>
    Effect.gen(function* () {
      const state = yield* history(identity)
      const at = state.grants.findIndex((held) => held.factId === grant.factId)
      for (const held of state.grants.slice(0, at + 1).toReversed()) {
        if (
          held.record.status !== "active" ||
          held.record.credentialVersion !== grant.record.credentialVersion
        )
          break
        if (held.factId !== grant.factId) {
          const saved = yield* savedFor(identity, held).pipe(Effect.option)
          if (Option.isSome(saved) && saved.value !== null) return saved.value
        }
        const sealed = yield* sealedHere(state, held).pipe(Effect.option)
        if (Option.isSome(sealed)) return sealed.value
      }
      return yield* refuseFleetCredential()
    })
  const load = (identity: SpaceCredentialIdentity, grant: Grant) =>
    Effect.gen(function* () {
      const saved = yield* savedFor(identity, grant)
      if (saved !== null) return saved
      const credential = yield* recovered(identity, grant)
      if (credential.type !== grant.record.subject.kind)
        return yield* refuseFleetCredential()
      yield* save(identity, grant, credential)
      return credential
    })
  const sealMissing = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const computer = yield* local.current()
      if (!holds(state.grant.record.recipients, computer.computerId))
        return yield* refuseFleetCredential()
      const selected = envelopes(state)
      const credential = yield* load(identity, state.grant)
      const computers = yield* keys.computers(identity.owner)
      for (const recipient of state.grant.record.recipients) {
        if (
          !computers.has(recipient.computer.computerId) ||
          selected.some(
            (entry) =>
              entry.record.header.recipient.computer.computerId ===
              recipient.computer.computerId,
          )
        )
          continue
        const key = yield* keys.resolve(identity.owner, recipient)
        const header = {
          schemaVersion: SPACE_CREDENTIAL_ENVELOPE_VERSION,
          ...identity,
          credentialVersion: state.grant.record.credentialVersion,
          revocationGeneration: state.grant.record.revocationGeneration,
          grantFactId: state.grant.factId,
          recipient,
          issuer: computer,
          suite: RECIPIENT_SEAL_SUITE,
          issuedAt: yield* now(),
          expiresAt: state.grant.record.expiresAt,
        }
        const plaintext = bytes(credential)
        const sealed = yield* sealForRecipient({
          recipientKey: key.publicKey,
          plaintext,
          keyDerivationInfo: new TextEncoder().encode(
            SPACE_CREDENTIAL_SEAL_DOMAIN,
          ),
          authenticatedData: (parameters) => bytes({ header, parameters }),
        }).pipe(Effect.ensuring(Effect.sync(() => plaintext.fill(0))))
        const record = yield* Schema.decodeUnknownEffect(
          FleetSpaceCredentialEnvelopeV2Schema,
        )({ header, ...sealed })
        if ((yield* current(identity)).grant.factId !== state.grant.factId)
          return yield* refuseFleetCredential()
        yield* commit({
          kind: spaceCredentialEnvelopeKind,
          owner: identity.owner,
          spaceId: identity.spaceId,
          subject: spaceCredentialRecordRef(identity.credentialId),
          value: record,
          causes: [state.grant.factId, recipient.keyFactId],
        })
      }
      return { grantFactId: state.grant.factId }
    })
  const installSealed = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const computer = yield* local.current()
      const validEnvelopes = matchingEnvelopes(state, computer.computerId)
      const selected = ownEnvelope(state, computer.computerId)
      if (selected === undefined) return yield* refuseFleetCredential()
      const prior = yield* installation(identity, state.grant.factId)
      if (prior !== undefined) {
        const matched = validEnvelopes.find(
          (entry) =>
            entry.factId === prior.envelopeFactId &&
            entry.record.header.recipient.keyFactId ===
              prior.recipientKeyFactId,
        )
        if (matched === undefined) return yield* refuseFleetCredential()
        yield* load(identity, state.grant)
        return {
          grantFactId: state.grant.factId,
          envelopeFactId: matched.factId,
          installedAt: prior.installedAt,
        }
      }
      const credential = yield* openEnvelope(selected, state.grant)
      const ref = yield* save(identity, state.grant, credential)
      return yield* withSqliteTransaction(
        Effect.gen(function* () {
          if ((yield* current(identity)).grant.factId !== state.grant.factId)
            return yield* refuseFleetCredential()
          const installedAt = yield* now()
          const values = {
            ownerId: fleetOwnerRefId(identity.owner),
            spaceId: identity.spaceId,
            credentialId: identity.credentialId,
            computerId: computer.computerId,
            revocationGeneration: state.grant.record.revocationGeneration,
            grantFactId: state.grant.factId,
            envelopeFactId: selected.factId,
            recipientKeyFactId: selected.record.header.recipient.keyFactId,
            secretRef: ref,
            installedAt,
          }
          yield* database.db
            .insert(outerFleetSpaceCredentialInstallations)
            .values(values)
            .onConflictDoUpdate({
              target: [
                outerFleetSpaceCredentialInstallations.ownerId,
                outerFleetSpaceCredentialInstallations.spaceId,
                outerFleetSpaceCredentialInstallations.credentialId,
                outerFleetSpaceCredentialInstallations.computerId,
                outerFleetSpaceCredentialInstallations.revocationGeneration,
              ],
              set: {
                grantFactId: values.grantFactId,
                envelopeFactId: values.envelopeFactId,
                recipientKeyFactId: values.recipientKeyFactId,
                secretRef: values.secretRef,
                installedAt: values.installedAt,
              },
            })
            .run()
          yield* noteSpaceCredentialChanged(
            database,
            state.grant.record.subject,
          )
          return {
            grantFactId: state.grant.factId,
            envelopeFactId: selected.factId,
            installedAt,
          }
        }),
        database,
      )
    })
  const retain = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const computer = yield* local.current()
      const selected = envelopes(state)
      if (
        selected.length !== state.grant.record.recipients.length ||
        !holds(state.grant.record.recipients, computer.computerId)
      )
        return yield* refuseFleetCredential()
      const installed = yield* installation(identity, state.grant.factId)
      const envelopeFactIds = selected.map((entry) => entry.factId).sort()
      const installedEnvelopeFactId = installed?.envelopeFactId ?? null
      const prior = state.receipts.find(
        (entry) =>
          entry.record.grantFactId === state.grant.factId &&
          entry.record.issuer.computerId === computer.computerId &&
          entry.record.installedEnvelopeFactId === installedEnvelopeFactId &&
          same(entry.record.envelopeFactIds, envelopeFactIds),
      )
      if (prior !== undefined) return { factId: prior.factId }
      const record = yield* Schema.decodeUnknownEffect(
        FleetSpaceCredentialReceiptSchema,
      )({
        schemaVersion: SPACE_CREDENTIAL_RECEIPT_VERSION,
        ...identity,
        credentialVersion: state.grant.record.credentialVersion,
        revocationGeneration: state.grant.record.revocationGeneration,
        grantFactId: state.grant.factId,
        issuer: computer,
        envelopeFactIds,
        installedEnvelopeFactId,
        issuedAt: yield* now(),
        expiresAt: state.grant.record.expiresAt,
      })
      if ((yield* current(identity)).grant.factId !== state.grant.factId)
        return yield* refuseFleetCredential()
      return {
        factId: yield* commit({
          kind: spaceCredentialReceiptKind,
          owner: identity.owner,
          spaceId: identity.spaceId,
          subject: spaceCredentialRecordRef(identity.credentialId),
          value: record,
          causes: [state.grant.factId, ...envelopeFactIds],
        }),
      }
    })
  const install = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const computer = yield* local.current()
      if (
        ownEnvelope(state, computer.computerId) !== undefined ||
        state.grant.record.issuer.computerId !== computer.computerId
      )
        return yield* installSealed(identity)
      yield* sealMissing(identity)
      const installed = yield* installSealed(identity)
      yield* retain(identity)
      return installed
    })
  const opened = <A, E, R>(
    input: SpaceCredentialIdentity & { readonly grantFactId: string },
    use: (credential: CustodyCredential) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const state = yield* current(input)
      if (
        state.grant.factId !== input.grantFactId ||
        (yield* namesDeparted(input, state.grant))
      )
        return yield* refuseFleetCredential()
      const installed = yield* installation(input, state.grant.factId)
      const computer = yield* local.current()
      const validEnvelopes = matchingEnvelopes(state, computer.computerId)
      if (
        installed === undefined ||
        !validEnvelopes.some(
          (entry) =>
            entry.factId === installed.envelopeFactId &&
            entry.record.header.recipient.keyFactId ===
              installed.recipientKeyFactId,
        )
      )
        return yield* refuseFleetCredential()
      const credential = yield* load(input, state.grant)
      const result = yield* use(credential)
      if ((yield* current(input)).grant.factId !== input.grantFactId)
        return yield* refuseFleetCredential()
      return result
    })
  type Acquisition = SpaceCredentialIdentity & {
    readonly credentialVersion: number
    readonly expectedGeneration: number
    readonly subject: FleetSpaceCredentialGrantV2["subject"]
    readonly expiresAt: string
    readonly credential?: Redacted.Redacted<CustodyCredential>
    readonly status?: "active" | "revoked"
  }
  const acquireNow = (input: Acquisition) =>
    Effect.gen(function* () {
      const identity: SpaceCredentialIdentity = {
        owner: input.owner,
        spaceId: input.spaceId,
        credentialId: input.credentialId,
      }
      const computer = yield* local.current()
      const authorized = yield* authority(identity, computer.computerId).pipe(
        credentialStage("space_credential_current_authority"),
      )
      if (!holds(authorized.recipients, computer.computerId))
        return yield* refuseFleetCredential()
      const previous = (yield* history(identity)).grant
      if (
        previous !== null &&
        previous.record.revocationGeneration === input.expectedGeneration + 1
      ) {
        if (
          previous.record.credentialVersion !== input.credentialVersion ||
          previous.record.expiresAt !== input.expiresAt ||
          previous.record.status !== (input.status ?? "active") ||
          !same(previous.record.subject, input.subject)
        )
          return yield* refuseFleetCredential()
        if (previous.record.status === "revoked")
          return { grantFactId: previous.factId }
        if (input.credential !== undefined)
          yield* save(identity, previous, Redacted.value(input.credential))
        yield* sealMissing(identity)
        yield* install(identity)
        yield* retain(identity)
        return { grantFactId: previous.factId }
      }
      if (
        (previous?.record.revocationGeneration ?? 0) !==
          input.expectedGeneration ||
        (previous !== null &&
          input.credentialVersion < previous.record.credentialVersion)
      )
        return yield* refuseFleetCredential()
      const signing = yield* credentialSigningKey.pipe(
        Effect.provideService(ComputerKeyService, computerKey),
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
      const record = yield* Schema.decodeUnknownEffect(
        FleetSpaceCredentialGrantV2Schema,
        { onExcessProperty: "error" },
      )({
        schemaVersion: SPACE_CREDENTIAL_GRANT_VERSION,
        ...identity,
        credentialVersion: input.credentialVersion,
        revocationGeneration: input.expectedGeneration + 1,
        previousFactId: previous?.factId ?? null,
        status: input.status ?? "active",
        subject: input.subject,
        policyRevision: CUSTODY_POLICY_REVISION,
        policyDigest: authorized.policyDigest,
        lawFrontierDigest: authorized.recipientsDigest,
        issuer: computer,
        issuerCertificateFrontierId: signing.keyId,
        issuerCertificateFingerprint: signing.fingerprint,
        recipients: authorized.recipients,
        durability: authorized.durability,
        providerRevocation: "not_requested",
        issuedAt: authorized.at,
        expiresAt: input.expiresAt,
      })
      const credential =
        record.status === "revoked"
          ? null
          : input.credential !== undefined
            ? yield* Schema.decodeUnknownEffect(CustodyCredentialSchema, {
                onExcessProperty: "error",
              })(Redacted.value(input.credential))
            : previous !== null &&
                previous.record.status === "active" &&
                previous.record.credentialVersion === record.credentialVersion
              ? yield* load(identity, previous)
              : yield* refuseFleetCredential()
      if (credential !== null && credential.type !== record.subject.kind)
        return yield* refuseFleetCredential()
      const grant: Grant = {
        factId: yield* commit({
          kind: spaceCredentialGrantKind,
          owner: input.owner,
          spaceId: input.spaceId,
          subject: spaceCredentialRecordRef(input.credentialId),
          value: record,
          causes: [
            ...record.recipients.map((recipient) => recipient.keyFactId),
            ...(record.previousFactId === null ? [] : [record.previousFactId]),
          ],
        }),
        record,
      }
      if (credential !== null) {
        yield* save(identity, grant, credential)
        yield* sealMissing(identity)
        yield* install(identity)
        yield* retain(identity)
      }
      return { grantFactId: grant.factId }
    }).pipe(credentialStage("space_credential_acquire"))
  const acquire = (
    identity: SpaceCredentialIdentity,
    terms: (
      latest: Grant | null,
      at: string,
    ) => Omit<Acquisition, keyof SpaceCredentialIdentity> | null,
  ) =>
    turn.withPermits(1)(
      Effect.gen(function* () {
        const next = terms((yield* history(identity)).grant, yield* now())
        if (next === null) return null
        yield* keys.ensure(identity.owner)
        return yield* acquireNow({ ...identity, ...next })
      }),
    )
  const renew = (identity: SpaceCredentialIdentity) =>
    turn
      .withPermits(1)(
        Effect.gen(function* () {
          const latest = (yield* history(identity)).grant
          if (latest === null || latest.record.status !== "active") return false
          const at = yield* now()
          if (
            at < renewalDue(latest.record) &&
            !(yield* namesDeparted(identity, latest))
          )
            return false
          yield* keys.ensure(identity.owner)
          yield* acquireNow({
            ...identity,
            credentialVersion: latest.record.credentialVersion,
            expectedGeneration: latest.record.revocationGeneration,
            subject: latest.record.subject,
            expiresAt: custodyExpiresAt(at),
          })
          return true
        }),
      )
      .pipe(credentialStage("space_credential_renew"))
  const ownerOfId = (ownerId: string): FleetOwnerRef | null =>
    Schema.is(ContextIdentityIdSchema)(ownerId)
      ? { kind: "context_identity", contextIdentityId: ownerId }
      : Schema.is(CollectiveContextIdSchema)(ownerId)
        ? { kind: "collective", collectiveContextId: ownerId }
        : null
  const installedHolder = (
    state: Effect.Success<ReturnType<typeof history>>,
    remaining: ReadonlySet<string>,
  ) => {
    for (const grant of state.grants.toReversed()) {
      const [holder] = state.receipts
        .flatMap((entry) =>
          entry.record.grantFactId === grant.factId &&
          entry.record.installedEnvelopeFactId !== null &&
          remaining.has(entry.record.issuer.computerId)
            ? [entry.record.issuer.computerId]
            : [],
        )
        .toSorted(compareCanonicalText)
      if (holder !== undefined) return holder
    }
    return null
  }
  const newestHeld = (
    identity: SpaceCredentialIdentity,
    state: Effect.Success<ReturnType<typeof history>>,
  ) =>
    Effect.gen(function* () {
      for (const grant of state.grants.toReversed()) {
        if (grant.record.status !== "active") return null
        const held = yield* load(identity, grant).pipe(Effect.option)
        if (Option.isSome(held)) return { grant, credential: held.value }
      }
      return null
    })
  const resealOne = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* history(identity)
      const grant = state.grant
      if (grant === null || grant.record.status !== "active") return false
      const authorized = yield* authority(
        identity,
        grant.record.issuer.computerId,
      )
      if (
        same(grant.record.recipients, authorized.recipients) &&
        same(grant.record.durability, authorized.durability) &&
        grant.record.policyDigest === authorized.policyDigest
      )
        return false
      const remaining = new Set(
        authorized.recipients.map((recipient) => recipient.computer.computerId),
      )
      const elected = remaining.has(grant.record.issuer.computerId)
        ? grant.record.issuer.computerId
        : (installedHolder(state, remaining) ??
          authorized.durability.hostedAnchor.computerId)
      if (elected !== (yield* local.current()).computerId) return false
      const held = yield* newestHeld(identity, state)
      if (held === null) return yield* refuseFleetCredential()
      yield* acquireNow({
        ...identity,
        credentialVersion:
          held.grant.factId === grant.factId
            ? grant.record.credentialVersion
            : grant.record.credentialVersion + 1,
        expectedGeneration: grant.record.revocationGeneration,
        subject: grant.record.subject,
        expiresAt: custodyExpiresAt(yield* now()),
        credential: Redacted.make(held.credential),
      })
      yield* Effect.logInfo(
        "A Space credential was sealed again for the computers now paired.",
        {
          code: "space_credentials_resealed",
          credentialId: identity.credentialId,
          spaceId: identity.spaceId,
          recipients: authorized.recipients.map(
            (recipient) => recipient.computer.computerId,
          ),
        },
      )
      return true
    }).pipe(turn.withPermits(1))
  const resealFailures = new Set<string>()
  const warnedOnce =
    (key: string, message: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tap(() => Effect.sync(() => resealFailures.delete(key))),
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (!resealFailures.has(key)) {
              resealFailures.add(key)
              yield* Effect.logWarning(message, { key, cause })
            }
            return null
          }),
        ),
      )
  const reseal = Effect.gen(function* () {
    const computer = yield* local.current()
    const held = yield* database.db
      .selectDistinct({
        ownerId: outerFleetSpaceCredentialInstallations.ownerId,
        spaceId: outerFleetSpaceCredentialInstallations.spaceId,
        credentialId: outerFleetSpaceCredentialInstallations.credentialId,
      })
      .from(outerFleetSpaceCredentialInstallations)
      .where(
        eq(
          outerFleetSpaceCredentialInstallations.computerId,
          computer.computerId,
        ),
      )
    for (const ownerId of new Set(held.map((row) => row.ownerId))) {
      const owner = ownerOfId(ownerId)
      if (owner !== null)
        yield* keys
          .ensure(owner)
          .pipe(
            warnedOnce(
              `key:${ownerId}`,
              "This computer could not renew its key for the Space credentials it holds; the next round tries again.",
            ),
          )
    }
    let resealed = 0
    for (const row of held) {
      const owner = ownerOfId(row.ownerId)
      if (owner === null) continue
      const done = yield* resealOne({
        owner,
        spaceId: row.spaceId,
        credentialId: row.credentialId,
      }).pipe(
        warnedOnce(
          `credential:${row.ownerId}:${row.spaceId}:${row.credentialId}`,
          "A Space credential could not be sealed again for the computers now paired; the next round tries again.",
        ),
      )
      if (done === true) resealed += 1
    }
    return resealed
  }).pipe(credentialStage("space_credential_reseal"))
  return {
    reseal: () => reseal,
    current: (identity: SpaceCredentialIdentity) =>
      current(identity).pipe(
        Effect.map((state) => ({
          factId: state.grant.factId,
          record: state.grant.record,
        })),
        credentialStage("space_credential_current"),
      ),
    acquire,
    renew,
    namesDeparted: (identity: SpaceCredentialIdentity) =>
      history(identity).pipe(
        Effect.flatMap((state) =>
          state.grant === null
            ? Effect.succeed(false)
            : namesDeparted(identity, state.grant),
        ),
        credentialStage("space_credential_names_departed"),
      ),
    install: (identity: SpaceCredentialIdentity) =>
      turn
        .withPermits(1)(install(identity))
        .pipe(credentialStage("space_credential_install")),
    withCredential: <A, E, R>(
      input: SpaceCredentialIdentity & {
        readonly grantFactId: string
        readonly use: (
          credential: Redacted.Redacted<GatewayProviderAuthCredential>,
        ) => Effect.Effect<A, E, R>
      },
    ) =>
      opened(
        input,
        (credential): Effect.Effect<A, E | FleetCredentialCustodyError, R> =>
          credential.type === "password" || credential.type === "secret"
            ? refuseFleetCredential()
            : input.use(Redacted.make(credential)),
      ).pipe(credentialStage("space_credential_use")),
    withPassword: <A, E, R>(
      input: SpaceCredentialIdentity & {
        readonly grantFactId: string
        readonly use: (
          secret: Redacted.Redacted,
          fields: Redacted.Redacted<Readonly<Record<string, string>>>,
        ) => Effect.Effect<A, E, R>
      },
    ) =>
      opened(
        input,
        (credential): Effect.Effect<A, E | FleetCredentialCustodyError, R> =>
          credential.type === "password"
            ? input.use(
                Redacted.make(credential.secret),
                Redacted.make(credential.fields ?? {}),
              )
            : refuseFleetCredential(),
      ).pipe(credentialStage("space_credential_password_use")),
    withSecret: <A, E, R>(
      input: SpaceCredentialIdentity & {
        readonly grantFactId: string
        readonly use: (secret: Redacted.Redacted) => Effect.Effect<A, E, R>
      },
    ) =>
      opened(
        input,
        (credential): Effect.Effect<A, E | FleetCredentialCustodyError, R> =>
          credential.type === "secret"
            ? input.use(Redacted.make(credential.value))
            : refuseFleetCredential(),
      ).pipe(credentialStage("space_credential_secret_use")),
    activeCredentialIds: (input: {
      readonly owner: FleetOwnerRef
      readonly spaceId: string
    }) =>
      activeCredentialIds(input.spaceId).pipe(
        credentialStage("space_credential_ids"),
      ),
    activeCredentialIdsNamed: (input: {
      readonly owner: FleetOwnerRef
      readonly spaceId: string
      readonly field: SpaceCredentialSubjectField
      readonly values: ReadonlyArray<string>
    }) =>
      input.values.length === 0
        ? Effect.succeed([])
        : activeCredentialIds(
            input.spaceId,
            inArray(SUBJECT_FIELD[input.field], [...input.values]),
          ).pipe(credentialStage("space_credential_ids_named")),
  }
})
export class FleetSpaceCredentialAuthority extends Context.Service<
  FleetSpaceCredentialAuthority,
  Effect.Success<typeof makeFleetSpaceCredentialAuthority>
>()("@outer/distro/FleetSpaceCredentialAuthority") {}
export const fleetSpaceCredentialAuthorityLayer = Layer.effect(
  FleetSpaceCredentialAuthority,
  makeFleetSpaceCredentialAuthority,
)
