import { journalScopeIdentityId, journalSpaceScope } from "#outer/journal/entry"
import {
  fleetOwnerRefId,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import { CollectiveSeatAuthority } from "#outer/collectives/collective-seat-authority"
import { continuousTimeNanos } from "#outer/fleet/continuous-clock"
import { SEAT_RENEWAL } from "#outer/fleet/held-task-seats"
import {
  FLEET_SEAT_CHECKPOINT_INTERVAL,
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  fleetSeatCheckpointDue,
  fleetSeatComputerRemoved,
  fleetSeatWalk,
  type FleetSeatCheckpoint,
  fleetSeatLease,
  fleetSeatLostClaims,
  fleetSeatTakeoverAt,
} from "@outer/gate/contracts/fleet-seat"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { leaseHeldAt, leaseRenewalDue } from "@outer/fencing/lease"
import {
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  applyFleetSeatTransition,
  decodeFleetSeatEnvelope,
  decodeFleetSeatTransition,
  type FleetFactScope,
  type FleetFactRetentionPolicyRef,
  type FleetSeatEnvelope,
  type FleetSeatTransition,
} from "@outer/gate/contracts"
import {
  FleetEd25519Verifier,
  type FleetFactRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { Clock, Data, Effect, Option } from "effect"
import { and, count, eq, gt, max, sql } from "drizzle-orm"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  CertifiedComputerAuthorLifecycle,
  fleetAuthorityAnchor,
} from "#outer/fleet/certified-computer-author-lifecycle"
import {
  FleetFactRepository,
  type FleetFactCommitReads,
  type FleetFactRepositoryError,
  fleetFactCommitReads,
} from "#outer/fleet/fact-repository"
import {
  addMilliseconds,
  authorPolicy,
  canonicalId,
  digestValue,
  entitlement,
  factRef,
  makeEnvelope,
  makeFrontier,
} from "#outer/fleet/task-seat-birth-authority"
import type { CurrentSeatedObjectFleetDecision } from "#outer/fleet/task-seat-authority"
import { JournalKinds } from "#outer/journal/registry"
import { PARKED_SEAT_TAKEN_OVER_PEER_PROTOCOL } from "@outer/gate/contracts/computer-pairing"
import {
  interpretSeatedStream,
  readSeatFacts,
  readSeatedStream,
} from "#outer/journal/seated-stream"
import { peerProtocolGap, peersSpeakAtLeast } from "#outer/fleet/peer-protocol"
import { seatWalkInputs } from "#outer/fleet/seat-births"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

type SeatedObjectFamily = "folder" | "task"

export type SeatedObjectDecision = CurrentSeatedObjectFleetDecision

type SeatedObjectRequest = {
  readonly objectId: string
  readonly spaceId: string | null
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly at: string
  readonly renewal?: { readonly renewWithinMs: number }
}

export class SeatedObjectAuthorityError extends Data.TaggedError(
  "SeatedObjectAuthorityError",
)<{
  readonly code:
    | "input_invalid"
    | "owner_unavailable"
    | "root_unavailable"
    | "author_unavailable"
    | "seat_unavailable"
    | "fact_refused"
    | "recovery_not_safe"
    | "catching_up"
    | "held_elsewhere"
  readonly message: string
  readonly cause?: unknown
  readonly possibleAt?: string
}> {}

type SeatedObjectConfiguration<E, H = never> = {
  readonly family: SeatedObjectFamily
  readonly label: string
  readonly genesisKey: string
  readonly maximumUnattendedRenewalMs: number
  readonly pairedComputersHeard?: Effect.Effect<boolean>
  readonly resolveSpace: (
    request: SeatedObjectRequest,
  ) => Effect.Effect<{ readonly spaceId: string } | undefined, E>
  readonly afterAuthorAdmitted?: (input: {
    readonly ownerContext: OwnerPrincipalRef
    readonly computer: { readonly computerId: string }
    readonly lawFrontierDigest: string
    readonly at: string
  }) => Effect.Effect<void, H>
  readonly resolveSeat: (input: {
    readonly objectId: string
    readonly spaceId: string
    readonly at: string
    readonly inspectLifecycle?: boolean
  }) => Effect.Effect<
    SeatedObjectDecision,
    { readonly code: string; readonly message: string }
  >
}

function lawFrontierFallsBackToTrust(input: {
  readonly family: SeatedObjectFamily
  readonly code: FleetFactRepositoryError["code"]
}) {
  return (
    input.code === "projection_missing" ||
    (input.code === "identity_divergence" && input.family === "task")
  )
}

function failure(
  code: SeatedObjectAuthorityError["code"],
  message: string,
  cause?: unknown,
) {
  return new SeatedObjectAuthorityError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export const makeSeatedObjectAuthority = <E, H = never>(
  configuration: SeatedObjectConfiguration<E, H>,
) =>
  Effect.gen(function* () {
    const { family, label } = configuration
    const seatNamespace = (name: string) => `outer.${family}-seat.${name}.v1`
    const SignatureDomain = seatNamespace("signature")
    const AuthorityNamespace = `space-${family}`
    const facts = yield* FleetFactRepository
    const authors = yield* CertifiedComputerAuthorLifecycle
    const identities = yield* ContextIdentityPersistenceRepository
    const collectiveOwners = yield* Effect.serviceOption(
      CollectiveSeatAuthority,
    )
    const localComputer = yield* LocalComputerIdentity
    const database = yield* SqliteGatewayDatabase
    const verifier = yield* FleetEd25519Verifier
    const journalKinds = yield* JournalKinds
    const liveness = yield* SeatLiveness
    const withVerifier = <A, E2, R>(effect: Effect.Effect<A, E2, R>) =>
      effect.pipe(Effect.provideService(FleetEd25519Verifier, verifier))
    const boundary = <A, E2, R>(effect: Effect.Effect<A, E2, R>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause instanceof SeatedObjectAuthorityError
            ? cause
            : failure(
                "fact_refused",
                `${label} authority could not admit its exact signed fact chain.`,
                cause,
              ),
        ),
      )

    const owner = (input: SeatedObjectRequest) =>
      Effect.gen(function* () {
        if (!Number.isFinite(Date.parse(input.at))) {
          return yield* Effect.fail(
            failure(
              "input_invalid",
              `${label} authority requires an exact valid decision timestamp.`,
            ),
          )
        }
        const space = yield* configuration.resolveSpace(input)
        if (!space)
          return yield* Effect.fail(
            failure(
              "owner_unavailable",
              `${label} authority requires its immutable owner and its Space.`,
            ),
          )
        if (input.ownerPrincipal.kind === "collective") {
          if (collectiveOwners._tag === "None")
            return yield* Effect.fail(
              failure(
                "root_unavailable",
                `Collective ${label} birth requires the actual signed collective policy issuer.`,
              ),
            )
          const collective = yield* collectiveOwners.value.resolve({
            owner: input.ownerPrincipal,
            spaceId: space.spaceId,
            at: input.at,
          })
          const computer = yield* localComputer.current()
          return {
            space,
            ownerContext: input.ownerPrincipal,
            identity: collective.identity,
            computer,
          }
        }
        const ownerContext = input.ownerPrincipal
        const identity = yield* identities.getIdentity(ownerContext)
        if (!identity) {
          return yield* Effect.fail(
            failure(
              "root_unavailable",
              `${label} authority requires the owner's identity on this computer.`,
            ),
          )
        }
        const computer = yield* localComputer.current()
        return { space, ownerContext, identity, computer }
      })

    const requireHome = (request: SeatedObjectRequest, computerId: string) =>
      request.ownerPrincipal.kind !== "collective" ||
      collectiveOwners._tag === "None"
        ? Effect.void
        : collectiveOwners.value
            .mayHold({
              owner: request.ownerPrincipal,
              computerId,
              at: request.at,
            })
            .pipe(
              Effect.flatMap((mayHold) =>
                mayHold
                  ? Effect.void
                  : Effect.fail(
                      failure(
                        "owner_unavailable",
                        `${label} belongs to a collective, whose seats stay on the computers it owns, and this computer is not one of them.`,
                      ),
                    ),
              ),
            )

    const resolveSeat = (
      request: SeatedObjectRequest,
      inspectLifecycle = false,
    ) =>
      Effect.gen(function* () {
        const space =
          request.spaceId === null
            ? yield* configuration
                .resolveSpace(request)
                .pipe(
                  Effect.mapError((cause) =>
                    failure(
                      "owner_unavailable",
                      `${label} seat resolution could not read its Space.`,
                      cause,
                    ),
                  ),
                )
            : { spaceId: request.spaceId }
        if (!space)
          return yield* Effect.fail(
            failure(
              "owner_unavailable",
              `${label} seat resolution requires its one Space.`,
            ),
          )
        return yield* configuration.resolveSeat({
          objectId: request.objectId,
          spaceId: space.spaceId,
          at: request.at,
          inspectLifecycle,
        })
      })

    const removedFromOwner = (
      request: SeatedObjectRequest,
      computerId: string,
    ) =>
      Effect.gen(function* () {
        if (
          configuration.pairedComputersHeard === undefined ||
          request.ownerPrincipal.kind !== "context_identity"
        )
          return "kept" as const
        const identity = yield* identities.getIdentity(request.ownerPrincipal)
        if (!identity) return "kept" as const
        const members = yield* withVerifier(contextMemberView(identity))
        if (!fleetSeatComputerRemoved(members, computerId, request.at))
          return "kept" as const
        return (yield* configuration.pairedComputersHeard)
          ? ("removed" as const)
          : ("removed_peers_unheard" as const)
      }).pipe(Effect.orElseSucceed(() => "kept" as const))

    const recoveryAuthorityFor = (
      owned: Effect.Success<ReturnType<typeof owner>>,
    ) => ({ kind: "context_owner" as const, owner: owned.ownerContext })

    const signingAuthority = (
      input: SeatedObjectRequest,
      lawFrontierDigest: string,
    ) =>
      Effect.gen(function* () {
        const owned = yield* owner(input)
        const trustScope: FleetFactScope = fleetOwnerFactScope(
          owned.ownerContext,
        )
        const scope: FleetFactScope = journalSpaceScope(owned.space.spaceId)
        const revocationFrontierDigest = yield* withVerifier(
          digestValue({
            namespace: seatNamespace("root"),
            owner: owned.ownerContext,
            anchor: fleetAuthorityAnchor(owned.identity).id,
          }),
        )
        const retention: FleetFactRetentionPolicyRef = {
          class: "authority_chain",
          policyId: `retention-policy:space-${family}`,
          revision: 1,
          policyDigest: yield* withVerifier(
            digestValue({
              namespace: seatNamespace("retention"),
              requiredDurableCopies: 1,
              retention: "authority_chain",
            }),
          ),
          requiredDurableCopies: 1,
          retainUntil: null,
        }
        const authorityNamespace = `${AuthorityNamespace}:${yield* canonicalId(seatNamespace("authority-identity"), input.objectId, fleetOwnerRefId(owned.ownerContext), fleetAuthorityAnchor(owned.identity).id)}`
        const authorityFrom = fleetAuthorityAnchor(owned.identity).from
        const trustPolicy = yield* withVerifier(
          authorPolicy({
            family: "fleet_trust",
            scope: trustScope,
            lawFrontierDigest,
            ownerContextId: fleetOwnerRefId(owned.ownerContext),
            activeFrom: authorityFrom,
            authorityNamespace,
          }),
        )
        const trustEntitlement = yield* withVerifier(
          entitlement({
            family: "fleet_trust",
            scope: trustScope,
            lawFrontierDigest,
            revocationFrontierDigest,
            computerId: owned.computer.computerId,
            issuedAt: authorityFrom,
            authorityNamespace,
          }),
        )
        const lawAuthority = yield* facts
          .resolveAdmittedLawFrontier({
            computer: owned.computer,
            lawFrontierDigest,
          })
          .pipe(
            Effect.map((admitted) => ({
              authorPolicy: admitted.authorPolicy,
              entitlement: admitted.entitlement,
              retention: admitted.retention,
              entitlementFrontierDigest: admitted.entitlementFrontierDigest,
            })),
            Effect.catch((cause) =>
              lawFrontierFallsBackToTrust({ family, code: cause.code })
                ? Effect.succeed({
                    authorPolicy: trustPolicy,
                    entitlement: trustEntitlement,
                    retention,
                    entitlementFrontierDigest:
                      trustEntitlement.entitlementDigest,
                  })
                : Effect.fail(cause),
            ),
          )
        const resolve = () =>
          authors.adoptLocalAuthor({
            identity: owned.identity,
            computer: owned.computer,
            sourceLawFrontierDigest: lawFrontierDigest,
            lawFrontierDigest,
            authority: lawAuthority,
            signatureDomain: SignatureDomain,
            issuedAt: input.at,
            expiresAt: addMilliseconds(input.at, 1),
            admittedAt: input.at,
          })
        let author = yield* resolve().pipe(
          Effect.catch((cause) => {
            if (
              cause.code !== "projection_refused" ||
              !authors.ensureLocalAuthor
            )
              return Effect.fail(cause)
            const ensure = authors.ensureLocalAuthor
            const enroll = (expiresAt: string) =>
              ensure({
                identity: owned.identity,
                computer: owned.computer,
                lawFrontierDigest,
                authority: lawAuthority,
                signatureDomain: SignatureDomain,
                issuedAt: input.at,
                expiresAt: addMilliseconds(input.at, 1),
                enrollmentExpiresAt: expiresAt,
                generation: 1,
                admittedAt: input.at,
              })
            const enrollOrAdoptCurrent = () =>
              facts
                .resolveCurrentCertifiedComputerAuthor({
                  context: owned.ownerContext,
                  computer: owned.computer,
                })
                .pipe(
                  Effect.matchEffect({
                    onFailure: (error) =>
                      Effect.gen(function* () {
                        if (error.code !== "projection_missing")
                          return yield* Effect.fail(error)
                        return yield* enroll(
                          addMilliseconds(input.at, 86_400_000),
                        )
                      }),
                    onSuccess: (current) =>
                      Effect.gen(function* () {
                        if (current.identity.expiresAt <= input.at) {
                          const authority =
                            yield* facts.resolveAdmittedLawFrontier({
                              computer: owned.computer,
                              lawFrontierDigest: current.lawFrontierDigest,
                            })
                          yield* authors.recover({
                            identity: owned.identity,
                            computer: owned.computer,
                            lawFrontierDigest: current.lawFrontierDigest,
                            authority: {
                              authorPolicy: authority.authorPolicy,
                              entitlement: authority.entitlement,
                              retention: authority.retention,
                              entitlementFrontierDigest:
                                authority.entitlementFrontierDigest,
                            },
                            prior: current.identity,
                            effectiveAt: input.at,
                            expiresAt: addMilliseconds(input.at, 86_400_000),
                            admittedAt: input.at,
                          })
                        }
                        return yield* authors.adoptLocalAuthor({
                          identity: owned.identity,
                          computer: owned.computer,
                          sourceLawFrontierDigest: current.lawFrontierDigest,
                          lawFrontierDigest,
                          authority: lawAuthority,
                          signatureDomain: SignatureDomain,
                          issuedAt: input.at,
                          expiresAt: addMilliseconds(input.at, 1),
                          admittedAt: input.at,
                        })
                      }),
                  }),
                )
            return facts
              .resolveCertifiedComputerAuthor({
                context: owned.ownerContext,
                computer: owned.computer,
                lawFrontierDigest,
              })
              .pipe(
                Effect.flatMap((prior) =>
                  prior.expiresAt <= input.at
                    ? authors
                        .recover({
                          identity: owned.identity,
                          computer: owned.computer,
                          lawFrontierDigest,
                          authority: lawAuthority,
                          prior,
                          effectiveAt: input.at,
                          expiresAt: addMilliseconds(input.at, 86_400_000),
                          admittedAt: input.at,
                        })
                        .pipe(Effect.andThen(resolve()))
                    : prior.expiresAt <= addMilliseconds(input.at, 1)
                      ? authors
                          .rotate({
                            identity: owned.identity,
                            computer: owned.computer,
                            lawFrontierDigest,
                            authority: lawAuthority,
                            prior,
                            effectiveAt: input.at,
                            expiresAt: addMilliseconds(input.at, 86_400_000),
                            admittedAt: input.at,
                          })
                          .pipe(Effect.andThen(resolve()))
                      : resolve(),
                ),
                Effect.catch((lookupError) =>
                  lookupError._tag === "FleetFactRepositoryError" &&
                  lookupError.code === "projection_missing"
                    ? enrollOrAdoptCurrent()
                    : Effect.fail(lookupError),
                ),
              )
          }),
        )
        if (
          author.identity.expiresAt <= addMilliseconds(input.at, 990_000) &&
          (yield* authors.certifies(owned.identity))
        ) {
          yield* authors.rotate({
            identity: owned.identity,
            computer: owned.computer,
            lawFrontierDigest,
            authority: lawAuthority,
            prior: author.identity,
            effectiveAt: input.at,
            expiresAt: addMilliseconds(input.at, 86_400_000),
            admittedAt: input.at,
          })
          author = yield* resolve()
        }
        if (
          fleetOwnerRefId(author.authority.context) !==
            fleetOwnerRefId(owned.ownerContext) ||
          author.identity.author.computer.computerId !==
            owned.computer.computerId
        ) {
          return yield* Effect.fail(
            failure(
              "author_unavailable",
              `The admitted author must be the local holder under the exact ${label}-owner Context.`,
            ),
          )
        }
        if (configuration.afterAuthorAdmitted !== undefined)
          yield* configuration.afterAuthorAdmitted({
            ownerContext: owned.ownerContext,
            computer: owned.computer,
            lawFrontierDigest,
            at: input.at,
          })
        const seatPolicy = yield* withVerifier(
          authorPolicy({
            family: "seat",
            scope,
            lawFrontierDigest,
            ownerContextId: fleetOwnerRefId(owned.ownerContext),
            activeFrom: authorityFrom,
            authorityNamespace,
          }),
        )
        const seatEntitlement = yield* withVerifier(
          entitlement({
            family: "seat",
            scope,
            lawFrontierDigest,
            revocationFrontierDigest,
            computerId: owned.computer.computerId,
            issuedAt: authorityFrom,
            authorityNamespace,
          }),
        )
        return {
          ...owned,
          scope,
          author,
          retention,
          seatPolicy,
          seatEntitlement,
        }
      })

    const append = (input: {
      readonly request: SeatedObjectRequest
      readonly authority: Effect.Success<ReturnType<typeof signingAuthority>>
      readonly record:
        | FleetSeatEnvelope
        | FleetSeatTransition
        | FleetSeatCheckpoint
      readonly previous: Parameters<typeof makeFrontier>[0]["previous"]
      readonly predecessor: Parameters<typeof makeEnvelope>[0]["previousFact"]
      readonly streamId: string
      readonly sequence: number
      readonly causalParents: Parameters<
        typeof makeEnvelope
      >[0]["causalParents"]
      readonly reads?: FleetFactCommitReads
    }) =>
      Effect.gen(function* () {
        const { authority, request } = input
        const causalParents = new Map(
          input.causalParents.map((parent) => [parent.factId, parent]),
        )
        for (const stream of input.previous?.streams ?? [])
          if (
            stream.streamId !== input.streamId &&
            stream.contiguousFact !== null &&
            !causalParents.has(stream.contiguousFact.factId)
          )
            causalParents.set(
              stream.contiguousFact.factId,
              stream.contiguousFact,
            )
        const envelope = yield* withVerifier(
          makeEnvelope({
            record: input.record,
            recordSchemaVersion: input.record.schemaVersion,
            family: "seat",
            taskId: request.objectId,
            scope: authority.scope,
            author: authority.author.identity.author,
            signingKeyId: authority.author.identity.signingKey.keyId,
            sign: authority.author.signCanonicalFleetFactPayload,
            authorPolicy: authority.seatPolicy,
            entitlement: authority.seatEntitlement,
            verifierComputer: authority.computer,
            assuranceBasisRef: authority.author.identity.author.certificateRef,
            assuranceBasisDigest:
              authority.author.identity.author.certificateDigest,
            causalParents: [...causalParents.values()],
            streamId: input.streamId,
            previousFact: input.predecessor,
            acceptedAt: request.at,
            sequence: input.sequence,
            retention: authority.retention,
          }),
        )
        const frontier = yield* withVerifier(
          makeFrontier({
            previous: input.previous,
            scope: authority.scope,
            computer: authority.computer,
            lawFrontierDigest: authority.seatPolicy.lawFrontierDigest,
            entitlementFrontierDigest:
              authority.seatEntitlement.entitlementDigest,
            observedAt: request.at,
            streamId: input.streamId,
            sequence: input.sequence,
            factId: envelope.factId,
          }),
        )
        yield* facts.admitLocal({
          envelope,
          frontier,
          expectedContext: authority.ownerContext,
          expectedComputer: authority.computer,
          expectedScope: authority.scope,
          certifyingKey: yield* authors.certifyingKey({
            identity: authority.identity,
            computer: authority.computer,
          }),
          certifiedAuthor: authority.author.identity,
          admittedAt: request.at,
          ...(input.reads === undefined ? {} : { reads: input.reads }),
        })
        return { envelope, frontier }
      })

    const activate = (request: SeatedObjectRequest, seat: FleetSeatEnvelope) =>
      Effect.gen(function* () {
        const authority = yield* signingAuthority(
          request,
          seat.lawFrontier.lawFrontierDigest,
        )
        const projection = yield* facts.resolveCurrentObjectProjection({
          scope: authority.scope,
          recordFamily: "seat",
          recordRef: request.objectId,
          lawFrontierDigest: seat.lawFrontier.lawFrontierDigest,
        })
        const initial = projection.objectFacts[0]
        if (!initial)
          return yield* Effect.fail(
            failure("seat_unavailable", `${label} birth is missing.`),
          )
        const unavailable = failure(
          "seat_unavailable",
          `Only the exact local signed ${label} birth can be activated.`,
        )
        if (projection.objectFacts.length !== 1)
          return yield* Effect.fail(unavailable)
        const birthAuthor = initial.envelope.payload.author
        yield* facts
          .resolveAdmittedCertifiedComputerAuthor({
            author: birthAuthor,
          })
          .pipe(
            Effect.catchIf(
              (cause) =>
                cause.code === "projection_missing" ||
                cause.code === "projection_ambiguous",
              () => Effect.fail(unavailable),
            ),
          )
        if (
          seat.status !== "birth" ||
          seat.holderComputer.computerId !== authority.computer.computerId ||
          canonicalJson(seat.recoveryAuthority) !==
            canonicalJson(recoveryAuthorityFor(authority)) ||
          !ownerPrincipalRefsEqual(
            seat.recoveryAuthority.owner,
            request.ownerPrincipal,
          )
        )
          return yield* Effect.fail(unavailable)
        const transition = decodeFleetSeatTransition({
          schemaVersion: FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
          kind: "activate",
          transitionId: `fleet-seat-transition:${yield* canonicalId(seatNamespace("activate"), seat.seatId, initial.factId)}`,
          object: seat.object,
          expectedRecoveryGeneration: seat.recoveryGeneration,
          expectedEpoch: seat.epoch,
          occurredAt: request.at,
        })
        if (applyFleetSeatTransition(seat, transition).status !== "applied") {
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `The exact ${label} activation was refused.`,
            ),
          )
        }
        yield* append({
          request,
          authority,
          record: transition,
          previous: projection.frontier,
          predecessor: factRef(initial.factId),
          streamId: initial.envelope.payload.stream.streamId,
          sequence: initial.envelope.payload.stream.sequence + 1,
          causalParents: [factRef(initial.factId)],
        })
        return yield* resolveSeat(request)
      })

    const sealSeat = (input: {
      readonly request: SeatedObjectRequest
      readonly authority: Effect.Success<ReturnType<typeof signingAuthority>>
      readonly scope: FleetFactScope
      readonly lawFrontierDigest: string
      readonly appended: Effect.Success<ReturnType<typeof append>>
      readonly reads: FleetFactCommitReads
    }) =>
      Effect.gen(function* () {
        const { appended } = input
        if (
          configuration.pairedComputersHeard === undefined ||
          !(yield* configuration.pairedComputersHeard)
        )
          return undefined
        const object = and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(
            outerFleetFacts.scopeIdentityId,
            journalScopeIdentityId(input.scope),
          ),
          eq(outerFleetFacts.recordFamily, "seat"),
          eq(outerFleetFacts.recordRef, input.request.objectId),
        )
        const sealedAt = yield* database.db
          .select({ position: max(sql<number>`${outerFleetFacts}.rowid`) })
          .from(outerFleetFacts)
          .where(
            and(
              object,
              eq(
                outerFleetFacts.recordSchemaVersion,
                FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
              ),
            ),
          )
          .get()
        const since = yield* database.db
          .select({ facts: count() })
          .from(outerFleetFacts)
          .where(
            and(
              object,
              gt(
                sql<number>`${outerFleetFacts}.rowid`,
                sealedAt?.position ?? 0,
              ),
            ),
          )
          .get()
        if ((since?.facts ?? 0) < FLEET_SEAT_CHECKPOINT_INTERVAL)
          return undefined
        const projection = yield* facts.resolveCurrentObjectProjection({
          scope: input.scope,
          lawFrontierDigest: input.lawFrontierDigest,
          recordFamily: "seat",
          recordRef: input.request.objectId,
        })
        const envelopes = projection.objectFacts.map(({ envelope }) => envelope)
        const { pairingOrder, standingBirth } = yield* seatWalkInputs(
          database,
          envelopes,
        )
        const walk = fleetSeatWalk(envelopes, pairingOrder, standingBirth)
        const plan =
          walk === null ? undefined : fleetSeatCheckpointDue(walk, envelopes)
        if (
          plan === undefined ||
          plan.through !== appended.envelope.factId ||
          plan.seat.holderComputer.computerId !==
            input.authority.computer.computerId
        )
          return undefined
        const { through, ...sealed } = plan
        const checkpoint: FleetSeatCheckpoint = {
          ...sealed,
          schemaVersion: FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
          checkpointId: `fleet-seat-checkpoint:${yield* canonicalId(seatNamespace("checkpoint"), plan.seat.seatId, through)}`,
          through: factRef(through),
          retired: [],
          issuedAt: input.request.at,
        }
        return yield* append({
          request: input.request,
          authority: input.authority,
          record: checkpoint,
          previous: appended.frontier,
          predecessor: factRef(through),
          streamId: appended.envelope.payload.stream.streamId,
          sequence: appended.envelope.payload.stream.sequence + 1,
          causalParents: [factRef(through)],
          reads: input.reads,
        })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            `${label} seat could not be sealed with a checkpoint; its history keeps growing until the next transition seals it.`,
          ).pipe(
            Effect.annotateLogs({ objectId: input.request.objectId, cause }),
            Effect.as(undefined),
          ),
        ),
      )

    const inspectLifecycle = (request: SeatedObjectRequest) =>
      resolveSeat(request, true).pipe(
        Effect.map(({ seat, binding, currentTransition }) => ({
          seat,
          lastAdmittedBinding: binding,
          currentTransition,
        })),
      )
    type Lifecycle = Effect.Success<ReturnType<typeof inspectLifecycle>>
    const lifecycleSteps = (
      request: SeatedObjectRequest,
      lawFrontierDigest: string,
    ) =>
      Effect.gen(function* () {
        const signed = yield* Effect.cached(
          signingAuthority(request, lawFrontierDigest),
        )
        const reads = fleetFactCommitReads()
        let appended: Effect.Success<ReturnType<typeof append>> | undefined
        const advance = (
          current: Lifecycle,
          transition: FleetSeatTransition,
          fence: ReadonlyArray<FleetFactRef> = [],
        ) =>
          Effect.gen(function* () {
            const authority = yield* signed
            const previousFact =
              current.lastAdmittedBinding.authorStreamHead.factRef
            if (
              previousFact === null ||
              applyFleetSeatTransition(current.seat, transition).status !==
                "applied"
            )
              return yield* Effect.fail(
                failure(
                  "seat_unavailable",
                  `The signed ${label} lifecycle transition is not valid under its exact predecessor.`,
                ),
              )
            const head =
              appended?.envelope.factId === previousFact
                ? {
                    author: appended.envelope.payload.author,
                    frontier: appended.frontier,
                  }
                : yield* facts
                    .resolveCurrentObjectProjection({
                      scope: current.seat.object.scope,
                      recordFamily: "seat",
                      recordRef: request.objectId,
                      lawFrontierDigest,
                    })
                    .pipe(
                      Effect.map((projection) => ({
                        author: projection.objectFacts.find(
                          (fact) => fact.factId === previousFact,
                        )?.envelope.payload.author,
                        frontier: projection.frontier,
                      })),
                    )
            const extendsOwnHead =
              head.author?.computer.computerId === authority.computer.computerId
            const localStreamId = `fleet-stream:${yield* canonicalId(seatNamespace("stream"), current.seat.seatId, authority.computer.computerId)}`
            const localHead = extendsOwnHead
              ? null
              : yield* facts.readAuthorStreamHead({
                  scope: authority.scope,
                  author: authority.author.identity.author,
                  streamId: localStreamId,
                })
            appended = yield* append(
              extendsOwnHead
                ? {
                    request,
                    authority,
                    record: transition,
                    previous: head.frontier,
                    predecessor: factRef(previousFact),
                    streamId:
                      current.lastAdmittedBinding.authorStreamHead.streamId,
                    sequence:
                      current.lastAdmittedBinding.authorStreamHead.sequence + 1,
                    causalParents: [factRef(previousFact), ...fence],
                    reads,
                  }
                : {
                    request,
                    authority,
                    record: transition,
                    previous: head.frontier,
                    predecessor:
                      localHead === null ? null : factRef(localHead.factId),
                    streamId: localStreamId,
                    sequence:
                      localHead === null
                        ? 1
                        : localHead.payload.stream.sequence + 1,
                    causalParents: [factRef(previousFact), ...fence],
                    reads,
                  },
            )
            appended =
              (yield* sealSeat({
                request,
                authority,
                scope: current.seat.object.scope,
                lawFrontierDigest,
                appended,
                reads,
              })) ?? appended
            return yield* inspectLifecycle(request)
          })
        return { signed, advance }
      })
    const transitionBase = (
      request: SeatedObjectRequest,
      current: Lifecycle,
      kind: FleetSeatTransition["kind"],
    ) =>
      Effect.gen(function* () {
        return {
          schemaVersion: FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
          kind,
          transitionId: `fleet-seat-transition:${yield* canonicalId(seatNamespace("lifecycle"), kind, current.seat.seatId, String(current.lastAdmittedBinding.authorStreamHead.factRef), request.at)}`,
          object: current.seat.object,
          expectedRecoveryGeneration: current.seat.recoveryGeneration,
          expectedEpoch: current.seat.epoch,
          occurredAt: request.at,
        }
      })
    const authorityStanding = (
      owned: Effect.Success<ReturnType<typeof owner>>,
      current: Lifecycle,
      request: SeatedObjectRequest,
    ) =>
      Effect.gen(function* () {
        const authority = current.seat.recoveryAuthority
        if (!ownerPrincipalRefsEqual(authority.owner, request.ownerPrincipal))
          return "foreign" as const
        if (
          canonicalJson(authority) ===
          canonicalJson(recoveryAuthorityFor(owned))
        )
          return "current" as const
        return "foreign" as const
      })
    const seatedStreamHead = (
      request: SeatedObjectRequest,
      current: Lifecycle,
    ) =>
      readSeatedStream({
        database,
        scope: current.seat.object.scope,
        groups: journalKinds.groups,
        subject: request.objectId,
        readable: (group, version) =>
          journalKinds.find(group, version) !== undefined,
      }).pipe(
        Effect.map((stream) => interpretSeatedStream(stream).chain.at(-1)),
        Effect.mapError((cause) =>
          failure(
            "seat_unavailable",
            `${label} authority could not read its seated stream head.`,
            cause,
          ),
        ),
      )
    const drainAndPark = (
      request: SeatedObjectRequest,
      initial: Lifecycle,
      park: {
        readonly parkingId: string
        readonly requestedSeatFactId: string
        readonly successor: string
      },
    ) =>
      Effect.gen(function* () {
        let current = initial
        const { advance } = yield* lifecycleSteps(
          request,
          initial.seat.lawFrontier.lawFrontierDigest,
        )
        if (current.seat.status === "active")
          current = yield* advance(
            current,
            decodeFleetSeatTransition(
              yield* transitionBase(request, current, "begin_drain"),
            ),
          )
        if (current.seat.status !== "draining")
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `Only an active or draining ${label} seat can be explicitly parked.`,
            ),
          )
        const required = yield* facts.resolveCurrentObjectProjection({
          scope: current.seat.object.scope,
          recordFamily: "seat",
          recordRef: request.objectId,
          lawFrontierDigest: current.seat.lawFrontier.lawFrontierDigest,
        })
        if (required.gaps.length !== 0)
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `${label} parking cannot omit an unresolved authority frontier gap.`,
            ),
          )
        const streamHead = yield* seatedStreamHead(request, current)
        return yield* advance(
          current,
          decodeFleetSeatTransition({
            ...(yield* transitionBase(request, current, "park")),
            parkingId: park.parkingId,
            successor: { computerId: park.successor },
            requestedSeatFact: factRef(park.requestedSeatFactId),
            expectedSeatTransitionId: current.seat.lastTransitionId,
            nextEpoch: current.seat.epoch + 1,
            requiredFactFrontier: required.frontier,
          }),
          streamHead === undefined ? [] : [factRef(streamHead.entryId)],
        )
      })
    const unrecordedLostClaims = (
      request: SeatedObjectRequest,
      current: Lifecycle,
    ) =>
      Effect.gen(function* () {
        const seatFacts = (yield* readSeatFacts({
          database,
          scope: current.seat.object.scope,
          subject: request.objectId,
        })).map(({ envelope }) => envelope)
        const recorded = new Set(
          current.seat.conflicts.map((conflict) => conflict.rightFact.factId),
        )
        const { pairingOrder, standingBirth } = yield* seatWalkInputs(
          database,
          seatFacts,
        )
        return fleetSeatLostClaims(
          seatFacts,
          pairingOrder,
          standingBirth,
        ).filter((claim) => !recorded.has(claim.loser.factId))
      }).pipe(
        Effect.mapError((cause) =>
          failure(
            "seat_unavailable",
            `${label} seat facts could not be read to settle a fork.`,
            cause,
          ),
        ),
      )

    const settleFork = (
      request: SeatedObjectRequest,
      initial: Lifecycle,
      advance: Effect.Success<ReturnType<typeof lifecycleSteps>>["advance"],
      me: string,
    ) =>
      Effect.gen(function* () {
        let current = initial
        const lost =
          current.seat.status === "active"
            ? yield* unrecordedLostClaims(request, current)
            : []
        if (lost.length > 0) {
          const since = Math.max(
            ...lost.flatMap((claim) =>
              claim.heads.map((head) => Date.parse(head.payload.authoredAt)),
            ),
          )
          if (!(yield* liveness.caughtUp(current.seat, since)))
            return yield* new SeatedObjectAuthorityError({
              code: "catching_up",
              message: `${label} was claimed by several computers on one lease, so this computer first hears from its paired computers before it records which claim holds.`,
            })
          for (const claim of lost)
            current = yield* advance(
              current,
              decodeFleetSeatTransition({
                ...(yield* transitionBase(request, current, "record_conflict")),
                kind: "record_conflict",
                conflict: {
                  conflictId: `fleet-seat-fork:${yield* canonicalId(seatNamespace("fork"), current.seat.seatId, claim.winner.factId, claim.loser.factId)}`,
                  leftFact: factRef(claim.winner.factId),
                  rightFact: factRef(claim.loser.factId),
                  externalEffectUncertain: false,
                  recordedAt: request.at,
                },
              }),
              claim.heads.map((head) => factRef(head.factId)),
            )
        }
        if (current.seat.status === "conflicted") {
          const adjudicationFact =
            current.lastAdmittedBinding.authorStreamHead.factRef
          if (adjudicationFact === null)
            return yield* Effect.fail(
              failure(
                "seat_unavailable",
                `The ${label} seat has no signed conflict record to adjudicate.`,
              ),
            )
          const targetLeaseNotAfter = new Date(
            Date.parse(request.at) + current.seat.leasePolicy.maximumLeaseMs,
          ).toISOString()
          const targetMaxRenewableUntil =
            targetLeaseNotAfter > current.seat.maxRenewableUntil
              ? targetLeaseNotAfter
              : current.seat.maxRenewableUntil
          current = yield* advance(
            current,
            decodeFleetSeatTransition({
              ...(yield* transitionBase(request, current, "adjudicate")),
              kind: "adjudicate",
              authority: current.seat.recoveryAuthority,
              expectedRecoveryRevision: current.seat.recoveryRevision,
              expectedSeatTransitionId: current.seat.lastTransitionId,
              lawFrontierDigest: current.seat.lawFrontier.lawFrontierDigest,
              entitlementFrontierDigest:
                current.seat.entitlementFrontier.entitlementFrontierDigest,
              controlFrontierDigest: current.seat.controlFrontierDigest,
              nextRecoveryRevision:
                current.seat.recoveryRevision +
                (targetMaxRenewableUntil > current.seat.maxRenewableUntil
                  ? 1
                  : 0),
              nextRecoveryGeneration: current.seat.recoveryGeneration + 1,
              targetComputer: { computerId: me },
              adjudicationFact: factRef(adjudicationFact),
              targetLeaseId: `lease:${family}:${yield* canonicalId(seatNamespace("adjudicate"), current.seat.seatId, request.at)}`,
              targetLeaseNotAfter,
              targetMaxRenewableUntil,
            }),
          )
        }
        if (current.seat.status === "adjudicated")
          current = yield* advance(
            current,
            decodeFleetSeatTransition(
              yield* transitionBase(request, current, "activate"),
            ),
          )
        return current === initial
          ? Option.none<Lifecycle>()
          : Option.some(current)
      })

    const settleForkOnceHeld = (
      request: SeatedObjectRequest,
      current: Lifecycle,
      advance: Effect.Success<ReturnType<typeof lifecycleSteps>>["advance"],
    ) =>
      Effect.gen(function* () {
        const me = (yield* localComputer.current()).computerId
        if (
          current.seat.status !== "active" ||
          current.seat.holderComputer.computerId !== me
        )
          return
        yield* settleFork(request, current, advance, me).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              `${label} fork was not recorded yet; the holder records it at its next upkeep.`,
              { objectId: request.objectId, cause },
            ),
          ),
        )
      })

    const maintain = (
      request: SeatedObjectRequest,
      initial: Lifecycle,
      recoverParked = false,
      holderAbsent = false,
      takeOverSeenAt?: number,
    ) =>
      Effect.gen(function* () {
        let current = initial
        const { signed, advance } = yield* lifecycleSteps(
          request,
          initial.seat.lawFrontier.lawFrontierDigest,
        )
        const renewed = yield* liveness.renewalsRead
        const heldHere =
          !holderAbsent &&
          current.seat.holderComputer.computerId ===
            (yield* localComputer.current()).computerId
        if (
          !renewed &&
          heldHere &&
          (current.seat.status === "active" ||
            current.seat.status === "conflicted" ||
            current.seat.status === "adjudicated")
        ) {
          if (!(yield* liveness.holdsHere(current.seat)))
            return yield* new SeatedObjectAuthorityError({
              code: "catching_up",
              message: `${label} is held by this computer, which its paired computers may not have heard for a while, so it first hears from them whether another took it over before it acts for it again.`,
            })
          yield* settleFork(
            request,
            current,
            advance,
            current.seat.holderComputer.computerId,
          )
          return yield* resolveSeat(request)
        }
        if (
          heldHere &&
          (current.seat.status === "conflicted" ||
            current.seat.status === "adjudicated" ||
            (current.seat.status === "active" &&
              leaseHeldAt(
                fleetSeatLease(current.seat),
                Date.parse(request.at),
              )))
        ) {
          const settled = yield* settleFork(
            request,
            current,
            advance,
            current.seat.holderComputer.computerId,
          )
          if (Option.isSome(settled)) return yield* resolveSeat(request)
        }
        const now = Date.parse(request.at)
        const windowClosing =
          !holderAbsent &&
          current.seat.status === "active" &&
          request.at < current.seat.maxRenewableUntil &&
          Date.parse(current.seat.maxRenewableUntil) - now <=
            current.seat.leasePolicy.maximumLeaseMs
        const rolledOverUntil = windowClosing
          ? yield* signed.pipe(
              Effect.flatMap((authority) =>
                authors
                  .certifyingKey({
                    identity: authority.identity,
                    computer: authority.computer,
                  })
                  .pipe(
                    Effect.map((root) => ({
                      authority,
                      rootCertified:
                        authority.author.identity.certifyingKeyId ===
                        root.keyId,
                    })),
                  ),
              ),
              Effect.map(({ authority, rootCertified }) => {
                const until = new Date(
                  Math.min(
                    now +
                      Math.max(
                        current.seat.leasePolicy.maximumUnattendedRenewalMs,
                        configuration.maximumUnattendedRenewalMs,
                      ),
                    Date.parse(authority.author.identity.expiresAt) -
                      current.seat.leasePolicy.clockUncertaintyMs -
                      current.seat.leasePolicy.safeRecoveryWaitMs -
                      current.seat.leasePolicy.maximumLeaseMs,
                  ),
                ).toISOString()
                return rootCertified && until > current.seat.maxRenewableUntil
                  ? Option.some(until)
                  : Option.none<string>()
              }),
            )
          : Option.none<string>()
        const reseat =
          windowClosing &&
          Option.isNone(rolledOverUntil) &&
          current.seat.leasePolicy.everySinkImmediatelyFenceable
        if (
          !holderAbsent &&
          current.seat.status === "active" &&
          request.at > current.seat.leaseNotAfter &&
          request.at < current.seat.maxRenewableUntil
        ) {
          if (
            !(yield* liveness.caughtUp(
              current.seat,
              Date.parse(current.seat.leaseNotAfter),
            ))
          )
            return yield* new SeatedObjectAuthorityError({
              code: "catching_up",
              message: `${label} lease ran out at ${current.seat.leaseNotAfter}, so this computer first hears from its paired computers whether another took it over before it holds it again.`,
            })
          current = yield* advance(
            current,
            decodeFleetSeatTransition({
              ...(yield* transitionBase(request, current, "resume")),
              expectedSeatTransitionId: current.seat.lastTransitionId,
              nextLeaseId: `lease:${family}:${yield* canonicalId(seatNamespace("resume"), current.seat.seatId, request.at)}`,
              nextLeaseNotAfter: new Date(
                Math.min(
                  now + current.seat.leasePolicy.maximumLeaseMs,
                  Date.parse(current.seat.maxRenewableUntil),
                ),
              ).toISOString(),
            }),
          )
          if (!reseat) {
            yield* settleForkOnceHeld(request, current, advance)
            return yield* resolveSeat(request)
          }
        }
        if (
          !holderAbsent &&
          !reseat &&
          current.seat.status === "active" &&
          leaseHeldAt(fleetSeatLease(current.seat), now)
        ) {
          const nextLeaseNotAfter = new Date(
            Math.min(
              now + current.seat.leasePolicy.maximumLeaseMs,
              Date.parse(current.seat.maxRenewableUntil),
            ),
          ).toISOString()
          const renewalDue = leaseRenewalDue(
            fleetSeatLease(current.seat),
            now,
            request.renewal ?? SEAT_RENEWAL,
          )
          if (renewalDue && Option.isSome(rolledOverUntil)) {
            current = yield* advance(
              current,
              decodeFleetSeatTransition({
                ...(yield* transitionBase(request, current, "roll_over")),
                kind: "roll_over",
                authority: current.seat.recoveryAuthority,
                expectedRecoveryRevision: current.seat.recoveryRevision,
                expectedSeatTransitionId: current.seat.lastTransitionId,
                lawFrontierDigest: current.seat.lawFrontier.lawFrontierDigest,
                entitlementFrontierDigest:
                  current.seat.entitlementFrontier.entitlementFrontierDigest,
                controlFrontierDigest: current.seat.controlFrontierDigest,
                nextRecoveryRevision: current.seat.recoveryRevision + 1,
                targetLeaseId: `lease:${family}:${yield* canonicalId(seatNamespace("roll-over"), current.seat.seatId, request.at)}`,
                targetLeaseNotAfter: new Date(
                  Math.min(
                    now + current.seat.leasePolicy.maximumLeaseMs,
                    Date.parse(rolledOverUntil.value),
                  ),
                ).toISOString(),
                targetMaxRenewableUntil: rolledOverUntil.value,
              }),
            )
          } else if (
            renewalDue &&
            nextLeaseNotAfter > current.seat.leaseNotAfter
          ) {
            current = yield* advance(
              current,
              decodeFleetSeatTransition({
                ...(yield* transitionBase(request, current, "renew")),
                nextLeaseId: `lease:${family}:${yield* canonicalId(seatNamespace("renew"), current.seat.seatId, request.at)}`,
                nextLeaseNotAfter,
              }),
            )
          }
          return yield* resolveSeat(request)
        }
        if (reseat) {
          const head = current.lastAdmittedBinding.authorStreamHead.factRef
          if (head === null)
            return yield* Effect.fail(
              failure(
                "seat_unavailable",
                `The ${label} seat has no signed head to re-seat from.`,
              ),
            )
          current = yield* drainAndPark(request, current, {
            parkingId: `parking:${family}:${yield* canonicalId(seatNamespace("reseat"), current.seat.seatId, request.at)}`,
            requestedSeatFactId: head,
            successor: current.seat.holderComputer.computerId,
          })
        }
        if (holderAbsent && current.seat.status === "draining")
          return yield* Effect.fail(
            failure(
              "recovery_not_safe",
              `${label} is being handed over by computer ${current.seat.holderComputer.computerId}, and the hand-over has not reached this computer yet.`,
            ),
          )
        if (
          !((recoverParked || reseat) && current.seat.status === "parked") &&
          !["active", "expired", "recovery_pending", "recovered"].includes(
            current.seat.status,
          )
        )
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `${label} lifecycle is not locally renewable or recoverable.`,
            ),
          )
        const safeAfter = new Date(
          Date.parse(current.seat.maxRenewableUntil) +
            current.seat.leasePolicy.clockUncertaintyMs +
            current.seat.leasePolicy.safeRecoveryWaitMs,
        ).toISOString()
        const forcedBeforeFenceHorizon = request.at < safeAfter
        const me = (yield* localComputer.current()).computerId
        const successor =
          current.seat.status === "parked"
            ? current.seat.parkedFor?.computerId
            : undefined
        const successorStanding =
          recoverParked &&
          forcedBeforeFenceHorizon &&
          successor !== undefined &&
          successor !== me
            ? yield* removedFromOwner(request, successor)
            : ("kept" as const)
        const successorRemoved = successorStanding === "removed"
        if (successorStanding === "removed_peers_unheard")
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message: `${label} was handed to computer ${successor}, which was removed; it is taken back once every paired computer has been heard from since this computer started, or after its fencing horizon ${safeAfter}.`,
          })
        const successorSilence =
          recoverParked &&
          forcedBeforeFenceHorizon &&
          holderAbsent &&
          successor !== undefined &&
          successor !== me &&
          !successorRemoved
            ? yield* liveness.claim(current.seat)
            : undefined
        if (successorSilence?.kind === "led")
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message:
              successorSilence.decider === null
                ? `${label} was handed to computer ${successor}, which has not taken it, and this computer does not decide where its seats move: it has not worked out the computer that does yet.`
                : `${label} was handed to computer ${successor}, which has not taken it, and computer ${successorSilence.decider} decides where its seats move, so only a grant from it moves the seat here.`,
            possibleAt: successorSilence.possibleAt,
          })
        if (successorSilence?.kind === "heard")
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message: `${label} was handed to computer ${successor}, which this computer has heard from too recently to take it instead; it can be taken after ${successorSilence.possibleAt} if that computer stays silent and has not taken it.`,
            possibleAt: successorSilence.possibleAt,
          })
        if (
          successorSilence?.kind === "silent" &&
          !peersSpeakAtLeast(
            database,
            yield* liveness.claimants(current.seat),
            PARKED_SEAT_TAKEN_OVER_PEER_PROTOCOL,
          )
        )
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message: `${label} was handed to computer ${successor}, which has not taken it and is silent, but a paired computer runs an older Outer that does not let another computer take a handed-over Task before its fencing horizon ${safeAfter}; it moves once every paired computer has updated, or after that horizon.`,
            possibleAt: safeAfter,
          })
        const successorSilent = successorSilence?.kind === "silent"
        const takeoverAt = fleetSeatTakeoverAt(current.seat)
        const takingOver =
          takeOverSeenAt !== undefined &&
          holderAbsent &&
          current.seat.status === "active"
        const leaseRunning =
          renewed && takingOver && takeOverSeenAt <= Date.parse(takeoverAt)
        const holderRemoved =
          takingOver &&
          (yield* removedFromOwner(
            request,
            current.seat.holderComputer.computerId,
          )) === "removed"
        if (leaseRunning && !holderRemoved) {
          const possibleAt = new Date(
            Date.parse(takeoverAt) + now - takeOverSeenAt,
          ).toISOString()
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message: `${label} is held by computer ${current.seat.holderComputer.computerId}, whose last lease this computer holds ends at ${current.seat.leaseNotAfter}; it can be taken over after ${possibleAt}.`,
            possibleAt,
          })
        }
        const holderSilence =
          holderAbsent && current.seat.status === "active" && !holderRemoved
            ? yield* liveness.claim(current.seat)
            : undefined
        if (holderSilence?.kind === "led")
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message:
              holderSilence.decider === null
                ? `${label} is held by computer ${current.seat.holderComputer.computerId}, and this computer does not decide where its seats move: it has not worked out the computer that does yet.`
                : `${label} is held by computer ${current.seat.holderComputer.computerId}, and computer ${holderSilence.decider} decides where its seats move, so only a grant from it moves the seat here.`,
            possibleAt: holderSilence.possibleAt,
          })
        if (holderSilence?.kind === "heard") {
          const versionGap = peerProtocolGap(
            database,
            current.seat.holderComputer.computerId,
          )
          return yield* versionGap === "none"
            ? new SeatedObjectAuthorityError({
                code: "recovery_not_safe",
                message: `${label} is held by computer ${current.seat.holderComputer.computerId}, which this computer has heard from too recently to take it over; it can be taken over after ${holderSilence.possibleAt} if that computer stays silent.`,
                possibleAt: holderSilence.possibleAt,
              })
            : new SeatedObjectAuthorityError({
                code: "recovery_not_safe",
                message: `${label} is held by computer ${current.seat.holderComputer.computerId}, which runs ${versionGap === "paired-older" ? "an older" : "a newer"} Outer than this computer, so the two cannot exchange and this computer cannot tell whether it is still running there; it can be taken over once ${versionGap === "paired-older" ? "that computer" : "this computer"} has updated, or once that computer is removed.`,
              })
        }
        if (
          forcedBeforeFenceHorizon &&
          !takingOver &&
          !(current.seat.status === "parked"
            ? current.seat.parkedFor?.computerId === me ||
              successorRemoved ||
              successorSilent
            : current.seat.leasePolicy.everySinkImmediatelyFenceable)
        )
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message: `${label} recovery must wait until the admitted fencing horizon ${safeAfter}.`,
            possibleAt: safeAfter,
          })
        if (
          holderAbsent &&
          !takingOver &&
          !successorRemoved &&
          !successorSilent &&
          (current.seat.status === "active" ||
            current.seat.status === "parked") &&
          forcedBeforeFenceHorizon
        )
          return yield* new SeatedObjectAuthorityError({
            code: "recovery_not_safe",
            message:
              current.seat.status === "parked"
                ? `${label} was handed to another computer, which holds it until its fencing horizon ${safeAfter}.`
                : `${label} is held by computer ${current.seat.holderComputer.computerId} until its fencing horizon ${safeAfter}.`,
            possibleAt: safeAfter,
          })
        const handedHere =
          current.seat.status === "parked" &&
          current.seat.parkedFor?.computerId === me
        const claimScope = current.seat.object.scope
        if (
          !reseat &&
          !handedHere &&
          !holderRemoved &&
          !successorRemoved &&
          claimScope.kind === "space" &&
          !(yield* liveness.caughtUp(
            current.seat,
            successorSilence?.kind === "silent"
              ? (successorSilence.heardAt ?? 0)
              : holderSilence === undefined || renewed
                ? Date.parse(current.seat.leaseNotAfter)
                : (holderSilence.heardAt ?? 0),
          ))
        )
          return yield* new SeatedObjectAuthorityError({
            code: "catching_up",
            message: `${label}'s holder went quiet, so this computer first hears from its paired computers whether another took it over before it claims it.`,
          })
        if (current.seat.status === "active" && !holderAbsent)
          current = yield* advance(
            current,
            decodeFleetSeatTransition(
              yield* transitionBase(request, current, "expire"),
            ),
          )
        if (
          current.seat.status === "expired" ||
          (holderAbsent && current.seat.status === "active") ||
          ((recoverParked || reseat) && current.seat.status === "parked")
        ) {
          const recoveringOwner = yield* owner(request)
          yield* authorityStanding(recoveringOwner, current, request)
          const recoveryAuthority = yield* signed
          const recoveredUnder = { authority: current.seat.recoveryAuthority }
          const streamHead = forcedBeforeFenceHorizon
            ? yield* seatedStreamHead(request, current)
            : undefined
          const beginning = {
            ...(yield* transitionBase(request, current, "begin_recovery")),
            kind: "begin_recovery",
            expectedRecoveryRevision: current.seat.recoveryRevision,
            expectedSeatTransitionId: current.seat.lastTransitionId,
            lawFrontierDigest: current.seat.lawFrontier.lawFrontierDigest,
            entitlementFrontierDigest:
              current.seat.entitlementFrontier.entitlementFrontierDigest,
            controlFrontierDigest: current.seat.controlFrontierDigest,
            recoveryId: `recovery:${family}:${yield* canonicalId(seatNamespace("recovery"), current.seat.seatId, String(current.seat.recoveryGeneration), request.at)}`,
            targetComputer: recoveryAuthority.computer,
            nextRecoveryGeneration: current.seat.recoveryGeneration + 1,
            safeAfter,
            authorityDecisionDigest: yield* withVerifier(
              digestValue({
                owner: request.ownerPrincipal,
                authority: current.seat.recoveryAuthority,
                predecessor: current.lastAdmittedBinding,
                at: request.at,
                safeAfter,
              }),
            ),
            ...recoveredUnder,
            forcedBeforeFenceHorizon,
          }
          const removedComputer =
            successorRemoved && successor !== undefined
              ? { successorRemoved: { computer: { computerId: successor } } }
              : holderRemoved
                ? {
                    holderRemoved: {
                      computer: {
                        computerId: current.seat.holderComputer.computerId,
                      },
                    },
                  }
                : undefined
          current = yield* advance(
            current,
            decodeFleetSeatTransition(
              removedComputer === undefined
                ? beginning
                : { ...beginning, ...removedComputer },
            ),
            streamHead === undefined ? [] : [factRef(streamHead.entryId)],
          )
        }
        if (
          current.seat.status === "recovery_pending" &&
          current.seat.recovery !== null
        ) {
          const recoveryFactId =
            current.lastAdmittedBinding.authorStreamHead.factRef
          if (recoveryFactId === null)
            return yield* Effect.fail(
              failure(
                "seat_unavailable",
                "The admitted recovery transition has no signed fact head.",
              ),
            )
          const recoveryAuthor = yield* signed
          const targetMaxRenewableUntil = new Date(
            Math.min(
              Date.parse(request.at) +
                Math.max(
                  current.seat.leasePolicy.maximumUnattendedRenewalMs,
                  configuration.maximumUnattendedRenewalMs,
                ),
              Date.parse(recoveryAuthor.author.identity.expiresAt) -
                current.seat.leasePolicy.clockUncertaintyMs -
                current.seat.leasePolicy.safeRecoveryWaitMs -
                current.seat.leasePolicy.maximumLeaseMs,
            ),
          ).toISOString()
          current = yield* advance(
            current,
            decodeFleetSeatTransition({
              ...(yield* transitionBase(request, current, "commit_recovery")),
              kind: "commit_recovery",
              authority: current.seat.recoveryAuthority,
              expectedRecoveryRevision: current.seat.recoveryRevision,
              nextRecoveryRevision:
                current.seat.recoveryRevision +
                (targetMaxRenewableUntil > current.seat.maxRenewableUntil
                  ? 1
                  : 0),
              expectedSeatTransitionId: current.seat.lastTransitionId,
              lawFrontierDigest: current.seat.lawFrontier.lawFrontierDigest,
              entitlementFrontierDigest:
                current.seat.entitlementFrontier.entitlementFrontierDigest,
              controlFrontierDigest: current.seat.controlFrontierDigest,
              recoveryId: current.seat.recovery.recoveryId,
              recoveryFact: factRef(recoveryFactId),
              targetLeaseId: `lease:${family}:${yield* canonicalId(seatNamespace("recovered-lease"), current.seat.seatId, request.at)}`,
              targetLeaseNotAfter: addMilliseconds(
                request.at,
                current.seat.leasePolicy.maximumLeaseMs,
              ),
              targetMaxRenewableUntil,
            }),
          )
        }
        if (current.seat.status === "recovered")
          current = yield* advance(
            current,
            decodeFleetSeatTransition(
              yield* transitionBase(request, current, "activate"),
            ),
          )
        yield* settleForkOnceHeld(request, current, advance)
        return yield* resolveSeat(request)
      })
    const elapsed = yield* continuousTimeNanos
    const startedAt = yield* Clock.currentTimeMillis
    const startedMonotonic = yield* elapsed
    const neverAheadOfStart = (wall: number) =>
      Effect.map(elapsed, (monotonic) =>
        Math.min(
          wall,
          startedAt + Number((monotonic - startedMonotonic) / 1_000_000n),
        ),
      )
    const decided = <A, E2, R>(
      input: SeatedObjectRequest,
      operation: (request: SeatedObjectRequest) => Effect.Effect<A, E2, R>,
    ) =>
      boundary(
        withSqliteTransaction(
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            operation({ ...input, at: new Date(now).toISOString() }),
          ),
          database,
        ),
      )

    const ensure = (request: SeatedObjectRequest) =>
      Effect.gen(function* () {
        const owned = yield* owner(request)
        const scope: FleetFactScope = journalSpaceScope(owned.space.spaceId)
        const current = yield* inspectLifecycle(request).pipe(
          Effect.catch((cause) =>
            cause.code === "seat_absent"
              ? Effect.succeed(null)
              : Effect.fail(cause),
          ),
        )
        if (current !== null) {
          const standing = current
          if (
            (yield* authorityStanding(owned, standing, request)) ===
              "foreign" ||
            !ownerPrincipalRefsEqual(
              standing.seat.recoveryAuthority.owner,
              request.ownerPrincipal,
            ) ||
            standing.seat.holderComputer.computerId !==
              owned.computer.computerId
          ) {
            return yield* Effect.fail(
              failure(
                "owner_unavailable",
                `Current ${label} authority belongs to another owner, root, or holder.`,
              ),
            )
          }
          if (standing.seat.status === "birth")
            return yield* activate(request, standing.seat)
          return yield* maintain(request, standing)
        }
        yield* requireHome(request, owned.computer.computerId)
        const lawFrontierDigest = yield* withVerifier(
          digestValue({
            namespace: seatNamespace("genesis"),
            [configuration.genesisKey]: request.objectId,
            space: owned.space,
            owner: owned.ownerContext,
            anchor: fleetAuthorityAnchor(owned.identity).id,
          }),
        )
        const authority = yield* signingAuthority(request, lawFrontierDigest)
        const trustHead = authority.author.authority.frontier.streams.find(
          (stream) => stream.contiguousFact !== null,
        )
        if (!trustHead?.contiguousFact) {
          return yield* Effect.fail(
            failure(
              "author_unavailable",
              `${label} birth requires its admitted owner-certified author predecessor.`,
            ),
          )
        }
        const seed = yield* withVerifier(
          makeFrontier({
            previous: null,
            scope,
            computer: authority.computer,
            lawFrontierDigest,
            entitlementFrontierDigest:
              authority.seatEntitlement.entitlementDigest,
            observedAt: request.at,
            streamId: trustHead.streamId,
            sequence: trustHead.contiguousSequence,
            factId: trustHead.contiguousFact.factId,
          }),
        )
        const leasePolicy = {
          policyId: `seat-policy:space-${family}`,
          revision: 1,
          maximumLeaseMs: 300_000,
          clockUncertaintyMs: 30_000,
          safeRecoveryWaitMs: 360_000,
          maximumUnattendedRenewalMs: configuration.maximumUnattendedRenewalMs,
          everySinkImmediatelyFenceable: true,
        }
        const seatId = `seat:${family}:${yield* canonicalId(seatNamespace("identity"), request.objectId, canonicalJson(scope))}`
        const seat = decodeFleetSeatEnvelope({
          schemaVersion: FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
          seatId,
          object: { family, objectId: request.objectId, scope },
          holderComputer: authority.computer,
          recoveryGeneration: 1,
          epoch: 1,
          leaseId: `lease:${family}:${yield* canonicalId(seatNamespace("lease"), seatId, request.at)}`,
          leaseNotAfter: addMilliseconds(
            request.at,
            leasePolicy.maximumLeaseMs,
          ),
          maxRenewableUntil: new Date(
            Math.min(
              Date.parse(request.at) + leasePolicy.maximumUnattendedRenewalMs,
              Date.parse(authority.author.identity.expiresAt) -
                leasePolicy.clockUncertaintyMs -
                leasePolicy.safeRecoveryWaitMs -
                leasePolicy.maximumLeaseMs,
            ),
          ).toISOString(),
          leasePolicy: {
            ...leasePolicy,
            policyDigest: yield* withVerifier(digestValue(leasePolicy)),
          },
          recoveryAuthority: recoveryAuthorityFor(authority),
          recoveryRevision: 1,
          predecessorFact: trustHead.contiguousFact,
          lawFrontier: seed,
          entitlementFrontier: seed,
          controlFrontierDigest: yield* withVerifier(
            digestValue({
              namespace: seatNamespace("control-frontier"),
              lawFrontierDigest,
              owner: authority.ownerContext,
              holder: authority.computer,
              anchor: fleetAuthorityAnchor(authority.identity).id,
              authorFrontier: authority.author.authority.frontier.frontierId,
            }),
          ),
          status: "birth",
          parkedFor: null,
          handoff: null,
          recovery: null,
          conflicts: [],
          lastTransitionId: `fleet-seat-transition:${yield* canonicalId(seatNamespace("birth"), seatId, lawFrontierDigest)}`,
          updatedAt: request.at,
        })
        yield* append({
          request,
          authority,
          record: seat,
          previous: seed,
          predecessor: null,
          streamId: `fleet-stream:${yield* canonicalId(seatNamespace("stream"), seatId, authority.computer.computerId)}`,
          sequence: 1,
          causalParents: [trustHead.contiguousFact],
        })
        return yield* activate(request, seat)
      })

    const holdsAuthority = (
      owned: Effect.Success<ReturnType<typeof owner>>,
      current: Lifecycle,
      request: SeatedObjectRequest,
    ) =>
      authorityStanding(owned, current, request).pipe(
        Effect.map((standing) => standing !== "foreign"),
      )

    const handoffParkingId = (
      seatId: string,
      computerId: string,
      factId: string,
    ) =>
      canonicalId(seatNamespace("handoff"), seatId, computerId, factId).pipe(
        Effect.map((id) => `parking:${family}:${id}`),
      )
    const parkedFor = (current: Lifecycle, computerId: string) =>
      Effect.succeed(
        current.seat.status === "parked" &&
          current.seat.parkedFor?.computerId === computerId,
      )

    const forkChecks = new Map<string, number>()
    const unrecordedFork = (request: SeatedObjectRequest) =>
      Effect.gen(function* () {
        const current = yield* inspectLifecycle(request)
        if (
          current.seat.status === "conflicted" ||
          current.seat.status === "adjudicated"
        )
          return true
        if (current.seat.status !== "active") return false
        const seen = (yield* readSeatFacts({
          database,
          scope: current.seat.object.scope,
          subject: request.objectId,
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              "seat_unavailable",
              `${label} seat facts could not be read to look for a fork.`,
              cause,
            ),
          ),
        )).length
        if (forkChecks.get(request.objectId) === seen) return false
        const lost = yield* unrecordedLostClaims(request, current)
        if (lost.length === 0) forkChecks.set(request.objectId, seen)
        return lost.length > 0
      })

    const take = (request: SeatedObjectRequest, takeOverSeenAt?: number) =>
      Effect.gen(function* () {
        const owned = yield* owner(request)
        const inspected = yield* inspectLifecycle(request)
        if (!(yield* holdsAuthority(owned, inspected, request)))
          return yield* Effect.fail(
            failure(
              "owner_unavailable",
              `Current ${label} authority belongs to another owner or root.`,
            ),
          )
        const current = inspected
        if (
          current.seat.status === "parked" ||
          current.seat.holderComputer.computerId !== owned.computer.computerId
        )
          yield* requireHome(request, owned.computer.computerId)
        if (current.seat.status === "parked")
          return yield* maintain(
            request,
            current,
            true,
            !(yield* parkedFor(current, owned.computer.computerId)),
          )
        if (
          current.seat.holderComputer.computerId !== owned.computer.computerId
        )
          return yield* maintain(request, current, false, true, takeOverSeenAt)
        if (current.seat.status === "birth")
          return yield* activate(request, current.seat)
        return yield* maintain(request, current)
      })

    const keep = (request: SeatedObjectRequest) =>
      Effect.gen(function* () {
        const owned = yield* owner(request)
        const current = yield* inspectLifecycle(request)
        if (!(yield* holdsAuthority(owned, current, request)))
          return yield* Effect.fail(
            failure(
              "owner_unavailable",
              `Current ${label} authority belongs to another owner or root.`,
            ),
          )
        if (
          current.seat.status === "parked" ||
          current.seat.holderComputer.computerId !== owned.computer.computerId
        )
          return yield* new SeatedObjectAuthorityError({
            code: "held_elsewhere",
            message: `${label} is held by computer ${current.seat.holderComputer.computerId}, not by this computer.`,
          })
        if (current.seat.status === "birth")
          return yield* activate(request, current.seat)
        return yield* maintain(request, current)
      })

    const handOff = (request: SeatedObjectRequest, target: string) =>
      Effect.gen(function* () {
        const owned = yield* owner(request)
        let current = yield* inspectLifecycle(request)
        if (
          !(yield* holdsAuthority(owned, current, request)) ||
          target === owned.computer.computerId
        )
          return yield* Effect.fail(
            failure(
              "owner_unavailable",
              `A ${label} seat is handed off by its owner's holder to another of the owner's computers.`,
            ),
          )
        if (current.seat.status === "parked") {
          if (yield* parkedFor(current, target))
            return yield* resolveSeat(request, true)
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `The ${label} seat is already parked for another computer.`,
            ),
          )
        }
        if (
          current.seat.holderComputer.computerId !== owned.computer.computerId
        )
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `This computer does not hold the ${label} seat; computer ${current.seat.holderComputer.computerId} does.`,
            ),
          )
        if (current.seat.status === "birth")
          yield* activate(request, current.seat)
        else yield* maintain(request, current)
        current = yield* inspectLifecycle(request)
        const head = current.lastAdmittedBinding.authorStreamHead.factRef
        if (head === null)
          return yield* Effect.fail(
            failure(
              "seat_unavailable",
              `The ${label} seat has no signed head to hand off from.`,
            ),
          )
        yield* drainAndPark(request, current, {
          parkingId: yield* handoffParkingId(current.seat.seatId, target, head),
          requestedSeatFactId: head,
          successor: target,
        })
        return yield* resolveSeat(request, true)
      })

    return {
      ensure: (input: SeatedObjectRequest) => decided(input, ensure),
      take: (input: SeatedObjectRequest) =>
        decided(input, (request) => take(request)),
      keep: (input: SeatedObjectRequest) => decided(input, keep),
      takeOver: (input: SeatedObjectRequest) =>
        decided(input, (request) =>
          Effect.flatMap(neverAheadOfStart(Date.parse(request.at)), (seenAt) =>
            take(request, seenAt),
          ),
        ),
      handOff: (input: SeatedObjectRequest & { readonly target: string }) =>
        decided(input, (request) => handOff(request, input.target)),
      unrecordedFork: (input: SeatedObjectRequest) =>
        decided(input, unrecordedFork),
    }
  })
