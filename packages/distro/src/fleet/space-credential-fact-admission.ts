import {
  SPACE_CREDENTIAL_GRANT_VERSION,
  SPACE_CREDENTIAL_ENVELOPE_VERSION,
  SPACE_CREDENTIAL_RECEIPT_VERSION,
  FleetSpaceCredentialEnvelopeV2Schema,
  FleetSpaceCredentialGrantV2Schema,
  FleetSpaceCredentialReceiptSchema,
  FleetSpaceCredentialRecordSchema,
} from "@outer/gate/contracts/fleet-space-credential"
import {
  FLEET_CREDENTIAL_RECIPIENT_VERSION,
  FleetCredentialRecipientSchema,
  FleetPersonAccountEnvelopeSchema,
  FleetPersonAccountGrantSchema,
  FleetPersonAccountReceiptSchema,
  FleetPersonAccountRecordSchema,
  PERSON_ACCOUNT_ENVELOPE_VERSION,
  PERSON_ACCOUNT_GRANT_VERSION,
  PERSON_ACCOUNT_RECEIPT_VERSION,
  PERSON_ACCOUNT_RECORD_VERSIONS,
} from "@outer/gate/contracts/fleet-space-credential-custody"
import {
  FleetFactPayloadTypeSchema,
  FleetFactEnvelopeTypeSchema,
  FLEET_FACT_REGISTRY_VERSION,
  FLEET_FACT_ENTITLEMENT_SCHEMA_VERSION,
  FLEET_FACT_AUTHOR_POLICY_SCHEMA_VERSION,
  FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
  FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
  FleetEd25519Verifier,
  fleetOwnerFactScope,
  fleetFactScopeOwner,
  fleetOwnerRefId,
  FleetFactAuthorPolicySchema,
  FleetFactEntitlementSchema,
  canonicalFleetFactPayloadBytes,
  type FleetOwnerRef,
  type FleetFactScope,
  type FleetFactJsonValue,
  type FleetFactAuthorPolicyRef,
  type FleetFactEntitlementRef,
} from "@outer/gate/contracts/fleet-fact"
import { RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX } from "@outer/gate/contracts/runtime-rpc"
import { fleetOwnerPublicAdmissionAuthority } from "@outer/gate/contracts/fleet-owner-public-authority"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  outerFleetFacts,
  outerFleetFactFrontierMembers,
} from "#outer/database/fleet-fact-schema"
import { Clock, Data, Effect, Schema } from "effect"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  FleetFactAdmissionRegistryError,
  type FleetFactFamilyContribution,
} from "#outer/fleet/fact-admission-registry"
import {
  digestValue,
  factRef,
  makeFrontier,
} from "#outer/fleet/task-seat-birth-authority"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

export class FleetCredentialCustodyError extends Data.TaggedError(
  "FleetCredentialCustodyError",
)<{
  readonly message: string
  readonly stage?: string
  readonly failureKind?: "schema_refused" | "operation_refused"
}> {}
export const credentialStage =
  (stage: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((error) =>
        error instanceof FleetCredentialCustodyError &&
        error.stage !== undefined
          ? error
          : new FleetCredentialCustodyError({
              message: `The exact credential authority operation was refused at ${stage}.`,
              stage,
              failureKind: Schema.isSchemaError(error)
                ? "schema_refused"
                : "operation_refused",
            }),
      ),
    )
export const refuseFleetCredential = () =>
  Effect.fail(
    new FleetCredentialCustodyError({
      message:
        "Current Space credential custody, recipient or generation authority refused this operation.",
    }),
  )
export const SPACE_CREDENTIAL_REF_PREFIX = "space-credential:"
export const spaceCredentialRecordRef = (credentialId: string) =>
  `${SPACE_CREDENTIAL_REF_PREFIX}${credentialId}`
export const isSpaceCredentialRecordVersion = (version: string) =>
  [
    SPACE_CREDENTIAL_GRANT_VERSION,
    SPACE_CREDENTIAL_ENVELOPE_VERSION,
    SPACE_CREDENTIAL_RECEIPT_VERSION,
  ].includes(version)
export const credentialRecipientRecordRef = (computerId: string) =>
  `credential-recipient:${computerId}`
const PERSON_ACCOUNT_REF_PREFIX = RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX
export const personAccountRecordRef = (accountId: string) =>
  `${PERSON_ACCOUNT_REF_PREFIX}${accountId}`
const isPersonAccountRecordVersion = (version: string) =>
  PERSON_ACCOUNT_RECORD_VERSIONS.includes(version)
const separateStreamVersion = (version: string) =>
  isSpaceCredentialRecordVersion(version) ||
  isPersonAccountRecordVersion(version)

const readCredentialObjectViews = (input: {
  readonly database: SqliteGatewayDatabase["Service"]
  readonly facts: FleetFactRepository["Service"]
  readonly scope: FleetFactScope
  readonly recordFamily: "fleet_trust" | "space_law"
  readonly recordRef: string
}) =>
  Effect.gen(function* () {
    const owner = fleetFactScopeOwner(input.scope)
    const scopeId =
      owner === null
        ? input.scope.kind === "space"
          ? input.scope.space.spaceId
          : ""
        : fleetOwnerRefId(owner)
    const revisions = yield* input.database.db
      .selectDistinct({ lawFrontierDigest: outerFleetFacts.lawFrontierDigest })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(outerFleetFacts.scopeIdentityId, scopeId),
          eq(outerFleetFacts.recordFamily, input.recordFamily),
          eq(outerFleetFacts.recordRef, input.recordRef),
        ),
      )
      .limit(65)
    if (revisions.length > 64) return yield* refuseFleetCredential()
    const views = yield* Effect.forEach(revisions, (revision) =>
      Effect.gen(function* () {
        const view = yield* input.facts.resolveCurrentObjectProjection({
          scope: input.scope,
          recordFamily: input.recordFamily,
          recordRef: input.recordRef,
          lawFrontierDigest: revision.lawFrontierDigest,
        })
        if (view.gaps.length !== 0) return yield* refuseFleetCredential()
        return view
      }),
    )
    return views
  })

export const readConcurrentCredentialObjectViews = (
  input: Parameters<typeof readCredentialObjectViews>[0],
) =>
  Effect.gen(function* () {
    if (input.scope.kind !== "space" || input.recordFamily !== "space_law")
      return yield* refuseFleetCredential()
    const rows = yield* input.database.db
      .select({
        factId: outerFleetFacts.factId,
        frontierId: outerFleetFactFrontierMembers.frontierId,
      })
      .from(outerFleetFacts)
      .leftJoin(
        outerFleetFactFrontierMembers,
        eq(outerFleetFacts.factId, outerFleetFactFrontierMembers.factId),
      )
      .where(
        and(
          eq(outerFleetFacts.scopeKind, "space"),
          eq(outerFleetFacts.scopeIdentityId, input.scope.space.spaceId),
          eq(outerFleetFacts.recordFamily, input.recordFamily),
          eq(outerFleetFacts.recordRef, input.recordRef),
        ),
      )
      .limit(4097)
    if (rows.length > 4096 || rows.some((row) => row.frontierId === null))
      return yield* refuseFleetCredential()
    const frontierIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.frontierId === null ? [] : [row.frontierId],
        ),
      ),
    ]
    const views = yield* Effect.forEach(frontierIds, (frontierId) =>
      Effect.gen(function* () {
        const view = yield* input.facts.resolveFrontier({ frontierId })
        if (view.gaps.length !== 0) return yield* refuseFleetCredential()
        return {
          ...view,
          objectFacts: view.facts.filter(
            (fact) =>
              fact.recordFamily === input.recordFamily &&
              fact.recordRef === input.recordRef &&
              canonicalJson(fact.envelope.payload.scope) ===
                canonicalJson(input.scope),
          ),
        }
      }),
    )
    const covered = new Set(
      views.flatMap((view) => view.objectFacts.map((fact) => fact.factId)),
    )
    if (rows.some((row) => !covered.has(row.factId)))
      return yield* refuseFleetCredential()
    return views
  })

export const readCredentialObjectFacts = (
  input: Parameters<typeof readCredentialObjectViews>[0],
) =>
  readCredentialObjectViews(input).pipe(
    Effect.map((views) => [
      ...new Map(
        views
          .flatMap((view) => view.objectFacts)
          .map((fact) => [fact.factId, fact]),
      ).values(),
    ]),
  )

const contribution = (
  recordFamily: "fleet_trust" | "space_law",
  recordSchemaVersion: string,
  payloadSchema: Schema.Top,
): FleetFactFamilyContribution => ({
  recordFamily,
  recordSchemaVersion,
  payloadSchema,
  validate: ({ envelope, expectedContext }) =>
    Effect.gen(function* () {
      const payload = envelope.payload
      if (
        payload.payload.kind !== "inline" ||
        canonicalJson(payload.author.owner) !== canonicalJson(expectedContext)
      )
        return yield* refuseFleetCredential()
      if (isPersonAccountRecordVersion(recordSchemaVersion)) {
        const record = yield* Schema.decodeUnknownEffect(
          FleetPersonAccountRecordSchema,
          { onExcessProperty: "error" },
        )(payload.payload.value)
        const binding = "header" in record ? record.header : record
        const parents =
          "header" in record
            ? [record.header.grantFactId, record.header.recipient.keyFactId]
            : record.schemaVersion === PERSON_ACCOUNT_GRANT_VERSION
              ? [
                  ...record.recipients.map((recipient) => recipient.keyFactId),
                  ...(record.previousFactId === null
                    ? []
                    : [record.previousFactId]),
                ]
              : [
                  record.grantFactId,
                  ...(record.installedEnvelopeFactId === null
                    ? []
                    : [record.installedEnvelopeFactId]),
                ]
        if (
          binding.schemaVersion !== recordSchemaVersion ||
          canonicalJson(binding.owner) !== canonicalJson(expectedContext) ||
          binding.issuer.computerId !== payload.author.computer.computerId ||
          canonicalJson(payload.scope) !==
            canonicalJson(fleetOwnerFactScope(expectedContext)) ||
          payload.recordRef !== personAccountRecordRef(binding.accountId) ||
          parents.some(
            (factId) =>
              !payload.causalParents.some((parent) => parent.factId === factId),
          )
        )
          return yield* refuseFleetCredential()
      } else if (isSpaceCredentialRecordVersion(recordSchemaVersion)) {
        const record = yield* Schema.decodeUnknownEffect(
          FleetSpaceCredentialRecordSchema,
          { onExcessProperty: "error" },
        )(payload.payload.value)
        const binding = "header" in record ? record.header : record
        const parents =
          "header" in record
            ? [record.header.grantFactId, record.header.recipient.keyFactId]
            : record.schemaVersion === SPACE_CREDENTIAL_GRANT_VERSION
              ? [
                  ...record.recipients.map((recipient) => recipient.keyFactId),
                  ...(record.previousFactId === null
                    ? []
                    : [record.previousFactId]),
                ]
              : [record.grantFactId, ...record.envelopeFactIds]
        if (
          binding.schemaVersion !== recordSchemaVersion ||
          canonicalJson(binding.owner) !== canonicalJson(expectedContext) ||
          binding.issuer.computerId !== payload.author.computer.computerId ||
          payload.scope.kind !== "space" ||
          payload.scope.space.spaceId !== binding.spaceId ||
          payload.recordRef !==
            spaceCredentialRecordRef(binding.credentialId) ||
          parents.some(
            (factId) =>
              !payload.causalParents.some((parent) => parent.factId === factId),
          )
        )
          return yield* refuseFleetCredential()
      } else {
        const record = yield* Schema.decodeUnknownEffect(
          FleetCredentialRecipientSchema,
          { onExcessProperty: "error" },
        )(payload.payload.value)
        if (
          canonicalJson(record.owner) !== canonicalJson(expectedContext) ||
          canonicalJson(payload.scope) !==
            canonicalJson(fleetOwnerFactScope(expectedContext)) ||
          record.computer.computerId !== payload.author.computer.computerId ||
          payload.recordRef !==
            credentialRecipientRecordRef(record.computer.computerId) ||
          (record.previousFactId !== null &&
            !payload.causalParents.some(
              (parent) => parent.factId === record.previousFactId,
            ))
        )
          return yield* refuseFleetCredential()
      }
      return undefined
    }).pipe(
      Effect.mapError(
        () =>
          new FleetFactAdmissionRegistryError({
            code: "domain_refused",
            message:
              "The signed Space credential record does not satisfy its exact registered authority contract.",
          }),
      ),
    ),
})
export const fleetSpaceCredentialContributions: ReadonlyArray<FleetFactFamilyContribution> =
  [
    contribution(
      "space_law",
      SPACE_CREDENTIAL_GRANT_VERSION,
      FleetSpaceCredentialGrantV2Schema,
    ),
    contribution(
      "space_law",
      SPACE_CREDENTIAL_ENVELOPE_VERSION,
      FleetSpaceCredentialEnvelopeV2Schema,
    ),
    contribution(
      "space_law",
      SPACE_CREDENTIAL_RECEIPT_VERSION,
      FleetSpaceCredentialReceiptSchema,
    ),
    contribution(
      "fleet_trust",
      FLEET_CREDENTIAL_RECIPIENT_VERSION,
      FleetCredentialRecipientSchema,
    ),
    contribution(
      "fleet_trust",
      PERSON_ACCOUNT_GRANT_VERSION,
      FleetPersonAccountGrantSchema,
    ),
    contribution(
      "fleet_trust",
      PERSON_ACCOUNT_ENVELOPE_VERSION,
      FleetPersonAccountEnvelopeSchema,
    ),
    contribution(
      "fleet_trust",
      PERSON_ACCOUNT_RECEIPT_VERSION,
      FleetPersonAccountReceiptSchema,
    ),
  ]

const deriveFleetCredentialFactAuthority = (input: {
  readonly owner: FleetOwnerRef
  readonly computer: { readonly computerId: string }
  readonly scope: FleetFactScope
  readonly family: "fleet_trust" | "space_law"
  readonly version: string
  readonly certificateFingerprint: string
  readonly originalAuthorPolicy: FleetFactAuthorPolicyRef
  readonly originalEntitlement: FleetFactEntitlementRef
  readonly signedRecordDigest: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly certificateExpiresAt: string
}) =>
  Effect.gen(function* () {
    if (
      input.originalAuthorPolicy.lawFrontierDigest !==
        input.originalEntitlement.lawFrontierDigest ||
      input.expiresAt > input.certificateExpiresAt ||
      input.expiresAt <= input.issuedAt
    )
      return yield* refuseFleetCredential()
    const authorityId = (yield* digestValue({
      domain: "outer.fleet-space-credential-authority.v1",
      owner: input.owner,
      computer: input.computer,
      scope: input.scope,
      family: input.family,
      version: input.version,
      certificate: input.certificateFingerprint,
      originalAuthorPolicy: input.originalAuthorPolicy,
      originalEntitlement: input.originalEntitlement,
      signedRecordDigest: input.signedRecordDigest,
    })).slice(7)
    const policyBody = {
      schemaVersion: FLEET_FACT_AUTHOR_POLICY_SCHEMA_VERSION,
      policyId: `fleet-author-policy:credential:${authorityId}`,
      revision: 1,
      scope: input.scope,
      recordFamily: input.family,
      domainOwner: fleetOwnerRefId(input.owner),
      requiredAssuranceKinds: ["domain_verified"],
      lawFrontierDigest: input.originalAuthorPolicy.lawFrontierDigest,
      activeFrom: input.issuedAt,
      retiredAt: null,
    }
    const policy = yield* Schema.decodeUnknownEffect(
      FleetFactAuthorPolicySchema,
    )({ ...policyBody, policyDigest: yield* digestValue(policyBody) })
    const entitlementBody = {
      schemaVersion: FLEET_FACT_ENTITLEMENT_SCHEMA_VERSION,
      entitlementId: `fleet-entitlement:credential:${authorityId}`,
      revision: 1,
      subjectComputer: input.computer,
      scope: input.scope,
      recordFamilies: [input.family],
      blobAccess: "none",
      lawFrontierDigest: input.originalEntitlement.lawFrontierDigest,
      revocationFrontierDigest:
        input.originalEntitlement.revocationFrontierDigest,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    }
    const entitlement = yield* Schema.decodeUnknownEffect(
      FleetFactEntitlementSchema,
    )({
      ...entitlementBody,
      entitlementDigest: yield* digestValue(entitlementBody),
    })
    return { policy, entitlement }
  })

export const publishFleetCredentialFact = (input: {
  readonly owner: FleetOwnerRef
  readonly spaceId?: string
  readonly scope: FleetFactScope
  readonly family: "fleet_trust" | "space_law"
  readonly version: string
  readonly recordRef: string
  readonly record: FleetFactJsonValue
  readonly parents: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const facts = yield* FleetFactRepository
    const verifier = yield* FleetEd25519Verifier
    const computer = yield* (yield* LocalComputerIdentity).current()
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    if (
      input.scope.kind === "space" &&
      input.spaceId !== undefined &&
      input.spaceId !== input.scope.space.spaceId
    )
      return yield* refuseFleetCredential()
    const ownerAuthority = yield* (yield* FleetOwnerPublicAuthority)
      .resolve({
        owner: input.owner,
        at,
        spaceId:
          input.scope.kind === "space"
            ? input.scope.space.spaceId
            : input.spaceId,
      })
      .pipe(credentialStage("fact_owner_authority"))
    const certified = yield* facts.resolveCurrentCertifiedComputerAuthor({
      context: input.owner,
      computer,
    })
    const author = yield* (yield* CertifiedComputerAuthorLifecycle)
      .resolveLocalAuthor({
        computer,
        lawFrontierDigest: certified.lawFrontierDigest,
        issuedAt: at,
        expiresAt: new Date(Date.parse(at) + 1).toISOString(),
        signatureDomain: "outer.fleet-space-credential-fact.v1",
      })
      .pipe(credentialStage("fact_local_author"))
    if (canonicalJson(author.identity) !== canonicalJson(certified.identity))
      return yield* refuseFleetCredential()
    const streamId = `stream:credential:${(yield* digestValue({ owner: input.owner, computer, scope: input.scope, family: input.family, ref: input.recordRef, ...(separateStreamVersion(input.version) ? { version: input.version } : {}) })).slice(7)}`
    const head = yield* facts.readAuthorStreamHead({
      scope: input.scope,
      author: author.identity.author,
      streamId,
    })
    const parents = [
      ...new Set([...input.parents, ...(head === null ? [] : [head.factId])]),
    ].sort()
    if (parents.length > 256) return yield* refuseFleetCredential()
    const recordBytes = new TextEncoder().encode(canonicalJson(input.record))
    if (recordBytes.byteLength > 65536) return yield* refuseFleetCredential()
    const extended = isSpaceCredentialRecordVersion(input.version)
      ? yield* Schema.decodeUnknownEffect(FleetSpaceCredentialRecordSchema, {
          onExcessProperty: "error",
        })(input.record)
      : isPersonAccountRecordVersion(input.version)
        ? yield* Schema.decodeUnknownEffect(FleetPersonAccountRecordSchema, {
            onExcessProperty: "error",
          })(input.record)
        : null
    const record =
      extended !== null
        ? "header" in extended
          ? extended.header
          : extended
        : yield* Schema.decodeUnknownEffect(FleetCredentialRecipientSchema)(
            input.record,
          )
    const { policy, entitlement } = yield* deriveFleetCredentialFactAuthority({
      owner: input.owner,
      computer,
      scope: input.scope,
      family: input.family,
      version: input.version,
      certificateFingerprint: author.identity.signingKeyFingerprint,
      originalAuthorPolicy: author.authority.authorPolicy,
      originalEntitlement: author.authority.entitlement,
      signedRecordDigest: yield* verifier.sha256(recordBytes),
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
      certificateExpiresAt: author.identity.expiresAt,
    })
    const payload = yield* Schema.decodeUnknownEffect(
      FleetFactPayloadTypeSchema,
    )({
      schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
      registryVersion: FLEET_FACT_REGISTRY_VERSION,
      scope: input.scope,
      recordFamily: input.family,
      recordSchemaVersion: input.version,
      recordRef: input.recordRef,
      payload: {
        kind: "inline",
        value: input.record,
        canonicalBytes: recordBytes.byteLength,
        contentDigest: yield* verifier.sha256(recordBytes),
      },
      author: author.identity.author,
      authorPolicy: {
        policyId: policy.policyId,
        revision: policy.revision,
        policyDigest: policy.policyDigest,
        lawFrontierDigest: policy.lawFrontierDigest,
      },
      entitlement: {
        entitlementId: entitlement.entitlementId,
        revision: entitlement.revision,
        entitlementDigest: entitlement.entitlementDigest,
        lawFrontierDigest: entitlement.lawFrontierDigest,
        revocationFrontierDigest: entitlement.revocationFrontierDigest,
      },
      assurance: {
        kind: "domain_verified",
        basisRef: input.recordRef,
        basisDigest: yield* verifier.sha256(recordBytes),
        verifierComputer: computer,
        observedAt: at,
      },
      retention: author.authority.retention,
      causalParents: parents.map(factRef),
      stream: {
        streamId,
        sequence: (head?.payload.stream.sequence ?? 0) + 1,
        previousFact: head === null ? null : factRef(head.factId),
      },
      observedAt: at,
      effectiveAt: at,
      authoredAt: at,
    }).pipe(credentialStage("fact_payload_schema"))
    const payloadDigest = yield* verifier.sha256(
      yield* canonicalFleetFactPayloadBytes(payload),
    )
    const envelope = yield* Schema.decodeUnknownEffect(
      FleetFactEnvelopeTypeSchema,
    )({
      schemaVersion: FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
      factId: payloadDigest,
      payloadDigest,
      payload,
      signature: {
        algorithm: "Ed25519",
        keyId: author.identity.signingKey.keyId,
        signedPayloadSha256: payloadDigest,
        signatureMultibase: yield* author.signFleetFactPayload(payload),
      },
    })
    const frontier = yield* makeFrontier({
      previous: null,
      scope: input.scope,
      computer,
      lawFrontierDigest: payload.authorPolicy.lawFrontierDigest,
      entitlementFrontierDigest: payload.entitlement.lawFrontierDigest,
      observedAt: at,
      streamId,
      sequence: payload.stream.sequence,
      factId: envelope.factId,
    }).pipe(credentialStage("fact_frontier"))
    const admission = yield* fleetOwnerPublicAdmissionAuthority({
      authority: ownerAuthority,
      certifyingKeyId: author.identity.certifyingKeyId,
      computer: author.identity.author.computer,
      admittedAt: at,
    })
    yield* facts
      .admit({
        ...admission,
        envelope,
        frontier,
        certifiedAuthor: author.identity,
        expectedContext: input.owner,
        expectedComputer: computer,
        expectedScope: input.scope,
        admittedAt: at,
      })
      .pipe(credentialStage("fact_admission"))
    return { envelope, frontier }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof FleetCredentialCustodyError
        ? error
        : new FleetCredentialCustodyError({
            message: "The exact signed credential fact could not be admitted.",
          }),
    ),
  )
