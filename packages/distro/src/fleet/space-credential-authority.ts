import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"
import { CollectiveContextIdSchema } from "@outer/gate/contracts/collective-context"
import {
  FleetEd25519Verifier,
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
  type FleetSpaceCredentialGrantV2,
} from "@outer/gate/contracts/fleet-space-credential"
import type { FleetCredentialRecipientRef } from "@outer/gate/contracts/fleet-space-credential-custody"
import {
  PasswordFieldValuesSchema,
  PasswordSecretSchema,
} from "@outer/gate/contracts/passwords"
import {
  RuntimeSecretStoreService,
  SecretStoreRefSchema,
} from "@outer/services/secret-store"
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
import { and, eq, inArray, type SQL, sql } from "drizzle-orm"
import {
  GatewayProviderAuthCredentialSchema,
  type GatewayProviderAuthCredential,
} from "#outer/gateway/http/types"
import { outerFleetSpaceCredentialInstallations } from "#outer/database/fleet-credential-custody-schema"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  recipientPublicKeyFromSpki,
  sealRecipientEnvelope,
} from "#outer/crypto/recipient-sealed-envelope"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  FleetOwnerPublicAuthority,
  fleetOwnerIdentityId,
} from "#outer/fleet/owner-public-authority"
import { FleetSpaceCredentialRecipientKey } from "#outer/fleet/space-credential-recipient-key"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { verifyTaskSeatRecoveryAuthority } from "#outer/fleet/task-seat-recovery-authority"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import {
  readConcurrentCredentialObjectViews,
  publishFleetCredentialFact,
  spaceCredentialRecordRef,
  isSpaceCredentialRecordVersion,
  refuseFleetCredential,
  credentialStage,
  SPACE_CREDENTIAL_REF_PREFIX,
  type FleetCredentialCustodyError,
} from "#outer/fleet/space-credential-fact-admission"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { spaceLawDigestBody } from "#outer/spaces/space-fleet-rules"
import { FLEET_SPACE_CREDENTIAL_POLICY_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-replication-law"
import * as Crypto from "@outer/utils/crypto"

const SPACE_CREDENTIAL_ATTEMPT_LIFETIME_MS = 300_000
const CREDENTIAL_CHECK_KEPT_MS = 1_000
const CREDENTIAL_CHECKS_KEPT = 256
const SUBJECT_FIELD = {
  name: sql`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.subject.name')`,
  username: sql`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.subject.username')`,
} as const
export type SpaceCredentialSubjectField = keyof typeof SUBJECT_FIELD
const GRANT_STATUS = sql<string>`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.status')`
const GRANT_GENERATION = sql<number>`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.revocationGeneration')`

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
const bytes = (value: FleetFactJsonValue) =>
  new TextEncoder().encode(canonicalJson(value))
const scope = (spaceId: string) =>
  ({ kind: "space", space: { kind: "space", spaceId } }) as const
const same = (left: FleetFactJsonValue, right: FleetFactJsonValue) =>
  canonicalJson(left) === canonicalJson(right)
const recipientRef = (entry: {
  readonly factId: string
  readonly record: {
    readonly computer: { readonly computerId: string }
    readonly fingerprint: string
    readonly generation: number
    readonly certificateFrontierId: string
    readonly certificateFingerprint: string
    readonly certificateGeneration: number
  }
}): FleetCredentialRecipientRef => ({
  computer: entry.record.computer,
  keyFactId: entry.factId,
  keyFingerprint: entry.record.fingerprint,
  keyGeneration: entry.record.generation,
  certificateFrontierId: entry.record.certificateFrontierId,
  certificateFingerprint: entry.record.certificateFingerprint,
  certificateGeneration: entry.record.certificateGeneration,
})

const makeFleetSpaceCredentialAuthority = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const owners = yield* FleetOwnerPublicAuthority
  const policies = yield* SpaceRepository
  const keys = yield* FleetSpaceCredentialRecipientKey
  const local = yield* LocalComputerIdentity
  const secrets = yield* RuntimeSecretStoreService
  const verifier = yield* FleetEd25519Verifier
  const authors = yield* CertifiedComputerAuthorLifecycle
  const crypto = yield* Crypto.Crypto
  const turn = yield* Semaphore.make(1)
  const now = () =>
    Clock.currentTimeMillis.pipe(Effect.map((at) => new Date(at).toISOString()))
  const digest = (value: FleetFactJsonValue) => verifier.sha256(bytes(value))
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
  const records = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const views = yield* readConcurrentCredentialObjectViews({
        database,
        facts,
        scope: scope(identity.spaceId),
        recordFamily: "space_law",
        recordRef: spaceCredentialRecordRef(identity.credentialId),
      }).pipe(credentialStage("space_credential_object_projection"))
      const admitted = [
        ...new Map(
          views
            .flatMap((view) => view.objectFacts)
            .map((fact) => [fact.factId, fact]),
        ).values(),
      ]
      if (admitted.length > 4096) return yield* refuseFleetCredential()
      return yield* Effect.forEach(
        admitted.filter((fact) =>
          isSpaceCredentialRecordVersion(fact.recordSchemaVersion),
        ),
        (fact) =>
          Schema.decodeUnknownEffect(FleetSpaceCredentialRecordSchema, {
            onExcessProperty: "error",
          })(
            fact.envelope.payload.payload.kind === "inline"
              ? fact.envelope.payload.payload.value
              : null,
          ).pipe(
            Effect.map((record) => ({ factId: fact.factId, record })),
            credentialStage("space_credential_record_decode"),
          ),
      )
    })
  const historyNow = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const all = yield* records(identity).pipe(
        credentialStage("space_credential_records"),
      )
      const issued = all.flatMap((entry) =>
        "schemaVersion" in entry.record &&
        entry.record.schemaVersion === SPACE_CREDENTIAL_GRANT_VERSION
          ? [{ factId: entry.factId, record: entry.record }]
          : [],
      )
      const byFactId = new Map(issued.map((entry) => [entry.factId, entry]))
      const chainTo = (tip: (typeof issued)[number]) => {
        const chain: Array<(typeof issued)[number]> = []
        let entry: (typeof issued)[number] | undefined = tip
        while (entry !== undefined && chain.length <= issued.length) {
          chain.unshift(entry)
          if (entry.record.previousFactId === null) break
          entry = byFactId.get(entry.record.previousFactId)
        }
        const valid =
          chain[0]?.record.previousFactId === null &&
          chain.every(
            (link, index) =>
              same(link.record.owner, identity.owner) &&
              link.record.spaceId === identity.spaceId &&
              link.record.credentialId === identity.credentialId &&
              link.record.revocationGeneration === index + 1 &&
              (index === 0 ||
                link.record.credentialVersion >=
                  (chain[index - 1]?.record.credentialVersion ?? 0)),
          )
        return valid ? chain : null
      }
      const heads = issued
        .filter((entry) => chainTo(entry) !== null)
        .toSorted(
          (left, right) =>
            right.record.revocationGeneration -
              left.record.revocationGeneration ||
            right.record.issuedAt.localeCompare(left.record.issuedAt) ||
            left.factId.localeCompare(right.factId),
        )
      const head = heads[0]
      if (head === undefined && issued.length > 0)
        return yield* refuseFleetCredential()
      const grants = head === undefined ? [] : (chainTo(head) ?? [])
      return { all, grants, grant: grants.at(-1) ?? null }
    })
  const credentialRules = (
    identity: SpaceCredentialIdentity,
    policy: Effect.Success<ReturnType<typeof policies.loadCurrentLaw>>,
    at: string,
  ) =>
    policy.replication.filter(
      (rule) =>
        same(rule.subject.owner, identity.owner) &&
        rule.recordFamily === "space_law" &&
        rule.expiresAt > at &&
        rule.assurance === "domain_verified",
    )
  const readerComputerIds = (rules: ReturnType<typeof credentialRules>) =>
    [
      ...new Set(
        rules
          .filter(
            (rule) =>
              rule.recordSchemaVersion === SPACE_CREDENTIAL_ENVELOPE_VERSION &&
              rule.actions.includes("read"),
          )
          .map((rule) => rule.subject.computer.computerId),
      ),
    ].sort()
  const missingRecipientKeys = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const at = yield* now()
      const policy = yield* policies.loadCurrentLaw(identity.spaceId)
      const missing: Array<string> = []
      for (const computerId of readerComputerIds(
        credentialRules(identity, policy, at),
      ))
        if ((yield* keys.current(identity.owner, computerId)) === null)
          missing.push(computerId)
      return missing
    })
  const authority = (identity: SpaceCredentialIdentity, issuer: string) =>
    Effect.gen(function* () {
      const at = yield* now()
      const owner = yield* owners.resolve({
        owner: identity.owner,
        spaceId: identity.spaceId,
        at,
      })
      const policy = yield* policies.loadCurrentLaw(identity.spaceId)
      if (policy.replication.length === 0) return yield* refuseFleetCredential()
      const law = yield* verifyTaskSeatRecoveryAuthority({
        database,
        facts,
        identity: owner.identity,
        owner: identity.owner,
        spaceId: identity.spaceId,
        at,
      }).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
        Effect.provideService(Crypto.Crypto, crypto),
      )
      const rules = credentialRules(identity, policy, at)
      const recipients: FleetCredentialRecipientRef[] = []
      const computers = readerComputerIds(rules)
      for (const computerId of computers) {
        const key = yield* keys.current(identity.owner, computerId)
        if (key === null) return yield* refuseFleetCredential()
        const recipient = recipientRef(key)
        yield* keys.resolve(identity.owner, recipient)
        recipients.push(recipient)
      }
      const anchor = computers.includes(issuer) ? issuer : computers[0]
      if (anchor === undefined || recipients.length === 0)
        return yield* refuseFleetCredential()
      const durability = {
        schemaVersion: FLEET_SPACE_CREDENTIAL_POLICY_SCHEMA_VERSION,
        hostedAnchor: { computerId: anchor },
        requiredDurableCopies: 1,
        maximumAttemptLifetimeMillis: SPACE_CREDENTIAL_ATTEMPT_LIFETIME_MS,
      }
      const authorizes = (
        computerId: string,
        version: string,
        action: "read" | "author",
      ) =>
        rules.some(
          (rule) =>
            rule.subject.computer.computerId === computerId &&
            rule.recordSchemaVersion === version &&
            rule.actions.includes(action),
        )
      return {
        at,
        policy,
        policyDigest: yield* digest(spaceLawDigestBody(policy)),
        law,
        recipients,
        durability,
        authorizes,
      }
    })
  const activeCredentialIds = (spaceId: string, subject?: SQL) =>
    database.db
      .select({
        recordRef: outerFleetFacts.recordRef,
        status: GRANT_STATUS,
        generation: GRANT_GENERATION,
      })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, "space"),
          eq(outerFleetFacts.scopeIdentityId, spaceId),
          eq(outerFleetFacts.recordFamily, "space_law"),
          eq(
            outerFleetFacts.recordSchemaVersion,
            SPACE_CREDENTIAL_GRANT_VERSION,
          ),
          subject,
        ),
      )
      .pipe(Effect.map(activeAtNewestGeneration))
  const currentNow = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const retained = yield* history(identity).pipe(
        credentialStage("space_credential_current_history"),
      )
      if (retained.grant === null) return yield* refuseFleetCredential()
      const grant = retained.grant
      const authorized = yield* authority(
        identity,
        grant.record.issuer.computerId,
      ).pipe(credentialStage("space_credential_current_authority"))
      const issuer = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: identity.owner,
        computer: grant.record.issuer,
      })
      if (
        grant.record.status !== "active" ||
        grant.record.issuedAt > latestPeerTime(authorized.at) ||
        grant.record.expiresAt <= authorized.at ||
        grant.record.policyRevision !== authorized.policy.revision ||
        grant.record.policyDigest !== authorized.policyDigest ||
        grant.record.lawFrontierDigest !==
          authorized.law.seat.lawFrontier.lawFrontierDigest ||
        !same(grant.record.recipients, authorized.recipients) ||
        !same(grant.record.durability, authorized.durability) ||
        !authorized.authorizes(
          grant.record.issuer.computerId,
          SPACE_CREDENTIAL_GRANT_VERSION,
          "author",
        ) ||
        issuer.identity.revokedAt !== null ||
        issuer.identity.expiresAt <= authorized.at ||
        issuer.identity.signingKeyFingerprint !==
          grant.record.issuerCertificateFingerprint
      )
        return yield* refuseFleetCredential()
      return { ...retained, grant, authorized }
    })
  const checkKey = (kind: string, identity: SpaceCredentialIdentity) =>
    JSON.stringify([
      kind,
      fleetOwnerIdentityId(identity.owner),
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
  const envelopes = (state: Effect.Success<ReturnType<typeof current>>) =>
    Effect.gen(function* () {
      const selected = state.all.flatMap((entry) =>
        "header" in entry.record &&
        entry.record.header.grantFactId === state.grant.factId
          ? [{ factId: entry.factId, record: entry.record }]
          : [],
      )
      const found = new Set<string>()
      for (const entry of selected) {
        const header = entry.record.header
        const recipient = state.grant.record.recipients.find(
          (candidate) =>
            candidate.computer.computerId ===
            header.recipient.computer.computerId,
        )
        if (
          found.has(header.recipient.computer.computerId) ||
          recipient === undefined ||
          !same(header.recipient, recipient) ||
          !same(header.owner, state.grant.record.owner) ||
          header.spaceId !== state.grant.record.spaceId ||
          header.credentialId !== state.grant.record.credentialId ||
          header.credentialVersion !== state.grant.record.credentialVersion ||
          header.revocationGeneration !==
            state.grant.record.revocationGeneration ||
          header.issuedAt < state.grant.record.issuedAt ||
          header.expiresAt > state.grant.record.expiresAt ||
          header.expiresAt <= state.authorized.at ||
          !state.authorized.authorizes(
            header.issuer.computerId,
            SPACE_CREDENTIAL_ENVELOPE_VERSION,
            "author",
          ) ||
          !state.authorized.recipients.some(
            (candidate) =>
              candidate.computer.computerId === header.issuer.computerId,
          )
        )
          return yield* refuseFleetCredential()
        found.add(header.recipient.computer.computerId)
      }
      return selected
    })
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
              fleetOwnerIdentityId(identity.owner),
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
  const secretRef = (identity: SpaceCredentialIdentity, generation: number) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      return yield* Schema.decodeUnknownEffect(SecretStoreRefSchema)(
        `space-credential/${(yield* digest({ owner: identity.owner, spaceId: identity.spaceId, credentialId: identity.credentialId, computer, generation })).slice(7)}`,
      )
    })
  const load = (
    identity: SpaceCredentialIdentity,
    grant: {
      readonly factId: string
      readonly record: FleetSpaceCredentialGrantV2
    },
  ) =>
    Effect.gen(function* () {
      const saved = yield* secrets.get({
        ref: yield* secretRef(identity, grant.record.revocationGeneration),
        readerContext: { principal: "space-credential-authority" },
      })
      if (saved === null) return yield* refuseFleetCredential()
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
  const openSealedTo = (
    state: Effect.Success<ReturnType<typeof history>>,
    grant: (typeof state.grants)[number],
    computerId: string,
  ) =>
    Effect.gen(function* () {
      const recipient = grant.record.recipients.find(
        (entry) => entry.computer.computerId === computerId,
      )
      const sealed = state.all
        .flatMap((entry) =>
          "header" in entry.record &&
          entry.record.header.grantFactId === grant.factId
            ? [entry.record]
            : [],
        )
        .find(
          (envelope) =>
            recipient !== undefined &&
            same(envelope.header.recipient, recipient) &&
            same(envelope.header.owner, grant.record.owner) &&
            envelope.header.spaceId === grant.record.spaceId &&
            envelope.header.credentialId === grant.record.credentialId &&
            envelope.header.credentialVersion ===
              grant.record.credentialVersion &&
            envelope.header.revocationGeneration ===
              grant.record.revocationGeneration &&
            grant.record.recipients.some(
              (holder) =>
                holder.computer.computerId ===
                envelope.header.issuer.computerId,
            ),
        )
      if (sealed === undefined) return yield* refuseFleetCredential()
      const plaintext = yield* keys.open({
        envelope: sealed,
        keyDerivationInfo: new TextEncoder().encode(
          SPACE_CREDENTIAL_SEAL_DOMAIN,
        ),
        authenticatedData: bytes({
          header: sealed.header,
          parameters: sealed.parameters,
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
  const newestHeld = (
    identity: SpaceCredentialIdentity,
    state: Effect.Success<ReturnType<typeof history>>,
    computerId: string,
  ) =>
    Effect.gen(function* () {
      for (const grant of state.grants.toReversed()) {
        if (grant.record.status !== "active") return null
        const saved = yield* load(identity, grant).pipe(Effect.option)
        if (Option.isSome(saved)) return { grant, credential: saved.value }
        const opened = yield* openSealedTo(state, grant, computerId).pipe(
          Effect.option,
        )
        if (Option.isSome(opened)) return { grant, credential: opened.value }
      }
      return null
    })
  const installedHolder = (
    state: Effect.Success<ReturnType<typeof history>>,
    remaining: ReadonlySet<string>,
  ) => {
    for (const grant of state.grants.toReversed()) {
      const holders = state.all
        .flatMap((entry) =>
          "schemaVersion" in entry.record &&
          entry.record.schemaVersion === SPACE_CREDENTIAL_RECEIPT_VERSION &&
          entry.record.grantFactId === grant.factId &&
          entry.record.installedEnvelopeFactId !== null &&
          remaining.has(entry.record.issuer.computerId)
            ? [entry.record.issuer.computerId]
            : [],
        )
        .toSorted()
      if (holders[0] !== undefined) return holders[0]
    }
    return null
  }
  const save = (
    identity: SpaceCredentialIdentity,
    grant: {
      readonly factId: string
      readonly record: FleetSpaceCredentialGrantV2
    },
    credential: CustodyCredential,
  ) =>
    Effect.gen(function* () {
      const ref = yield* secretRef(identity, grant.record.revocationGeneration)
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
  const sealMissing = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const computer = yield* local.current()
      if (
        !state.authorized.authorizes(
          computer.computerId,
          SPACE_CREDENTIAL_ENVELOPE_VERSION,
          "author",
        ) ||
        !state.authorized.recipients.some(
          (entry) => entry.computer.computerId === computer.computerId,
        )
      )
        return yield* refuseFleetCredential()
      const selected = yield* envelopes(state)
      const credential = yield* load(identity, state.grant)
      for (const recipient of state.grant.record.recipients) {
        if (
          selected.some(
            (entry) =>
              entry.record.header.recipient.computer.computerId ===
              recipient.computer.computerId,
          )
        )
          continue
        const key = yield* keys.resolve(identity.owner, recipient)
        const destinationPublicKey = yield* recipientPublicKeyFromSpki(
          key.publicKeySpkiBase64Url,
        )
        const header = {
          schemaVersion: SPACE_CREDENTIAL_ENVELOPE_VERSION,
          ...identity,
          credentialVersion: state.grant.record.credentialVersion,
          revocationGeneration: state.grant.record.revocationGeneration,
          grantFactId: state.grant.factId,
          recipient,
          issuer: computer,
          suite: "X25519-HKDF-SHA256-AES-256-GCM.v1" as const,
          issuedAt: yield* now(),
          expiresAt: state.grant.record.expiresAt,
        }
        const plaintext = bytes(credential)
        const sealed = yield* sealRecipientEnvelope({
          destinationPublicKey,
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
        yield* publish({
          owner: identity.owner,
          scope: scope(identity.spaceId),
          family: "space_law",
          version: SPACE_CREDENTIAL_ENVELOPE_VERSION,
          recordRef: spaceCredentialRecordRef(identity.credentialId),
          record,
          parents: [state.grant.factId, recipient.keyFactId],
        })
      }
      return { grantFactId: state.grant.factId }
    })
  const install = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const computer = yield* local.current()
      const selected = (yield* envelopes(state)).find(
        (entry) =>
          entry.record.header.recipient.computer.computerId ===
          computer.computerId,
      )
      if (selected === undefined) return yield* refuseFleetCredential()
      const prior = yield* installation(identity, state.grant.factId)
      if (prior !== undefined) {
        if (
          prior.envelopeFactId !== selected.factId ||
          prior.recipientKeyFactId !==
            selected.record.header.recipient.keyFactId
        )
          return yield* refuseFleetCredential()
        yield* load(identity, state.grant)
        return {
          grantFactId: state.grant.factId,
          envelopeFactId: selected.factId,
          installedAt: prior.installedAt,
        }
      }
      const plaintext = yield* keys.open({
        envelope: selected.record,
        keyDerivationInfo: new TextEncoder().encode(
          SPACE_CREDENTIAL_SEAL_DOMAIN,
        ),
        authenticatedData: bytes({
          header: selected.record.header,
          parameters: selected.record.parameters,
        }),
      })
      const credential = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(CustodyCredentialSchema),
        { onExcessProperty: "error" },
      )(new TextDecoder().decode(plaintext)).pipe(
        Effect.ensuring(Effect.sync(() => plaintext.fill(0))),
      )
      if (credential.type !== state.grant.record.subject.kind)
        return yield* refuseFleetCredential()
      const ref = yield* save(identity, state.grant, credential)
      return yield* withSqliteTransaction(
        Effect.gen(function* () {
          if ((yield* current(identity)).grant.factId !== state.grant.factId)
            return yield* refuseFleetCredential()
          const installedAt = yield* now()
          yield* database.db
            .insert(outerFleetSpaceCredentialInstallations)
            .values({
              ownerId: fleetOwnerIdentityId(identity.owner),
              spaceId: identity.spaceId,
              credentialId: identity.credentialId,
              computerId: computer.computerId,
              revocationGeneration: state.grant.record.revocationGeneration,
              grantFactId: state.grant.factId,
              envelopeFactId: selected.factId,
              recipientKeyFactId: selected.record.header.recipient.keyFactId,
              secretRef: ref,
              installedAt,
            })
            .run()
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
      const selected = yield* envelopes(state)
      if (
        selected.length !== state.grant.record.recipients.length ||
        !state.authorized.authorizes(
          computer.computerId,
          SPACE_CREDENTIAL_RECEIPT_VERSION,
          "author",
        ) ||
        !state.authorized.recipients.some(
          (entry) => entry.computer.computerId === computer.computerId,
        )
      )
        return yield* refuseFleetCredential()
      const installed = yield* installation(identity, state.grant.factId)
      const envelopeFactIds = selected.map((entry) => entry.factId).sort()
      const installedEnvelopeFactId = installed?.envelopeFactId ?? null
      const prior = state.all.find(
        (entry) =>
          "schemaVersion" in entry.record &&
          entry.record.schemaVersion === SPACE_CREDENTIAL_RECEIPT_VERSION &&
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
      const result = yield* publish({
        owner: identity.owner,
        scope: scope(identity.spaceId),
        family: "space_law",
        version: SPACE_CREDENTIAL_RECEIPT_VERSION,
        recordRef: spaceCredentialRecordRef(identity.credentialId),
        record,
        parents: [state.grant.factId, ...envelopeFactIds],
      })
      return { factId: result.envelope.factId }
    })
  const inspect = (identity: SpaceCredentialIdentity) =>
    Effect.gen(function* () {
      const state = yield* current(identity)
      const selected = yield* envelopes(state)
      const envelopeFactIds = selected.map((entry) => entry.factId).sort()
      const retainedComputers = new Set<string>()
      const installedComputers = new Set<string>()
      for (const entry of state.all) {
        if (
          !("schemaVersion" in entry.record) ||
          entry.record.schemaVersion !== SPACE_CREDENTIAL_RECEIPT_VERSION ||
          entry.record.grantFactId !== state.grant.factId
        )
          continue
        const receipt = entry.record
        if (
          !same(receipt.owner, identity.owner) ||
          receipt.spaceId !== identity.spaceId ||
          receipt.credentialId !== identity.credentialId ||
          receipt.credentialVersion !== state.grant.record.credentialVersion ||
          receipt.revocationGeneration !==
            state.grant.record.revocationGeneration ||
          receipt.issuedAt < state.grant.record.issuedAt ||
          receipt.issuedAt > latestPeerTime(state.authorized.at) ||
          receipt.expiresAt > state.grant.record.expiresAt ||
          receipt.expiresAt <= state.authorized.at ||
          !state.authorized.recipients.some(
            (recipient) =>
              recipient.computer.computerId === receipt.issuer.computerId,
          ) ||
          !state.authorized.authorizes(
            receipt.issuer.computerId,
            SPACE_CREDENTIAL_RECEIPT_VERSION,
            "author",
          ) ||
          !same(receipt.envelopeFactIds, envelopeFactIds)
        )
          return yield* refuseFleetCredential()
        retainedComputers.add(receipt.issuer.computerId)
        if (receipt.installedEnvelopeFactId !== null) {
          if (
            !selected.some(
              (envelope) =>
                envelope.factId === receipt.installedEnvelopeFactId &&
                envelope.record.header.recipient.computer.computerId ===
                  receipt.issuer.computerId,
            )
          )
            return yield* refuseFleetCredential()
          installedComputers.add(receipt.issuer.computerId)
        }
      }
      const missingEnvelopeComputers = state.grant.record.recipients
        .filter(
          (recipient) =>
            !selected.some(
              (entry) =>
                entry.record.header.recipient.computer.computerId ===
                recipient.computer.computerId,
            ),
        )
        .map((entry) => entry.computer.computerId)
      const status =
        missingEnvelopeComputers.length === 0 &&
        retainedComputers.size >=
          state.grant.record.durability.requiredDurableCopies &&
        retainedComputers.has(
          state.grant.record.durability.hostedAnchor.computerId,
        )
          ? ("fleet_available" as const)
          : ("pending_durability" as const)
      return {
        status,
        grantFactId: state.grant.factId,
        credentialVersion: state.grant.record.credentialVersion,
        revocationGeneration: state.grant.record.revocationGeneration,
        missingEnvelopeComputers,
        retainedComputers: [...retainedComputers].sort(),
        installedComputers: [...installedComputers].sort(),
        providerRevocation: state.grant.record.providerRevocation,
      }
    })
  const opened = <A, E, R>(
    input: SpaceCredentialIdentity & { readonly grantFactId: string },
    use: (credential: CustodyCredential) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const state = yield* current(input)
      if (state.grant.factId !== input.grantFactId)
        return yield* refuseFleetCredential()
      const installed = yield* installation(input, state.grant.factId)
      const computer = yield* local.current()
      const selected = (yield* envelopes(state)).find(
        (entry) =>
          entry.record.header.recipient.computer.computerId ===
          computer.computerId,
      )
      if (
        installed === undefined ||
        selected === undefined ||
        installed.envelopeFactId !== selected.factId ||
        installed.recipientKeyFactId !==
          selected.record.header.recipient.keyFactId
      )
        return yield* refuseFleetCredential()
      const credential = yield* load(input, state.grant)
      const result = yield* use(credential)
      if ((yield* current(input)).grant.factId !== input.grantFactId)
        return yield* refuseFleetCredential()
      return result
    })
  const ownerOfId = (ownerId: string): FleetOwnerRef | null =>
    Schema.is(ContextIdentityIdSchema)(ownerId)
      ? { kind: "context_identity", contextIdentityId: ownerId }
      : Schema.is(CollectiveContextIdSchema)(ownerId)
        ? { kind: "collective", collectiveContextId: ownerId }
        : null
  const rekeyOne = (identity: SpaceCredentialIdentity) =>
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
      const computer = yield* local.current()
      const issuerStays = authorized.recipients.some(
        (recipient) =>
          recipient.computer.computerId === grant.record.issuer.computerId,
      )
      const elected = issuerStays
        ? grant.record.issuer.computerId
        : (installedHolder(
            state,
            new Set(
              authorized.recipients.map(
                (recipient) => recipient.computer.computerId,
              ),
            ),
          ) ?? authorized.durability.hostedAnchor.computerId)
      if (elected !== computer.computerId) return false
      const held = yield* newestHeld(identity, state, computer.computerId)
      if (held === null) return yield* refuseFleetCredential()
      const certified = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: identity.owner,
        computer,
      })
      yield* acquire({
        ...identity,
        credentialVersion:
          held.grant.factId === grant.factId
            ? grant.record.credentialVersion
            : grant.record.credentialVersion + 1,
        expectedGeneration: grant.record.revocationGeneration,
        subject: grant.record.subject,
        expiresAt: certified.identity.expiresAt,
        credential: Redacted.make(held.credential),
      })
      return true
    })
  const acquire = (
    input: SpaceCredentialIdentity & {
      readonly credentialVersion: number
      readonly expectedGeneration: number
      readonly subject: FleetSpaceCredentialGrantV2["subject"]
      readonly expiresAt: string
      readonly credential?: Redacted.Redacted<CustodyCredential>
      readonly status?: "active" | "revoked"
    },
  ) =>
    turn
      .withPermits(1)(
        Effect.gen(function* () {
          const identity: SpaceCredentialIdentity = {
            owner: input.owner,
            spaceId: input.spaceId,
            credentialId: input.credentialId,
          }
          const computer = yield* local.current()
          const authorized = yield* authority(
            identity,
            computer.computerId,
          ).pipe(credentialStage("space_credential_current_authority"))
          if (
            !authorized.authorizes(
              computer.computerId,
              SPACE_CREDENTIAL_GRANT_VERSION,
              "author",
            ) ||
            !authorized.recipients.some(
              (entry) => entry.computer.computerId === computer.computerId,
            )
          )
            return yield* refuseFleetCredential()
          const previous = (yield* history(identity)).grant
          if (
            previous !== null &&
            previous.record.revocationGeneration ===
              input.expectedGeneration + 1
          ) {
            if (
              previous.record.credentialVersion !== input.credentialVersion ||
              previous.record.expiresAt !== input.expiresAt ||
              previous.record.status !== (input.status ?? "active") ||
              !same(previous.record.subject, input.subject) ||
              previous.record.policyDigest !== authorized.policyDigest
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
          const issuer = yield* facts.resolveCurrentCertifiedComputerAuthor({
            context: input.owner,
            computer,
          })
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
            policyRevision: authorized.policy.revision,
            policyDigest: authorized.policyDigest,
            lawFrontierDigest:
              authorized.law.seat.lawFrontier.lawFrontierDigest,
            issuer: computer,
            issuerCertificateFrontierId: issuer.frontierId,
            issuerCertificateFingerprint: issuer.identity.signingKeyFingerprint,
            recipients: authorized.recipients,
            durability: authorized.durability,
            providerRevocation: "not_requested",
            issuedAt: authorized.at,
            expiresAt: input.expiresAt,
          })
          if (
            record.expiresAt > issuer.identity.expiresAt ||
            record.recipients.some(
              (recipient) =>
                !authorized.authorizes(
                  recipient.computer.computerId,
                  SPACE_CREDENTIAL_ENVELOPE_VERSION,
                  "read",
                ),
            )
          )
            return yield* refuseFleetCredential()
          const credential =
            record.status === "revoked"
              ? null
              : input.credential !== undefined
                ? yield* Schema.decodeUnknownEffect(CustodyCredentialSchema, {
                    onExcessProperty: "error",
                  })(Redacted.value(input.credential))
                : previous !== null &&
                    previous.record.status === "active" &&
                    previous.record.credentialVersion ===
                      record.credentialVersion
                  ? yield* load(identity, previous)
                  : yield* refuseFleetCredential()
          if (credential !== null && credential.type !== record.subject.kind)
            return yield* refuseFleetCredential()
          const published = yield* publish({
            owner: input.owner,
            scope: scope(input.spaceId),
            family: "space_law",
            version: SPACE_CREDENTIAL_GRANT_VERSION,
            recordRef: spaceCredentialRecordRef(input.credentialId),
            record,
            parents: [
              ...record.recipients.map((recipient) => recipient.keyFactId),
              ...(record.previousFactId === null
                ? []
                : [record.previousFactId]),
            ],
          })
          const grant = { factId: published.envelope.factId, record }
          if (credential !== null) {
            yield* save(identity, grant, credential)
            yield* sealMissing(identity)
            yield* install(identity)
            yield* retain(identity)
          }
          return { grantFactId: grant.factId }
        }),
      )
      .pipe(credentialStage("space_credential_acquire"))
  const offerRecipientKey = (owner: FleetOwnerRef) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const certified = yield* facts
        .resolveCurrentCertifiedComputerAuthor({ context: owner, computer })
        .pipe(
          Effect.map((found) => found.identity),
          Effect.catch((cause) =>
            cause.code === "projection_missing"
              ? Effect.succeed(null)
              : Effect.fail(cause),
          ),
        )
      if (certified === null) return false
      const held = yield* keys.current(owner, computer.computerId)
      if (
        held !== null &&
        held.record.status === "active" &&
        held.record.certificateGeneration === certified.generation &&
        held.record.certificateFingerprint === certified.signingKeyFingerprint
      )
        return false
      yield* keys.prepare({
        owner,
        expectedGeneration: held?.record.generation ?? 0,
        expiresAt: certified.expiresAt,
      })
      return true
    })
  return {
    offerRecipientKey,
    rekey: () =>
      Effect.gen(function* () {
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
            yield* offerRecipientKey(owner).pipe(
              Effect.tapError((cause) =>
                Effect.logWarning(
                  "This computer could not renew its key for the Space credentials it holds; the next convergence tries again.",
                  cause,
                ),
              ),
              Effect.orElseSucceed(() => false),
            )
        }
        let rekeyed = 0
        for (const row of held) {
          const owner = ownerOfId(row.ownerId)
          if (owner === null) continue
          const done = yield* rekeyOne({
            owner,
            spaceId: row.spaceId,
            credentialId: row.credentialId,
          }).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning(
                "A Space credential could not be sealed again for the current computers; the next convergence tries again.",
                cause,
              ),
            ),
            Effect.orElseSucceed(() => false),
          )
          if (done) rekeyed += 1
        }
        return rekeyed
      }),
    current: (identity: SpaceCredentialIdentity) =>
      current(identity).pipe(
        Effect.map((state) => ({
          factId: state.grant.factId,
          record: state.grant.record,
        })),
        credentialStage("space_credential_current"),
      ),
    latest: (identity: SpaceCredentialIdentity) =>
      history(identity).pipe(
        Effect.map((state) => state.grant),
        credentialStage("space_credential_latest"),
      ),
    missingRecipientKeys: (identity: SpaceCredentialIdentity) =>
      missingRecipientKeys(identity).pipe(
        credentialStage("space_credential_missing_recipient_keys"),
      ),
    acquire,
    sealMissing: (identity: SpaceCredentialIdentity) =>
      turn
        .withPermits(1)(sealMissing(identity))
        .pipe(credentialStage("space_credential_seal")),
    install: (identity: SpaceCredentialIdentity) =>
      turn
        .withPermits(1)(install(identity))
        .pipe(credentialStage("space_credential_install")),
    retain: (identity: SpaceCredentialIdentity) =>
      turn
        .withPermits(1)(retain(identity))
        .pipe(credentialStage("space_credential_retain")),
    inspect: (identity: SpaceCredentialIdentity) =>
      inspect(identity).pipe(credentialStage("space_credential_inspect")),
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
