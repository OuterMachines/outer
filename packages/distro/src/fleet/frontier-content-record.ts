import { and, eq } from "drizzle-orm"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import {
  FLEET_FRONTIER_CONTENT_RECEIPT_SCHEMA_VERSION,
  FLEET_FRONTIER_CONTENT_REQUEST_SCHEMA_VERSION,
  FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION,
  FleetFrontierContentEntrySchema,
  FleetFrontierContentObservationSchema,
  FleetFrontierContentReceiptSchema,
  FleetFrontierContentRequestSchema,
  type FleetFrontierContentObservation,
  type FleetFrontierContentRequest,
} from "@outer/gate/contracts/fleet-frontier-content"
import {
  FleetFactPayloadTypeSchema,
  FleetFactEnvelopeTypeSchema,
  FLEET_FACT_REGISTRY_VERSION,
  FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
  FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
  FleetEd25519Verifier,
  canonicalFleetFactPayloadBytes,
  canonicalFleetFactJsonBytes,
  canonicalFleetFactFrontierIdentityBytes,
  fleetOwnerFactScope,
  type FleetFactEnvelope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Context, Data, Effect, Layer, Schema, Semaphore } from "effect"
import {
  FleetFactRepository,
  type FleetFactProjectionInput,
} from "#outer/fleet/fact-repository"
import {
  FleetFactAdmissionRegistryError,
  type FleetFactFamilyContribution,
} from "#outer/fleet/fact-admission-registry"
import { FleetFrontierContent } from "#outer/fleet/frontier-content"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { verifyFrontierContentPolicy } from "#outer/fleet/frontier-content-policy"
import {
  digestValue,
  factRef,
  makeFrontier,
} from "#outer/fleet/task-seat-birth-authority"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  currentFolderCustodyFacts,
  currentFolderVersionFacts,
} from "#outer/folders/folder-entry"
import { spaceLawDigestBody } from "#outer/spaces/space-fleet-rules"
import * as Crypto from "@outer/utils/crypto"

export class FleetFrontierContentRecordError extends Data.TaggedError(
  "FleetFrontierContentRecordError",
)<{
  readonly code:
    | "authority_refused"
    | "request_conflict"
    | "observation_invalid"
    | "content_unverified"
    | "limit_exceeded"
  readonly message: string
  readonly cause?: unknown
}> {}
const refuse = (
  code: FleetFrontierContentRecordError["code"],
  message: string,
) => Effect.fail(new FleetFrontierContentRecordError({ code, message }))
const failure = (cause: unknown) =>
  cause instanceof FleetFrontierContentRecordError
    ? cause
    : new FleetFrontierContentRecordError({
        code: "observation_invalid",
        message:
          "The exact content observation could not be verified or admitted.",
        cause,
      })
const familyKey = (family: {
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}) => `${family.recordFamily}:${family.recordSchemaVersion}`
const frontierContentOperationIdentity = (
  request: FleetFrontierContentRequest,
) =>
  digestValue({
    owner: request.owner,
    space: request.space,
    requester: request.requester,
    acknowledgingComputer: request.acknowledgingComputer,
    pairId: request.pairId,
    requestId: request.requestId,
  })
const frontierContentObservationBasis = (
  observation: Pick<
    FleetFrontierContentObservation,
    | "request"
    | "policyDigest"
    | "entitlementFrontierDigest"
    | "retentionDigest"
    | "requiredContentDigest"
  >,
) => ({
  owner: observation.request.owner,
  space: observation.request.space,
  frontierId: observation.request.frontierId,
  acknowledgingComputer: observation.request.acknowledgingComputer,
  policyDigest: observation.policyDigest,
  entitlementFrontierDigest: observation.entitlementFrontierDigest,
  retentionDigest: observation.retentionDigest,
  requiredContentDigest: observation.requiredContentDigest,
})
const decodeFleetFrontierContentObservation = (envelope: FleetFactEnvelope) =>
  Schema.decodeUnknownEffect(FleetFrontierContentObservationSchema, {
    onExcessProperty: "error",
  })(
    envelope.payload.payload.kind === "inline"
      ? envelope.payload.payload.value
      : null,
  )

const validateFleetFrontierContentCoverage = (
  observation: FleetFrontierContentObservation,
  facts: ReadonlyArray<FleetFactProjectionInput>,
  database: SqliteGatewayDatabaseService,
) =>
  Effect.gen(function* () {
    for (const fact of facts) {
      const payload = fact.envelope.payload.payload
      if (payload.kind !== "inline") continue
      const version = fact.recordSchemaVersion
      if (version === FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION) {
        if (
          fact.recordFamily !== "retention" ||
          fact.envelope.payload.retention.class !== "standard"
        )
          return yield* refuse(
            "observation_invalid",
            "Observation metadata requires its exact standard-retention family and version.",
          )
        yield* Schema.decodeUnknownEffect(
          FleetFrontierContentObservationSchema,
          { onExcessProperty: "error" },
        )(payload.value)
      }
    }
    const folderVersions = yield* currentFolderVersionFacts(
      facts,
      database,
    ).pipe(
      Effect.mapError(
        () =>
          new FleetFrontierContentRecordError({
            code: "observation_invalid",
            message: "A Folder entry in the frontier is not an exact entry.",
          }),
      ),
    )
    const custodyVersions = yield* currentFolderCustodyFacts(
      facts,
      database,
    ).pipe(
      Effect.mapError(
        () =>
          new FleetFrontierContentRecordError({
            code: "observation_invalid",
            message: "A Folder entry in the frontier is not an exact entry.",
          }),
      ),
    )
    const observed = new Set(
      observation.requiredContent.map((entry) => entry.factId),
    )
    const required = facts.filter(
      (fact) =>
        folderVersions.has(fact.factId) ||
        (custodyVersions.has(fact.factId) && observed.has(fact.factId)),
    )
    if (
      canonicalJson(required.map((fact) => fact.factId).sort()) !==
      canonicalJson(observation.requiredContent.map((entry) => entry.factId))
    )
      return yield* refuse(
        "observation_invalid",
        "The observation omits or substitutes content from its exact admitted frontier.",
      )
    for (const fact of required) {
      const entry = observation.requiredContent.find(
        (value) => value.factId === fact.factId,
      )
      if (entry === undefined)
        return yield* refuse(
          "observation_invalid",
          "Required content is absent from the exact observation.",
        )
      if (
        entry.recordFamily !== fact.recordFamily ||
        entry.recordSchemaVersion !== fact.recordSchemaVersion
      )
        return yield* refuse(
          "observation_invalid",
          "A required content entry substituted its admitted family or version.",
        )
      const expectedDigest =
        folderVersions.get(fact.factId)?.manifestAddress ??
        (custodyVersions.has(fact.factId) ? fact.factId : undefined)
      if (
        expectedDigest === undefined ||
        entry.contentDigest !== expectedDigest ||
        canonicalJson(entry.retention) !==
          canonicalJson(fact.envelope.payload.retention)
      )
        return yield* refuse(
          "observation_invalid",
          "A content observation substituted a Folder version's manifest or retention.",
        )
    }
    return yield* Effect.void
  })

export const fleetFrontierContentObservationContribution: FleetFactFamilyContribution =
  {
    recordFamily: "retention",
    recordSchemaVersion: FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION,
    payloadSchema: FleetFrontierContentObservationSchema,
    validate: ({ envelope, expectedContext, frontier }) =>
      Effect.gen(function* () {
        const observation =
          yield* decodeFleetFrontierContentObservation(envelope)
        const payload = envelope.payload
        const verifier = yield* FleetEd25519Verifier
        if (
          canonicalJson(payload.author.owner) !==
            canonicalJson(expectedContext) ||
          canonicalJson(observation.request.owner) !==
            canonicalJson(expectedContext) ||
          payload.author.computer.computerId !==
            observation.request.acknowledgingComputer.computerId ||
          payload.scope.kind !== "space" ||
          payload.scope.space.spaceId !== observation.request.space.spaceId ||
          payload.recordRef !==
            `fleet-frontier-observation:${observation.operationId.slice(7)}` ||
          payload.retention.class !== "standard" ||
          payload.retention.requiredDurableCopies !== 1 ||
          payload.authorPolicy.policyDigest !== observation.policyDigest ||
          payload.authorPolicy.lawFrontierDigest !==
            observation.authorLawFrontierDigest ||
          payload.entitlement.lawFrontierDigest !==
            observation.authorLawFrontierDigest ||
          payload.authoredAt !== observation.observedAt ||
          payload.observedAt !== observation.observedAt ||
          frontier.streams.some(
            (stream) =>
              stream.contiguousFact !== null &&
              stream.contiguousFact.factId !== envelope.factId &&
              !payload.causalParents.some(
                (parent) => parent.factId === stream.contiguousFact?.factId,
              ),
          ) ||
          (payload.stream.previousFact !== null &&
            !payload.causalParents.some(
              (parent) => parent.factId === payload.stream.previousFact?.factId,
            )) ||
          observation.requiredContent.some(
            (entry) =>
              !payload.causalParents.some(
                (parent) => parent.factId === entry.factId,
              ),
          ) ||
          observation.operationId !==
            (yield* frontierContentOperationIdentity(observation.request)) ||
          observation.requestDigest !==
            (yield* digestValue(observation.request)) ||
          observation.requiredContentDigest !==
            (yield* digestValue(observation.requiredContent)) ||
          observation.retentionDigest !==
            (yield* digestValue(
              observation.requiredContent.map((entry) => ({
                factId: entry.factId,
                retention: entry.retention,
              })),
            )) ||
          observation.observationBasisDigest !==
            (yield* digestValue(
              frontierContentObservationBasis(observation),
            )) ||
          observation.acknowledgedFrontier.frontierId !==
            (yield* verifier.sha256(
              yield* canonicalFleetFactFrontierIdentityBytes(
                observation.acknowledgedFrontier,
              ),
            ))
        )
          return yield* refuse(
            "observation_invalid",
            "The signed observation differs from its exact owner, author, frontier, operation, policy or required-content commitments.",
          )
        return yield* Effect.void
      }).pipe(
        Effect.mapError(
          (cause) =>
            new FleetFactAdmissionRegistryError({
              code: "domain_refused",
              message:
                "Content observations require one exact signed and bounded retained-history contract.",
              cause,
            }),
        ),
      ),
  }

const makeFleetFrontierContentRecord = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const content = yield* FleetFrontierContent
  const owners = yield* FleetOwnerPublicAuthority
  const authors = yield* CertifiedComputerAuthorLifecycle
  const policies = yield* SpaceRepository
  const local = yield* LocalComputerIdentity
  const verifier = yield* FleetEd25519Verifier
  const crypto = yield* Crypto.Crypto
  const turns = yield* Semaphore.make(1)
  const resolveAuthority = (asked: {
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly frontierId: string
  }) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const computer = yield* local.current()
      const owner = yield* owners.resolve({
        owner: asked.owner,
        spaceId: asked.spaceId,
        at,
      })
      const policy = yield* policies.loadCurrentLaw(asked.spaceId)
      if (policy.replication.length === 0)
        return yield* refuse(
          "authority_refused",
          "Content observations require explicit signed replication law.",
        )
      const law = yield* verifyFrontierContentPolicy({
        database,
        facts,
        identity: owner.identity,
        owner: asked.owner,
        spaceId: asked.spaceId,
        at,
      })
      const view = yield* facts.resolveFrontier({
        frontierId: asked.frontierId,
      })
      if (
        view.gaps.length !== 0 ||
        view.frontier.gaps.length !== 0 ||
        view.frontier.scope.kind !== "space" ||
        view.frontier.scope.space.spaceId !== asked.spaceId
      )
        return yield* refuse(
          "authority_refused",
          "The exact owned and gap-free acknowledged frontier must already be admitted.",
        )
      const admissionBase = yield* facts.resolveCurrentObjectProjection({
        scope: view.frontier.scope,
        recordFamily: "seat",
        recordRef: law.seat.object.objectId,
        lawFrontierDigest: law.seat.lawFrontier.lawFrontierDigest,
      })
      const families = [
        ...new Set([
          ...view.facts.map(familyKey),
          ...(yield* facts.resolveFrontier({
            frontierId: admissionBase.frontier.frontierId,
          })).facts.map(familyKey),
          `retention:${FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION}`,
        ]),
      ].sort()
      const certified = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: asked.owner,
        computer,
      })
      const policyDigest = yield* digestValue(spaceLawDigestBody(policy))
      return {
        at,
        computer,
        owner,
        policy,
        policyDigest,
        law,
        view,
        admissionBase,
        families,
        certified,
      }
    })
  const checkAuthority = (
    request: FleetFrontierContentRequest,
    resolved: Effect.Success<ReturnType<typeof resolveAuthority>>,
  ) =>
    Effect.gen(function* () {
      const { at, computer, policy, view } = resolved
      if (computer.computerId !== request.acknowledgingComputer.computerId)
        return yield* refuse(
          "authority_refused",
          "Only the exact acknowledging computer may record this content observation.",
        )
      if (
        view.frontier.frontierId !== request.frontierId ||
        view.frontier.scope.kind !== "space" ||
        view.frontier.scope.space.spaceId !== request.space.spaceId
      )
        return yield* refuse(
          "authority_refused",
          "The exact owned and gap-free acknowledged frontier must already be admitted.",
        )
      if (
        view.facts.some(
          (fact) =>
            canonicalJson(fact.envelope.payload.author.owner) !==
              canonicalJson(request.owner) ||
            (canonicalJson(fact.envelope.payload.scope) !==
              canonicalJson(view.frontier.scope) &&
              canonicalJson(fact.envelope.payload.scope) !==
                canonicalJson(fleetOwnerFactScope(request.owner))),
        )
      )
        return yield* refuse(
          "authority_refused",
          "The acknowledged frontier contains facts outside the exact owner and Space disclosure scope.",
        )
      if (
        canonicalJson(resolved.families) !==
        canonicalJson(request.families.map(familyKey))
      )
        return yield* refuse(
          "authority_refused",
          "Disclosure requires every exact frontier metadata family, not merely its blob families.",
        )
      const permissions = yield* Effect.forEach(request.families, (selection) =>
        Effect.gen(function* () {
          const matches = (
            rule: (typeof policy.replication)[number],
            computerId: string,
          ) =>
            rule.subject.computer.computerId === computerId &&
            canonicalJson(rule.subject.owner) ===
              canonicalJson(request.owner) &&
            familyKey(rule) === familyKey(selection) &&
            rule.actions.includes("read") &&
            rule.expiresAt > at
          const requester = policy.replication.find(
            (rule) =>
              rule.ruleId === selection.ruleId &&
              matches(rule, request.requester.computerId),
          )
          const acknowledging = policy.replication.find((rule) =>
            matches(rule, request.acknowledgingComputer.computerId),
          )
          if (!requester || !acknowledging)
            return yield* refuse(
              "authority_refused",
              "Current policy refuses a disclosed frontier family for the requester or acknowledging computer.",
            )
          return { selection, requester, acknowledging }
        }),
      )
      return {
        at,
        computer,
        owner: resolved.owner,
        policy,
        policyDigest: resolved.policyDigest,
        law: resolved.law,
        view,
        admissionBase: resolved.admissionBase,
        permissions,
        certified: resolved.certified,
      }
    })
  const authorize = (request: FleetFrontierContentRequest) =>
    resolveAuthority({
      owner: request.owner,
      spaceId: request.space.spaceId,
      frontierId: request.frontierId,
    }).pipe(Effect.flatMap((resolved) => checkAuthority(request, resolved)))
  const receipt = (
    envelope: FleetFactEnvelope,
    disposition: "recorded" | "replayed",
  ) =>
    Effect.gen(function* () {
      const observation = yield* decodeFleetFrontierContentObservation(envelope)
      const certifiedAuthor = yield* facts.resolveCertifiedComputerAuthor({
        context: observation.request.owner,
        computer: observation.request.acknowledgingComputer,
        lawFrontierDigest: observation.authorLawFrontierDigest,
        atFrontierId: observation.authorFrontierId,
      })
      if (
        canonicalJson(certifiedAuthor.author) !==
        canonicalJson(envelope.payload.author)
      )
        return yield* refuse(
          "observation_invalid",
          "The historical receipt no longer has its exact admitted original author proof.",
        )
      const frontier = yield* makeFrontier({
        previous: (yield* facts.resolveFrontier({
          frontierId: observation.admissionBaseFrontierId,
        })).frontier,
        scope: envelope.payload.scope,
        computer: observation.request.acknowledgingComputer,
        lawFrontierDigest: envelope.payload.authorPolicy.lawFrontierDigest,
        entitlementFrontierDigest:
          envelope.payload.entitlement.lawFrontierDigest,
        observedAt: observation.observedAt,
        streamId: envelope.payload.stream.streamId,
        sequence: envelope.payload.stream.sequence,
        factId: envelope.factId,
      })
      const admitted = yield* facts.resolveFrontier({
        frontierId: frontier.frontierId,
      })
      if (
        !admitted.facts.some(
          (fact) =>
            fact.factId === envelope.factId &&
            canonicalJson(fact.envelope) === canonicalJson(envelope),
        )
      )
        return yield* refuse(
          "observation_invalid",
          "The exact signed observation was not durably admitted.",
        )
      return yield* Schema.decodeUnknownEffect(
        FleetFrontierContentReceiptSchema,
      )({
        schemaVersion: FLEET_FRONTIER_CONTENT_RECEIPT_SCHEMA_VERSION,
        disposition,
        currentCopyCredit: false,
        fact: envelope,
        frontier,
        certifiedAuthor,
      })
    })
  const record = (
    requestInput: FleetFrontierContentRequest,
    reauthorize: Effect.Effect<void, FleetFrontierContentRecordError>,
    resolved?: Effect.Success<ReturnType<typeof resolveAuthority>>,
  ) =>
    turns.withPermits(1)(
      Effect.gen(function* () {
        const request = yield* Schema.decodeUnknownEffect(
          FleetFrontierContentRequestSchema,
          { onExcessProperty: "error" },
        )(requestInput)
        yield* reauthorize
        const initial =
          resolved === undefined
            ? yield* authorize(request)
            : yield* checkAuthority(request, resolved)
        const operationId = yield* frontierContentOperationIdentity(request)
        const requestDigest = yield* digestValue(request)
        const recordRef = `fleet-frontier-observation:${operationId.slice(7)}`
        const existing = () =>
          Effect.gen(function* () {
            const stored = yield* database.db
              .select({ factId: outerFleetFacts.factId })
              .from(outerFleetFacts)
              .where(
                and(
                  eq(outerFleetFacts.scopeKind, "space"),
                  eq(outerFleetFacts.scopeIdentityId, request.space.spaceId),
                  eq(outerFleetFacts.recordFamily, "retention"),
                  eq(outerFleetFacts.recordRef, recordRef),
                ),
              )
              .limit(1)
              .get()
            if (stored === undefined) return null
            const projection = yield* facts.resolveCurrentObjectProjection({
              scope: initial.view.frontier.scope,
              recordFamily: "retention",
              recordRef,
            })
            const records = projection.objectFacts.filter(
              (fact) =>
                fact.recordSchemaVersion ===
                FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION,
            )
            if (records.length > 1)
              return yield* refuse(
                "request_conflict",
                "One observation operation has conflicting admitted completions.",
              )
            const prior = records[0]
            if (prior === undefined) return null
            const observation = yield* decodeFleetFrontierContentObservation(
              prior.envelope,
            )
            if (
              observation.requestDigest !== requestDigest ||
              canonicalJson(observation.request) !== canonicalJson(request)
            )
              return yield* refuse(
                "request_conflict",
                "An observation operation refuses altered canonical request bytes.",
              )
            return prior.envelope
          })
        const prior = yield* existing()
        if (prior !== null) {
          const replay = yield* receipt(prior, "replayed")
          yield* reauthorize
          yield* authorize(request)
          return replay
        }
        if (
          initial.policy.revision !== request.expectedPolicyRevision ||
          initial.policyDigest !== request.expectedPolicyDigest ||
          request.issuedAt > initial.at ||
          request.expiresAt <= initial.at
        )
          return yield* refuse(
            "authority_refused",
            "A fresh observation requires the exact current requested policy and live request interval.",
          )
        const metadata = initial.policy.replication.find(
          (rule) =>
            rule.recordFamily === "retention" &&
            rule.recordSchemaVersion ===
              FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION &&
            rule.subject.computer.computerId === initial.computer.computerId &&
            canonicalJson(rule.subject.owner) ===
              canonicalJson(request.owner) &&
            rule.actions.includes("author") &&
            rule.actions.includes("read") &&
            rule.expiresAt > initial.at &&
            rule.retention.class === "standard" &&
            rule.retention.requiredDurableCopies === 1,
        )
        if (!metadata)
          return yield* refuse(
            "authority_refused",
            "Current law must explicitly authorize standard-retention observation authorship without recursive blob custody.",
          )
        const verified = yield* content.acknowledge({
          owner: request.owner,
          spaceId: request.space.spaceId,
          frontierId: request.frontierId,
        })
        const requiredContent = yield* Schema.decodeUnknownEffect(
          Schema.Array(FleetFrontierContentEntrySchema),
        )(
          verified.requiredContent.map((entry) => ({
            factId: entry.factId,
            recordFamily: entry.recordFamily,
            recordSchemaVersion: entry.recordSchemaVersion,
            contentDigest: entry.contentDigest,
            contentBytes: entry.contentBytes,
            retention: entry.retention,
            copies: entry.copyEvidence,
          })),
        )
        const stable = (state: typeof initial) =>
          canonicalJson({
            policyDigest: state.policyDigest,
            law: state.law.binding,
            computer: state.computer,
            certified: state.certified,
            frontier: state.view.frontier,
            admissionBase: state.admissionBase.frontier,
            facts: state.view.facts.map((fact) => fact.factId).sort(),
          })
        const observedAt = verified.acknowledgement.acknowledgedAt
        const observationValidUntil = [
          request.expiresAt,
          metadata.expiresAt,
          initial.certified.identity.expiresAt,
          ...initial.permissions.flatMap((permission) => [
            permission.requester.expiresAt,
            permission.acknowledging.expiresAt,
          ]),
        ].sort()[0]!
        if (observationValidUntil <= observedAt)
          return yield* refuse(
            "authority_refused",
            "The authorizing interval ended before complete byte verification.",
          )
        const retentionDigest = yield* digestValue(
          requiredContent.map((entry) => ({
            factId: entry.factId,
            retention: entry.retention,
          })),
        )
        const body = {
          schemaVersion: FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION,
          operationId,
          requestDigest,
          request,
          authorFrontierId: initial.certified.frontierId,
          admissionBaseFrontierId: initial.admissionBase.frontier.frontierId,
          authorLawFrontierDigest: initial.certified.lawFrontierDigest,
          requiredContentDigest: yield* digestValue(requiredContent),
          acknowledgedFrontier: initial.view.frontier,
          policyDigest: initial.policyDigest,
          policyRevision: initial.policy.revision,
          metadataRuleId: metadata.ruleId,
          entitlementFrontierDigest:
            initial.view.frontier.entitlementFrontierDigest,
          retentionDigest,
          requiredContent,
          factComplete: true,
          contentComplete: true,
          achievedDurableCopies: verified.acknowledgement.achievedDurableCopies,
          observedAt,
          observationValidUntil,
        }
        const observation = yield* Schema.decodeUnknownEffect(
          FleetFrontierContentObservationSchema,
        )({
          ...body,
          observationBasisDigest: yield* digestValue(
            frontierContentObservationBasis(body),
          ),
        })
        yield* validateFleetFrontierContentCoverage(
          observation,
          initial.view.facts,
          database,
        )
        return yield* withSqliteTransaction(
          Effect.gen(function* () {
            yield* reauthorize
            if (stable(yield* authorize(request)) !== stable(initial))
              return yield* refuse(
                "authority_refused",
                "Observation authority changed before the durable append.",
              )
            const raced = yield* existing()
            if (raced !== null) return yield* receipt(raced, "replayed")
            const author = yield* authors.resolveLocalAuthor({
              computer: initial.computer,
              lawFrontierDigest: initial.certified.lawFrontierDigest,
              signatureDomain: "outer.fleet.frontier-content-observation.v1",
              issuedAt: observedAt,
              expiresAt: observationValidUntil,
            })
            if (
              canonicalJson(author.identity) !==
              canonicalJson(initial.certified.identity)
            )
              return yield* refuse(
                "authority_refused",
                "The actual signer differs from the verified current author.",
              )
            const streamId = `stream:frontier-observations:${(yield* digestValue({ owner: request.owner, space: request.space, computer: initial.computer })).slice(7)}`
            const head = yield* facts.readAuthorStreamHead({
              scope: initial.view.frontier.scope,
              author: author.identity.author,
              streamId,
            })
            const retentionBody = {
              policyId: `retention:frontier-observation:${(yield* digestValue({ ruleId: metadata.ruleId, policyDigest: initial.policyDigest })).slice(7)}`,
              revision: initial.policy.revision,
              class: "standard",
              requiredDurableCopies: 1,
              retainUntil:
                metadata.retention.retainForMillis === null
                  ? null
                  : new Date(
                      Date.parse(observedAt) +
                        metadata.retention.retainForMillis,
                    ).toISOString(),
            }
            const entitlementDigest = yield* digestValue({
              operationId,
              policyDigest: initial.policyDigest,
              metadataRuleId: metadata.ruleId,
              observedAt,
              observationValidUntil,
            })
            const parents = [
              ...new Set([
                ...requiredContent.map((entry) => entry.factId),
                ...initial.view.frontier.streams.flatMap((stream) =>
                  stream.contiguousFact === null
                    ? []
                    : [stream.contiguousFact.factId],
                ),
                ...initial.admissionBase.frontier.streams.flatMap((stream) =>
                  stream.contiguousFact === null
                    ? []
                    : [stream.contiguousFact.factId],
                ),
                ...(initial.law.binding.authorStreamHead.factRef === null
                  ? []
                  : [initial.law.binding.authorStreamHead.factRef]),
                ...(head === null ? [] : [head.factId]),
              ]),
            ]
              .sort()
              .map(factRef)
            if (parents.length > 256)
              return yield* refuse(
                "limit_exceeded",
                "The exact admitted observation base exceeds the bounded causal-parent budget.",
              )
            const observationBytes =
              yield* canonicalFleetFactJsonBytes(observation)
            const payload = yield* Schema.decodeUnknownEffect(
              FleetFactPayloadTypeSchema,
            )({
              schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
              registryVersion: FLEET_FACT_REGISTRY_VERSION,
              scope: initial.view.frontier.scope,
              recordFamily: "retention",
              recordSchemaVersion: FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION,
              recordRef,
              payload: {
                kind: "inline",
                value: observation,
                canonicalBytes: observationBytes.byteLength,
                contentDigest: yield* verifier.sha256(observationBytes),
              },
              author: author.identity.author,
              authorPolicy: {
                policyId: `fleet-observation-policy:${(yield* digestValue(metadata.ruleId)).slice(7)}`,
                revision: initial.policy.revision,
                policyDigest: initial.policyDigest,
                lawFrontierDigest: initial.certified.lawFrontierDigest,
              },
              entitlement: {
                entitlementId: `entitlement:frontier-observation:${operationId.slice(7)}`,
                revision: initial.policy.revision,
                entitlementDigest,
                lawFrontierDigest: initial.certified.lawFrontierDigest,
                revocationFrontierDigest:
                  author.authority.entitlement.revocationFrontierDigest,
              },
              assurance: {
                kind: "domain_verified",
                basisRef: recordRef,
                basisDigest: observation.observationBasisDigest,
                verifierComputer: initial.computer,
                observedAt,
              },
              retention: {
                ...retentionBody,
                policyDigest: yield* digestValue(retentionBody),
              },
              causalParents: parents,
              stream: {
                streamId,
                sequence: (head?.payload.stream.sequence ?? 0) + 1,
                previousFact: head === null ? null : factRef(head.factId),
              },
              observedAt,
              effectiveAt: observedAt,
              authoredAt: observedAt,
            })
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
              previous: initial.admissionBase.frontier,
              scope: payload.scope,
              computer: initial.computer,
              lawFrontierDigest: payload.authorPolicy.lawFrontierDigest,
              entitlementFrontierDigest: payload.entitlement.lawFrontierDigest,
              observedAt,
              streamId,
              sequence: payload.stream.sequence,
              factId: envelope.factId,
            })
            const identity = initial.owner.identity
            const admitted = yield* facts.admit({
              envelope,
              frontier,
              expectedContext: request.owner,
              expectedComputer: initial.computer,
              expectedScope: payload.scope,
              certifyingKey: yield* authors.certifyingKey({
                identity,
                computer: initial.computer,
              }),
              certifiedAuthor: author.identity,
              admittedAt: observedAt,
            })
            if (
              admitted.factId !== envelope.factId ||
              admitted.frontierId !== frontier.frontierId ||
              canonicalJson(admitted.identity.author) !==
                canonicalJson(envelope.payload.author)
            )
              return yield* refuse(
                "observation_invalid",
                "The exact signed observation was not durably admitted.",
              )
            const accepted = yield* Schema.decodeUnknownEffect(
              FleetFrontierContentReceiptSchema,
            )({
              schemaVersion: FLEET_FRONTIER_CONTENT_RECEIPT_SCHEMA_VERSION,
              disposition: "recorded",
              currentCopyCredit: false,
              fact: envelope,
              frontier,
              certifiedAuthor: admitted.identity,
            })
            yield* reauthorize
            return accepted
          }),
          database,
        )
      }).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(failure),
      ),
    )
  const observeCurrent = (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly frontierId: string
  }) =>
    Effect.gen(function* () {
      const resolved = yield* resolveAuthority(input)
      const { computer, policy, policyDigest, certified, view } = resolved
      const at = Date.parse(resolved.at)
      const contentBasis = yield* Effect.filter(view.facts, (fact) =>
        Effect.gen(function* () {
          if (
            fact.recordSchemaVersion !==
            FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION
          )
            return true
          if (
            fact.recordFamily !== "retention" ||
            fact.envelope.payload.retention.class !== "standard"
          )
            return yield* refuse(
              "observation_invalid",
              "Only the exact admitted standard-retention observation version is metadata.",
            )
          yield* decodeFleetFrontierContentObservation(fact.envelope)
          return false
        }),
      )
      const basis = yield* digestValue({
        owner: input.owner,
        spaceId: input.spaceId,
        computer,
        policyDigest,
        certifiedAuthor: certified.identity,
        factIds: contentBasis.map((fact) => fact.factId).sort(),
      })
      const requestId = `frontier-content-publication:${basis.slice(7)}`
      const identity = {
        owner: input.owner,
        space: { spaceId: input.spaceId },
        requester: computer,
        acknowledgingComputer: computer,
        pairId: `local:${computer.computerId}`,
        requestId,
      }
      const operationId = yield* digestValue(identity)
      const recordRef = `fleet-frontier-observation:${operationId.slice(7)}`
      const stored = yield* database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(
          and(
            eq(outerFleetFacts.scopeKind, "space"),
            eq(outerFleetFacts.scopeIdentityId, input.spaceId),
            eq(outerFleetFacts.recordFamily, "retention"),
            eq(outerFleetFacts.recordRef, recordRef),
          ),
        )
        .limit(2)
      if (stored.length > 0) {
        const projection = yield* facts.resolveCurrentObjectProjection({
          scope: {
            kind: "space",
            space: { kind: "space", ...identity.space },
          },
          recordFamily: "retention",
          recordRef,
        })
        if (projection.objectFacts.length !== 1)
          return yield* refuse(
            "request_conflict",
            "A publication basis has more than one immutable completion.",
          )
        const original = yield* decodeFleetFrontierContentObservation(
          projection.objectFacts[0]!.envelope,
        )
        if (original.operationId !== operationId)
          return yield* refuse(
            "request_conflict",
            "A publication basis conflicts with its admitted original operation.",
          )
        return yield* record(original.request, Effect.void)
      }
      const families = yield* Effect.forEach(resolved.families, (key) =>
        Effect.gen(function* () {
          const rule = policy.replication.find(
            (rule) =>
              familyKey(rule) === key &&
              rule.subject.computer.computerId === computer.computerId &&
              canonicalJson(rule.subject.owner) ===
                canonicalJson(input.owner) &&
              rule.actions.includes("read") &&
              rule.expiresAt > new Date(at).toISOString(),
          )
          if (!rule)
            return yield* refuse(
              "authority_refused",
              `Durable publication requires explicit current read authority for every disclosed family; ${key} has none.`,
            )
          return {
            recordFamily: rule.recordFamily,
            recordSchemaVersion: rule.recordSchemaVersion,
            ruleId: rule.ruleId,
          }
        }),
      )
      const request = yield* Schema.decodeUnknownEffect(
        FleetFrontierContentRequestSchema,
      )({
        schemaVersion: FLEET_FRONTIER_CONTENT_REQUEST_SCHEMA_VERSION,
        ...identity,
        frontierId: input.frontierId,
        expectedPolicyRevision: policy.revision,
        expectedPolicyDigest: policyDigest,
        families,
        issuedAt: new Date(at).toISOString(),
        expiresAt: new Date(at + 60_000).toISOString(),
      })
      return yield* record(request, Effect.void, resolved)
    }).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError(failure),
    )
  return {
    record,
    observeCurrent,
  }
})
export class FleetFrontierContentRecord extends Context.Service<
  FleetFrontierContentRecord,
  Effect.Success<typeof makeFleetFrontierContentRecord>
>()("@outer/distro/FleetFrontierContentRecord") {}
export const fleetFrontierContentRecordLayer = Layer.effect(
  FleetFrontierContentRecord,
  makeFleetFrontierContentRecord,
)
