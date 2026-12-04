import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import {
  FleetReplicaBootstrapRequestSchema,
  FleetReplicaBootstrapPayloadSchema,
  FleetSignedReplicaBootstrapSchema,
  fleetReplicaBootstrapDigest,
  type FleetReplicaBootstrapRequest,
  type FleetReplicaBootstrapPayload,
  type FleetReplicaSpaceIdentity,
  type FleetSignedReplicaBootstrap,
  FLEET_REPLICA_BOOTSTRAP_MAX_BYTES,
  FLEET_REPLICA_BOOTSTRAP_SIGNATURE_DOMAIN,
} from "@outer/gate/contracts/fleet-replica-bootstrap"
import {
  FleetEd25519Verifier,
  fleetHeldStreamKey,
  fleetWireJsonBytes,
} from "@outer/gate/contracts/fleet-fact"
import { verifyFleetCertifiedComputerAuthorCertificate } from "@outer/gate/contracts/fleet-roster"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION,
  FleetOwnerPublicAuthoritySchema,
  fleetOwnerVerifiedAdmissionAuthority,
  verifyFleetOwnerPublicAuthority,
  verifyFleetOwnerPublicAuthorityExtension,
} from "@outer/gate/contracts/fleet-owner-public-authority"
import {
  fleetOwnerIdentityId,
  ownerCertifyingKeyAt,
  ownerHoldsSeatRecovery,
} from "#outer/fleet/owner-public-authority"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { USER_SETUP_SUBJECT } from "@outer/gate/contracts/user-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  PubSub,
  Schema,
  Result,
} from "effect"
import { and, eq, inArray } from "drizzle-orm"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  outerFleetFacts,
  outerFleetReplicaBootstraps,
} from "#outer/database/fleet-fact-schema"
import { personMainMount } from "#outer/spaces/main-mount"
import {
  type DisplacedUserSpace,
  OuterSpacesRepository,
} from "#outer/spaces/repository"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import { announceMovedSpaceSlug } from "#outer/spaces/space-slug-moves"
import { readCurrentSpaceRules } from "#outer/spaces/space-rules-read"
import { readSpaceLawBeneath } from "#outer/spaces/space-law"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { treeJoinsDueWhenMainArrives } from "#outer/spaces/space-mount-stream"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import {
  asReadOnlySqliteWork,
  withSqliteReadSnapshot,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  FleetFactRepository,
  type FleetFactRepositoryError,
} from "#outer/fleet/fact-repository"
import {
  FleetPeerAuthority,
  fleetPairingAuthorityBinding,
} from "#outer/fleet/peer-authority"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  exportJournalContent,
  journalContentDigestsOf,
  receiveJournalContent,
} from "#outer/journal/content"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { sha256Hex } from "#outer/crypto/hash"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { FLEET_FACT_SYNC_PROTOCOL_VERSION } from "@outer/gate/contracts/fleet-fact-sync"
import {
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-seat"
import * as Crypto from "@outer/utils/crypto"

export class FleetReplicaBootstrapError extends Data.TaggedError(
  "FleetReplicaBootstrapError",
)<{
  readonly code: "authority_refused" | "bootstrap_refused"
  readonly message: string
  readonly cause?: unknown
}> {}
const SIGNED_BOOTSTRAP_ENVELOPE_BYTES = 4096
const FOLDER_ARRIVAL_WAIT = "5 seconds"
const refuse = (message: string) =>
  Effect.fail(
    new FleetReplicaBootstrapError({ code: "authority_refused", message }),
  )
const makeFleetReplicaBootstrap = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const lease = yield* SubstrateLeaseService
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const identities = yield* ContextIdentityPersistenceRepository
  const policies = yield* SpaceRepository
  const authority = yield* FleetPeerAuthority
  const facts = yield* FleetFactRepository
  const verifier = yield* FleetEd25519Verifier
  const crypto = yield* Crypto.Crypto
  const authors = yield* CertifiedComputerAuthorLifecycle
  const spaces = yield* OuterSpacesRepository
  const bounded = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError((cause) =>
        cause instanceof FleetReplicaBootstrapError
          ? cause
          : new FleetReplicaBootstrapError({
              code: "bootstrap_refused",
              message:
                "The bounded public owner and Space bootstrap could not establish atomic verified authority.",
              cause,
            }),
      ),
    )
  const boundary = <A, E>(effect: Effect.Effect<A, E>) =>
    bounded(withSqliteTransaction(effect, database))
  const served = <A, E>(effect: Effect.Effect<A, E>) =>
    bounded(asReadOnlySqliteWork(withSqliteReadSnapshot(effect, database)))
  const mountedHere = (spaceId: string) =>
    database.db
      .select({ mountId: outerSpaceMounts.mountId })
      .from(outerSpaceMounts)
      .where(eq(outerSpaceMounts.spaceId, spaceId))
      .limit(1)
      .get()
  const folderArrives = (spaceId: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const heads = yield* PubSub.subscribe(
          yield* openFolderHeadHub(database),
        )
        if ((yield* folderOf(spaceId)) !== undefined) return
        if ((yield* mountedHere(spaceId)) === undefined) return
        yield* Effect.gen(function* () {
          for (;;) {
            const change = yield* PubSub.take(heads)
            if (
              change.spaceId === spaceId &&
              (yield* folderOf(spaceId)) !== undefined
            )
              return
          }
        }).pipe(Effect.timeoutOption(FOLDER_ARRIVAL_WAIT))
      }),
    )
  const servedOnceHeld = <A, E>(spaceId: string, effect: Effect.Effect<A, E>) =>
    Effect.andThen(folderArrives(spaceId).pipe(Effect.ignore), served(effect))
  const space = (spaceId: string) =>
    database.db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        createdAt: outerUserSpaces.createdAt,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
  const folderOf = (spaceId: string) =>
    database.db
      .select({ folderId: outerSpaceFolders.folderId })
      .from(outerSpaceFolders)
      .where(
        and(
          eq(outerSpaceFolders.spaceId, spaceId),
          eq(outerSpaceFolders.role, "space_folder"),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .get()
  const folderFactIds = (spaceId: string) =>
    Effect.gen(function* () {
      const folderPath = yield* folderOf(spaceId)
      if (folderPath === undefined) return []
      return (yield* database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(
          and(
            eq(outerFleetFacts.scopeKind, "space"),
            eq(outerFleetFacts.scopeIdentityId, spaceId),
            eq(outerFleetFacts.recordFamily, "folder"),
            eq(outerFleetFacts.recordRef, folderPath.folderId),
          ),
        )).map((row) => row.factId)
    })
  const personFactIds = (personId: string, subjects: ReadonlyArray<string>) =>
    database.db
      .select({ factId: outerFleetFacts.factId })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, "context"),
          eq(outerFleetFacts.scopeIdentityId, personId),
          eq(outerFleetFacts.recordFamily, "configuration"),
          inArray(outerFleetFacts.recordRef, [...subjects]),
        ),
      )
      .pipe(Effect.map((rows) => rows.map((row) => row.factId)))
  const lawClosure = (input: {
    readonly owner: FleetReplicaBootstrapRequest["owner"]
    readonly spaceId: string
    readonly requester: string
  }) =>
    Effect.gen(function* () {
      const own = yield* folderFactIds(input.spaceId)
      if (input.owner.kind !== "context_identity")
        return { factIds: own, main: null, lawBeneath: null }
      if (input.owner.contextIdentityId !== input.requester) {
        const lawBeneath = yield* readSpaceLawBeneath(database, input.spaceId)
        return { factIds: own, main: null, lawBeneath }
      }
      const root = yield* personMainMount(
        database.db,
        input.owner.contextIdentityId,
      )
      const personFacts = yield* personFactIds(
        input.owner.contextIdentityId,
        root === undefined
          ? [USER_SETUP_SUBJECT]
          : [USER_SETUP_SUBJECT, root.mountId],
      )
      if (root === undefined || root.spaceId === input.spaceId)
        return {
          factIds: [...own, ...personFacts],
          main: null,
          lawBeneath: null,
        }
      const main = yield* space(root.spaceId)
      return {
        factIds: [
          ...own,
          ...(yield* folderFactIds(root.spaceId)),
          ...personFacts,
        ],
        main: main ?? null,
        lawBeneath: null,
      }
    })
  const journalContentOf = (
    page: ReadonlyArray<FleetReplicaBootstrapPayload["facts"][number]>,
  ) =>
    Effect.gen(function* () {
      const digests = new Set<string>()
      for (const { envelope } of page)
        if (
          envelope.payload.recordFamily === "folder" ||
          envelope.payload.recordFamily === "configuration"
        )
          for (const digest of yield* journalContentDigestsOf(envelope).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
          ))
            digests.add(digest)
      return digests.size === 0
        ? []
        : yield* exportJournalContent({ database, digests: [...digests] })
    })
  const announceDisplacedSpace = (
    owner: FleetReplicaBootstrapRequest["owner"],
    displaced: DisplacedUserSpace,
  ) =>
    Effect.gen(function* () {
      yield* Effect.logInfo(
        "Two Spaces of this owner were made with one name on computers that had not yet heard of each other; the one made later keeps its name under a new address on every computer.",
        displaced,
      )
      if (owner.kind !== "context_identity") return
      yield* announceMovedSpaceSlug({
        database,
        move: { personId: owner.contextIdentityId, ...displaced },
      })
      for (const spaceSlug of [displaced.from, displaced.to])
        yield* publishSpaceProjectionChange({
          personId: owner.contextIdentityId,
          source: "replica-bootstrap",
          scope: "user",
          spaceSlug,
          projection: { spaceId: displaced.spaceId },
          areas: ["spaces", "capabilities"],
          reason: `space:${displaced.from}:moved-to:${displaced.to}`,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    })
  const placeSpace = (input: {
    readonly owner: FleetReplicaBootstrapRequest["owner"]
    readonly space: FleetReplicaSpaceIdentity
  }) =>
    Effect.gen(function* () {
      const claim = yield* spaces.claimArrivingSpaceSlug(
        input.owner,
        input.space,
      )
      if (claim.displaced !== null)
        yield* announceDisplacedSpace(input.owner, claim.displaced)
      const existing = yield* spaces.getUserSpaceById(
        input.owner,
        input.space.id,
      )
      if (existing === null) {
        yield* spaces.upsertUserSpace(input.owner, {
          id: input.space.id,
          slug: claim.slug,
          displayName: claim.slug,
          description: null,
          workspaceMode: "isolated",
          workingDirectory: null,
          provenance: null,
          createdAt: input.space.createdAt,
          updatedAt: input.space.createdAt,
        })
        yield* treeJoinsDueWhenMainArrives(database, input.space.id)
        return yield* Effect.void
      }
      if (
        existing.slug !== claim.slug ||
        existing.createdAt !== input.space.createdAt
      )
        return yield* refuse(
          "The imported Space identity collides with different local metadata.",
        )
      return yield* Effect.void
    })
  const nameSpaceFromRules = (input: {
    readonly owner: FleetReplicaBootstrapRequest["owner"]
    readonly space: FleetReplicaSpaceIdentity
  }) =>
    Effect.gen(function* () {
      const view = yield* readCurrentSpaceRules(database, input.space.id)
      const existing = yield* spaces.getUserSpaceById(
        input.owner,
        input.space.id,
      )
      if (existing === null)
        return yield* refuse("The imported Space row disappeared.")
      const description = view.file.description ?? null
      if (
        existing.displayName === view.file.name &&
        existing.description === description
      )
        return yield* Effect.void
      const { ownerPrincipal: _owner, ...record } = existing
      yield* spaces.upsertUserSpace(input.owner, {
        ...record,
        displayName: view.file.name,
        description,
        updatedAt: view.revision.committedAt,
      })
      return yield* Effect.void
    })
  return {
    issue: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetReplicaBootstrapRequest
    }) =>
      servedOnceHeld(
        input.request.space.spaceId,
        Effect.gen(function* () {
          const request = yield* Schema.decodeUnknownEffect(
            FleetReplicaBootstrapRequestSchema,
            { onExcessProperty: "error" },
          )(input.request)
          const policy = yield* policies.loadCurrentLaw(request.space.spaceId)
          const rule = policy.replication.find(
            (entry) => entry.ruleId === request.ruleId,
          )
          if (rule === undefined)
            return yield* refuse(
              "Bootstrap requires the exact current Space rule.",
            )
          const historyPending = Result.isSuccess(
            yield* facts
              .resolveCurrentCertifiedComputerAuthor({
                context: request.owner,
                computer: request.sourceComputer,
              })
              .pipe(Effect.result),
          )
            ? {}
            : { requesterHistoryPending: true as const }
          const current = yield* authority.authorize({
            auth: input.auth,
            ...historyPending,
            request: {
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: request.requestId,
              sourceComputer: request.sourceComputer,
              targetComputer: request.targetComputer,
              owner: request.owner,
              space: request.space,
              ruleId: request.ruleId,
              expectedPolicyRevision: policy.revision,
              family: {
                recordFamily: rule.recordFamily,
                recordSchemaVersion: rule.recordSchemaVersion,
              },
            },
          })
          if (current.pairId !== request.pairId)
            return yield* refuse(
              "Bootstrap must bind the exact acknowledged pairing.",
            )
          const { identity } = current.publicAuthority
          if (identity === null)
            return yield* refuse(
              "The approved owner identity is unavailable during bootstrap issuance.",
            )
          yield* verifyFleetOwnerPublicAuthority(current.publicAuthority).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
          )
          const taskAuthority = yield* Effect.gen(function* () {
            const requested = request.taskAuthority
            if (requested === undefined) return null
            const task = yield* resolveCurrentTaskFleetSeatDecision(facts, {
              taskId: requested.taskId,
              scope: {
                kind: "space",
                space: { kind: "space", spaceId: request.space.spaceId },
              },
              lawFrontierDigest: requested.lawFrontierDigest,
              at: current.at,
            })
            if (
              canonicalJson(task.binding) !==
                canonicalJson(requested.seatDecisionBinding) ||
              task.seat.holderComputer.computerId !==
                request.targetComputer.computerId ||
              canonicalJson(task.seat.recoveryAuthority.owner) !==
                canonicalJson(request.owner) ||
              !ownerHoldsSeatRecovery(task.seat.recoveryAuthority, {
                identity,
              })
            )
              return yield* refuse(
                "Requested Task authority requires its exact current holder, owner, and signed seat binding.",
              )
            for (const computer of [
              request.sourceComputer,
              request.targetComputer,
            ]) {
              for (const recordSchemaVersion of [
                FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
                FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
              ]) {
                if (
                  !policy.replication.some(
                    (entry) =>
                      entry.recordFamily === "seat" &&
                      entry.recordSchemaVersion === recordSchemaVersion &&
                      entry.subject.computer.computerId ===
                        computer.computerId &&
                      canonicalJson(entry.subject.owner) ===
                        canonicalJson(request.owner) &&
                      entry.actions.includes("read") &&
                      entry.actions.includes("author") &&
                      entry.expiresAt > current.at,
                  )
                )
                  return yield* refuse(
                    "Task author exchange requires both exact computers' explicit current seat family rules.",
                  )
              }
            }
            const target = yield* facts.resolveCurrentCertifiedComputerAuthor({
              context: request.owner,
              computer: request.sourceComputer,
            })
            if (
              target.identity.issuedAt > latestPeerTime(current.at) ||
              target.identity.expiresAt <= current.at ||
              !(yield* verifyFleetCertifiedComputerAuthorCertificate({
                identity: target.identity,
                certifyingKey: current.certifyingKey,
              }).pipe(Effect.provideService(FleetEd25519Verifier, verifier)))
            )
              return yield* refuse(
                "The requesting Task offer computer has no current admitted owner-certified identity.",
              )
            const taskLaw = yield* facts.resolveAdmittedLawFrontier({
              computer: request.targetComputer,
              lawFrontierDigest: requested.lawFrontierDigest,
            })
            return {
              target,
              task,
              frontierIds: [taskLaw.frontier.frontierId, target.frontierId],
            }
          })
          const law = yield* lawClosure({
            owner: request.owner,
            spaceId: request.space.spaceId,
            requester: input.auth.personId,
          })
          const fields = {
            request,
            policyRevision: policy.revision,
            identity,
            space: {
              id: current.space.id,
              slug: current.space.slug,
              createdAt: current.space.createdAt,
            },
            main: law.main,
            ...(law.lawBeneath === null ? {} : { lawBeneath: law.lawBeneath }),
            issuerAuthor: current.targetAuthor.identity,
            issuerAuthorFrontierId: current.targetAuthor.frontierId,
            issuedAt: current.at,
            expiresAt: new Date(
              Math.min(
                Date.parse(current.at) + 30_000,
                Date.parse(rule.expiresAt),
                Date.parse(current.targetAuthor.identity.expiresAt),
              ),
            ).toISOString(),
          }
          const pageBound =
            FLEET_REPLICA_BOOTSTRAP_MAX_BYTES - SIGNED_BOOTSTRAP_ENVELOPE_BYTES
          const pageWithin = (
            budgetBytes: number,
          ): Effect.Effect<
            FleetReplicaBootstrapPayload,
            | FleetFactRepositoryError
            | FleetReplicaBootstrapError
            | Schema.SchemaError
            | Effect.Error<ReturnType<typeof journalContentOf>>
          > =>
            Effect.gen(function* () {
              const closure = yield* facts.exportClosurePage({
                frontierIds: [
                  current.targetAuthor.frontierId,
                  ...(taskAuthority?.frontierIds ?? []),
                ],
                factIds: law.factIds,
                held: request.held,
                budgetBytes,
              })
              const page = yield* Schema.decodeUnknownEffect(
                FleetReplicaBootstrapPayloadSchema,
                { onExcessProperty: "error" },
              )({
                ...fields,
                facts: closure.facts,
                content: yield* journalContentOf(closure.facts),
                complete: closure.complete,
                needs: closure.needs,
              })
              const overflow =
                new TextEncoder().encode(canonicalJson(page)).byteLength -
                pageBound
              if (overflow <= 0) return page
              if (closure.facts.length <= 1)
                return yield* refuse(
                  "One bootstrap fact with the Journal content it carries exceeds the page's wire bound.",
                )
              return yield* pageWithin(budgetBytes - overflow)
            })
          const payload = yield* pageWithin(
            pageBound -
              fleetWireJsonBytes({
                ...fields,
                facts: [],
                content: [],
                complete: false,
                needs: [],
              }),
          )
          const digest = yield* fleetReplicaBootstrapDigest(payload).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
          )
          const issuer = yield* authors.resolveLocalAuthor({
            computer: current.targetAuthor.identity.author.computer,
            lawFrontierDigest: current.targetAuthor.lawFrontierDigest,
            signatureDomain: FLEET_REPLICA_BOOTSTRAP_SIGNATURE_DOMAIN,
            issuedAt: current.at,
            expiresAt: payload.expiresAt,
          })
          if (
            canonicalJson(issuer.identity) !==
            canonicalJson(current.targetAuthor.identity)
          )
            return yield* refuse(
              "The bootstrap issuer must sign with its exact current certified computer author.",
            )
          const signature = {
            keyId: issuer.identity.signingKey.keyId,
            signatureMultibase: yield* issuer.signPayloadSha256(digest),
          }
          const refreshedAuthority = yield* authority.authorize({
            auth: input.auth,
            ...historyPending,
            request: {
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: request.requestId,
              sourceComputer: request.sourceComputer,
              targetComputer: request.targetComputer,
              owner: request.owner,
              space: request.space,
              ruleId: request.ruleId,
              expectedPolicyRevision: policy.revision,
              family: {
                recordFamily: rule.recordFamily,
                recordSchemaVersion: rule.recordSchemaVersion,
              },
            },
          })
          if (
            canonicalJson({ ...current, at: refreshedAuthority.at }) !==
              canonicalJson(refreshedAuthority) ||
            refreshedAuthority.at >= payload.expiresAt
          )
            return yield* refuse("Bootstrap authority changed before release.")
          if (taskAuthority !== null && request.taskAuthority !== undefined) {
            const latestTask = yield* resolveCurrentTaskFleetSeatDecision(
              facts,
              {
                taskId: request.taskAuthority.taskId,
                scope: {
                  kind: "space",
                  space: { kind: "space", spaceId: request.space.spaceId },
                },
                lawFrontierDigest: request.taskAuthority.lawFrontierDigest,
                at: refreshedAuthority.at,
              },
            )
            const latestTarget =
              yield* facts.resolveCurrentCertifiedComputerAuthor({
                context: request.owner,
                computer: request.sourceComputer,
              })
            if (
              canonicalJson(latestTask.binding) !==
                canonicalJson(taskAuthority.task.binding) ||
              canonicalJson(latestTarget) !==
                canonicalJson(taskAuthority.target)
            )
              return yield* refuse(
                "The Task seat or target certificate changed before public authorization release.",
              )
          }
          return yield* Schema.decodeUnknownEffect(
            FleetSignedReplicaBootstrapSchema,
          )({
            payload,
            signature: {
              algorithm: "Ed25519",
              keyId: signature.keyId,
              signedPayloadSha256: digest,
              signatureMultibase: signature.signatureMultibase,
            },
          })
        }),
      ),
    accept: (input: {
      readonly request: FleetReplicaBootstrapRequest
      readonly expectedPair: GatewayPairedComputer
      readonly bootstrap: FleetSignedReplicaBootstrap
    }) =>
      boundary(
        Effect.gen(function* () {
          const bootstrap = yield* Schema.decodeUnknownEffect(
            FleetSignedReplicaBootstrapSchema,
            { onExcessProperty: "error" },
          )(input.bootstrap)
          const { payload } = bootstrap
          const request = yield* Schema.decodeUnknownEffect(
            FleetReplicaBootstrapRequestSchema,
            { onExcessProperty: "error" },
          )(input.request)
          const computer = yield* local.current()
          const pair = yield* pairings.getPairedComputerByPairId(request.pairId)
          const at = new Date(yield* Clock.currentTimeMillis).toISOString()
          if (
            canonicalJson(payload.request) !== canonicalJson(request) ||
            computer.computerId !== request.sourceComputer.computerId ||
            lease.hold.computerId !== computer.computerId ||
            pair === null ||
            pair.status !== "active" ||
            pair.revokedAt !== null ||
            pair.peer.computerId !== request.targetComputer.computerId ||
            canonicalJson(pair) !== canonicalJson(input.expectedPair) ||
            payload.issuedAt > latestPeerTime(at) ||
            payload.expiresAt <= at
          )
            return yield* refuse(
              "The bootstrap does not match the actual joining computer, unchanged acknowledged pair and current request interval.",
            )
          if (
            new TextEncoder().encode(canonicalJson(bootstrap)).byteLength >
            8 * 1024 * 1024
          )
            return yield* refuse(
              "The public bootstrap exceeds its admission byte limit.",
            )
          const identity = payload.identity
          const ownerPublicAuthority = yield* verifyFleetOwnerPublicAuthority({
            identity,
          }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
          const root = yield* ownerCertifyingKeyAt({
            identity,
            certifyingKeyId: payload.issuerAuthor.certifyingKeyId,
            computer: payload.issuerAuthor.author.computer,
            at,
          }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
          const issuerKey = payload.issuerAuthor.signingKey
          const digest = yield* fleetReplicaBootstrapDigest(payload).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
          )
          if (
            root === undefined ||
            issuerKey.status !== "active" ||
            issuerKey.validFrom > latestPeerTime(at) ||
            (issuerKey.validUntil !== null && issuerKey.validUntil <= at) ||
            payload.issuerAuthor.revokedAt !== null ||
            payload.issuerAuthor.author.computer.computerId !==
              request.targetComputer.computerId ||
            bootstrap.signature.keyId !== issuerKey.keyId ||
            bootstrap.signature.signedPayloadSha256 !== digest ||
            !(yield* verifier.verifyEd25519({
              payload: new TextEncoder().encode(digest),
              publicKeyMultibase: issuerKey.publicKeyMultibase,
              signature: bootstrap.signature.signatureMultibase,
            })) ||
            !(yield* verifyFleetCertifiedComputerAuthorCertificate({
              identity: payload.issuerAuthor,
              certifyingKey: root,
            }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))) ||
            payload.issuerAuthor.issuedAt > latestPeerTime(at) ||
            payload.issuerAuthor.expiresAt <= at
          )
            return yield* refuse(
              "The bootstrap statement is not signed by an issuer computer author certified by one of the owner's current members.",
            )
          const prior = yield* database.db
            .select()
            .from(outerFleetReplicaBootstraps)
            .where(
              and(
                eq(outerFleetReplicaBootstraps.pairId, request.pairId),
                eq(
                  outerFleetReplicaBootstraps.ownerIdentityId,
                  fleetOwnerIdentityId(request.owner),
                ),
                eq(outerFleetReplicaBootstraps.ownerKind, request.owner.kind),
                eq(outerFleetReplicaBootstraps.spaceId, request.space.spaceId),
              ),
            )
            .get()
          if (prior !== undefined)
            yield* verifyFleetOwnerPublicAuthorityExtension({
              previous: yield* Schema.decodeUnknownEffect(
                Schema.fromJsonString(FleetOwnerPublicAuthoritySchema),
                { onExcessProperty: "error" },
              )(prior.ownerAuthorityJson),
              next: { identity },
            }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
          for (const person of identity.schemaVersion ===
          COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
            ? identity.persons
            : [identity])
            yield* identities.registerIdentity({ identity: person })
          if (
            payload.main !== null &&
            request.owner.kind === "context_identity" &&
            (yield* database.db
              .select({ id: outerLocalAuthContextBindings.localAuthBindingRef })
              .from(outerLocalAuthContextBindings)
              .where(
                eq(
                  outerLocalAuthContextBindings.contextIdentityId,
                  request.owner.contextIdentityId,
                ),
              )
              .limit(1)
              .all()).length === 0
          )
            return yield* refuse(
              "A computer of another person sent its owner's Main with a Space shared with this computer's person; this computer holds none of the owner's Main, so the owner's computer must be updated before the Space can be held here.",
            )
          const lawSpaces = [
            payload.space,
            ...(payload.main === null ? [] : [payload.main]),
          ]
          for (const space of lawSpaces)
            yield* placeSpace({ owner: request.owner, space })
          const lawSpaceIds = new Set<string>(
            lawSpaces.map((space) => space.id),
          )
          const admissions = yield* Effect.forEach(payload.facts, (entry) =>
            Effect.gen(function* () {
              const { envelope, frontier, certifiedAuthor, admittedAt } = entry
              const originalAuthority =
                yield* fleetOwnerVerifiedAdmissionAuthority({
                  authority: ownerPublicAuthority,
                  certifyingKeyId: certifiedAuthor.certifyingKeyId,
                  computer: certifiedAuthor.author.computer,
                  admittedAt,
                }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
              const { scope, recordFamily } = envelope.payload
              if (
                admittedAt > payload.issuedAt ||
                admittedAt < envelope.payload.authoredAt ||
                !ownerPrincipalRefsEqual(
                  envelope.payload.author.owner,
                  request.owner,
                ) ||
                (scope.kind === "context"
                  ? !ownerPrincipalRefsEqual(scope.context, request.owner) ||
                    (recordFamily !== "fleet_trust" &&
                      recordFamily !== "configuration")
                  : scope.kind === "collective"
                    ? !ownerPrincipalRefsEqual(
                        scope.collective,
                        request.owner,
                      ) || recordFamily !== "fleet_trust"
                    : !lawSpaceIds.has(scope.space.spaceId) ||
                      (recordFamily !== "folder" && recordFamily !== "seat")) ||
                frontier.sourceComputer.computerId !==
                  envelope.payload.author.computer.computerId
              )
                return yield* refuse(
                  "Bootstrap facts must retain their exact owner, original author frontier, owner trust or Space folder scope and verified historical certificate interval.",
                )
              const digests =
                recordFamily === "folder" || recordFamily === "configuration"
                  ? yield* journalContentDigestsOf(envelope).pipe(
                      Effect.provideService(FleetEd25519Verifier, verifier),
                    )
                  : []
              yield* receiveJournalContent({
                database,
                envelope,
                content: payload.content.filter((object) =>
                  digests.includes(object.digest),
                ),
              }).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
              return {
                envelope,
                frontier,
                certifiedAuthor,
                admittedAt,
                ...originalAuthority,
                expectedContext: request.owner,
                expectedComputer: envelope.payload.author.computer,
                expectedScope: envelope.payload.scope,
              }
            }),
          )
          if (admissions.length > 0) yield* facts.admitBatch(admissions)
          const positions = new Map(
            (payload.needs.length === 0
              ? []
              : yield* facts.readHeldStreams({
                  owner: request.owner,
                  streams: payload.needs,
                })
            ).map((stream) => [fleetHeldStreamKey(stream), stream.sequence]),
          )
          if (
            !payload.complete ||
            payload.needs.some(
              (need) =>
                (positions.get(fleetHeldStreamKey(need)) ?? 0) < need.sequence,
            )
          )
            return {
              status: "continued" as const,
              bootstrapDigest: digest,
              owner: request.owner,
              space: request.space,
              lawRevision: null,
            }
          for (const frontierId of new Set([
            payload.issuerAuthorFrontierId,
            ...payload.facts.map((entry) => entry.frontier.frontierId),
          ])) {
            const resolved = yield* facts
              .resolveFrontier({ frontierId })
              .pipe(Effect.result)
            if (
              resolved._tag === "Failure" &&
              resolved.failure.code !== "projection_missing"
            )
              return yield* Effect.fail(resolved.failure)
            if (resolved._tag === "Failure")
              return yield* refuse(
                "A partially available bootstrap closure cannot become authority.",
              )
            const view = resolved.success
            if (
              view.gaps.length !== 0 ||
              view.frontier.streams.some(
                (stream) =>
                  stream.contiguousFact !== null &&
                  !view.facts.some(
                    (fact) =>
                      fact.envelope.factId === stream.contiguousFact?.factId &&
                      fact.envelope.payloadDigest ===
                        stream.contiguousFact.payloadDigest &&
                      fact.envelope.payload.stream.streamId ===
                        stream.streamId &&
                      fact.envelope.payload.stream.sequence ===
                        stream.contiguousSequence,
                  ),
              )
            )
              return yield* refuse(
                "A partially available bootstrap closure cannot become authority.",
              )
          }
          const issuer = yield* facts.resolveCurrentCertifiedComputerAuthor({
            context: request.owner,
            computer: request.targetComputer,
          })
          if (
            issuer.frontierId !== payload.issuerAuthorFrontierId ||
            canonicalJson(issuer.identity) !==
              canonicalJson(payload.issuerAuthor)
          )
            return yield* refuse(
              "The imported issuer is not the independently resolved current certified author.",
            )
          for (const space of lawSpaces)
            yield* nameSpaceFromRules({ owner: request.owner, space })
          const currentPair = yield* pairings.getPairedComputerByPairId(
            request.pairId,
          )
          if (canonicalJson(currentPair) !== canonicalJson(pair))
            return yield* refuse(
              "The joining pairing changed before atomic bootstrap commit.",
            )
          const pairingDigest = `sha256:${yield* sha256Hex([canonicalJson(fleetPairingAuthorityBinding(pair))]).pipe(Effect.provideService(Crypto.Crypto, crypto))}`
          const values = {
            pairId: request.pairId,
            ownerKind: request.owner.kind,
            ownerIdentityId: fleetOwnerIdentityId(request.owner),
            ownerAuthorityJson: canonicalJson({ identity }),
            spaceId: request.space.spaceId,
            issuerComputerId: request.targetComputer.computerId,
            localComputerId: computer.computerId,
            pairingDigest,
            bootstrapDigest: digest,
            issuerAuthorFrontierId: payload.issuerAuthorFrontierId,
            lawBeneathJson:
              payload.lawBeneath === undefined
                ? null
                : canonicalJson(payload.lawBeneath),
            admittedAt: at,
          }
          yield* database.db
            .insert(outerFleetReplicaBootstraps)
            .values(values)
            .onConflictDoUpdate({
              target: [
                outerFleetReplicaBootstraps.pairId,
                outerFleetReplicaBootstraps.ownerKind,
                outerFleetReplicaBootstraps.ownerIdentityId,
                outerFleetReplicaBootstraps.spaceId,
              ],
              set: values,
            })
            .run()
          const law = yield* policies.loadCurrentLaw(request.space.spaceId)
          const rule = law.replication.find(
            (entry) => entry.ruleId === request.ruleId,
          )
          if (
            law.revision !== payload.policyRevision ||
            rule === undefined ||
            !ownerPrincipalRefsEqual(rule.subject.owner, request.owner) ||
            rule.subject.computer.computerId !== computer.computerId ||
            !rule.actions.includes("read") ||
            rule.expiresAt <= at ||
            !law.replication.some(
              (entry) =>
                ownerPrincipalRefsEqual(entry.subject.owner, request.owner) &&
                entry.subject.computer.computerId ===
                  request.targetComputer.computerId &&
                entry.recordFamily === rule.recordFamily &&
                entry.recordSchemaVersion === rule.recordSchemaVersion &&
                entry.actions.includes("read") &&
                entry.expiresAt > at,
            )
          )
            return yield* refuse(
              "The law folded from the Space folder's signed versions, over the law the issuer signed beneath them, is not the issuer's revision, or does not entitle both exact full computers to the selected family.",
            )
          return {
            status: "installed" as const,
            bootstrapDigest: digest,
            owner: request.owner,
            space: request.space,
            lawRevision: law.revision,
          }
        }),
      ),
  }
})
export class FleetReplicaBootstrap extends Context.Service<
  FleetReplicaBootstrap,
  Effect.Success<typeof makeFleetReplicaBootstrap>
>()("@outer/distro/FleetReplicaBootstrap") {}
export const fleetReplicaBootstrapLayer = Layer.effect(
  FleetReplicaBootstrap,
  makeFleetReplicaBootstrap,
)
