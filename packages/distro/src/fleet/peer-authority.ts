import {
  contextMemberPublicKey,
  currentComputerMember,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { fleetOwnerMemberView } from "@outer/gate/contracts/fleet-owner-public-authority"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { outerFleetReplicaBootstraps } from "#outer/database/fleet-fact-schema"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import type {
  FleetFactSyncFrontierRequest,
  FleetFactSyncOwnerRequest,
  FleetFactSyncStreamsRequest,
} from "@outer/gate/contracts/fleet-fact-sync"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Context, Data, Effect, Layer, Option, Schema } from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { withSqliteReadSnapshot } from "#outer/database/sqlite-transaction"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { FleetFactAdmissionRegistry } from "#outer/fleet/fact-admission-registry"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"
import { collectiveStanding } from "#outer/collectives/collective-standing"
import { spaceOwnerOf, spaceStanding } from "#outer/spaces/space-standing"
import {
  FleetOwnerPublicAuthority,
  fleetOwnerIdentityId,
} from "#outer/fleet/owner-public-authority"

export class FleetPeerAuthorityError extends Data.TaggedError(
  "FleetPeerAuthorityError",
)<{
  readonly code:
    | "authentication_refused"
    | "pairing_refused"
    | "owner_refused"
    | "space_refused"
    | "policy_refused"
    | "family_refused"
    | "verification_unavailable"
  readonly message: string
  readonly currentPolicyRevision?: number
  readonly notHeldHere?: true
  readonly cause?: unknown
}> {}
type FleetPeerAuthorityBinding = Omit<
  FleetFactSyncFrontierRequest,
  "author" | "streamId" | "ruleId" | "family" | "additionalVersions"
>
type FleetPeerAuthorityRule = Pick<
  FleetFactSyncFrontierRequest,
  "ruleId" | "family" | "additionalVersions"
>
const denied = (code: FleetPeerAuthorityError["code"], message: string) =>
  Effect.fail(new FleetPeerAuthorityError({ code, message }))
const earliest = (instants: ReadonlyArray<string>) =>
  instants.reduce((first, instant) => (instant < first ? instant : first))

export const fleetPairingAuthorityBinding = (pair: GatewayPairedComputer) => ({
  pairId: pair.pairId,
  personId: pair.personId,
  peerComputerId: pair.peer.computerId,
  peerKeyId: pair.peerKey.keyId,
  status: pair.status,
  revokedAt: pair.revokedAt,
  createdAt: pair.createdAt,
})

export const makeFleetPeerAuthority = Effect.gen(function* () {
  const verifier = yield* FleetEd25519Verifier
  const database = yield* SqliteGatewayDatabase
  const identities = yield* ContextIdentityPersistenceRepository
  const collectives = yield* CollectiveContextPersistenceRepository
  const ownerAuthority = yield* FleetOwnerPublicAuthority
  const pairings = yield* OuterComputerPairingRepository
  const localComputer = yield* LocalComputerIdentity
  const spaces = yield* OuterSpacesRepository
  const policies = yield* SpaceRepository
  const facts = yield* FleetFactRepository
  const families = yield* FleetFactAdmissionRegistry
  const pairedComputer = (input: {
    readonly auth: GatewayAuthContext
    readonly request: {
      readonly sourceComputer: { readonly computerId: string }
      readonly targetComputer: { readonly computerId: string }
    }
    readonly at: string
  }) =>
    Effect.gen(function* () {
      const auth = yield* Schema.decodeUnknownEffect(ComputerAuthContextSchema)(
        input.auth,
      )
      const target = yield* localComputer.current()
      if (
        auth.computerId !== input.request.sourceComputer.computerId ||
        target.computerId !== input.request.targetComputer.computerId ||
        target.computerId === auth.computerId ||
        (auth.expiresAt !== undefined &&
          auth.expiresAt !== null &&
          auth.expiresAt <= input.at)
      )
        return yield* denied(
          "authentication_refused",
          "Fact synchronization requires exact distinct authenticated source and target computers.",
        )
      const pair = yield* pairings.getPairedComputerByPairId(
        auth.computerPairId,
      )
      const account =
        pair === null
          ? null
          : yield* identities.getActiveLocalAuthBindingForContext(
              personRef(pair.personId),
            )
      if (
        pair === null ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.personId !== auth.personId ||
        pair.peer.computerId !== auth.computerId ||
        account === null
      )
        return yield* denied(
          "pairing_refused",
          "Fact synchronization requires the current paired computer of an active person.",
        )
      const localOwner = personRef(auth.personId)
      return { auth, target, pair, localOwner }
    })
  const authorizeOwner = (input: {
    readonly auth: GatewayAuthContext
    readonly request: Pick<
      FleetFactSyncOwnerRequest,
      "sourceComputer" | "targetComputer" | "owner"
    >
  }) =>
    withSqliteReadSnapshot(
      Effect.gen(function* () {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const request = input.request
        const {
          target,
          pair,
          localOwner: person,
        } = yield* pairedComputer({ auth: input.auth, request, at })
        if (
          request.owner.kind === "context_identity"
            ? !ownerPrincipalRefsEqual(person, request.owner)
            : (yield* collectives.getCollective(request.owner)) === null ||
              (yield* collectiveStanding(database, {
                collectiveContextId: request.owner.collectiveContextId,
                contextIdentityId: person.contextIdentityId,
              })) === null
        )
          return yield* denied(
            "owner_refused",
            "A person's own computer receives only that person's Context and the collectives the person belongs to.",
          )
        return { target, pairId: pair.pairId, at }
      }),
      database,
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof FleetPeerAuthorityError
          ? cause
          : new FleetPeerAuthorityError({
              code: "verification_unavailable",
              message:
                "Current owner synchronization authority could not be established.",
              cause,
            }),
      ),
    )
  const authorizeRules = (input: {
    readonly auth: GatewayAuthContext
    readonly request: FleetPeerAuthorityBinding
    readonly rules: ReadonlyArray<FleetPeerAuthorityRule>
    readonly refusals: "each" | "first"
    readonly requesterHistoryPending?: true
    readonly requester?: FleetFactSyncStreamsRequest["requester"]
  }) =>
    withSqliteReadSnapshot(
      Effect.gen(function* () {
        const request = input.request
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()
        const { auth, target, pair, localOwner } = yield* pairedComputer({
          auth: input.auth,
          request,
          at: now,
        })
        const standing = ownerPrincipalRefsEqual(localOwner, request.owner)
          ? null
          : yield* spaceStanding(database, {
              spaceId: request.space.spaceId,
              contextIdentityId: localOwner.contextIdentityId,
            })
        const owner =
          ownerPrincipalRefsEqual(localOwner, request.owner) ||
          standing !== null
            ? request.owner
            : yield* Effect.gen(function* () {
                const replica = yield* database.db
                  .select()
                  .from(outerFleetReplicaBootstraps)
                  .where(
                    and(
                      eq(outerFleetReplicaBootstraps.pairId, pair.pairId),
                      eq(
                        outerFleetReplicaBootstraps.ownerIdentityId,
                        fleetOwnerIdentityId(request.owner),
                      ),
                      eq(
                        outerFleetReplicaBootstraps.ownerKind,
                        request.owner.kind,
                      ),
                      eq(
                        outerFleetReplicaBootstraps.spaceId,
                        request.space.spaceId,
                      ),
                      eq(
                        outerFleetReplicaBootstraps.issuerComputerId,
                        auth.computerId,
                      ),
                      eq(
                        outerFleetReplicaBootstraps.localComputerId,
                        target.computerId,
                      ),
                    ),
                  )
                  .get()
                const pairingDigest = yield* verifier.sha256(
                  new TextEncoder().encode(
                    canonicalJson(fleetPairingAuthorityBinding(pair)),
                  ),
                )
                if (
                  replica === undefined ||
                  replica.pairingDigest !== pairingDigest
                )
                  return yield* denied(
                    "space_refused",
                    "The paired peer has no exact verified public replica authority for this remote-owner Space.",
                  )
                return request.owner
              })
        if (!ownerPrincipalRefsEqual(owner, request.owner))
          return yield* denied(
            "space_refused",
            "The authenticated pairing is not bound to the requested owner authority.",
          )
        const stored = yield* spaceOwnerOf(database, request.space.spaceId)
        if (
          stored !== undefined &&
          (stored.kind !== request.owner.kind ||
            stored.id !== fleetOwnerIdentityId(request.owner))
        )
          return yield* denied(
            "space_refused",
            "The requested Space belongs to another owner.",
          )
        const space = yield* spaces.getUserSpaceById(
          owner,
          request.space.spaceId,
        )
        if (!space)
          return yield* Effect.fail(
            new FleetPeerAuthorityError({
              code: "space_refused",
              message:
                "The requested Space is not held for this owner on this computer.",
              notHeldHere: true,
            }),
          )
        const law = yield* policies.loadCurrentLaw(space.id)
        if (law.replication.length === 0)
          return yield* denied(
            "policy_refused",
            "The Space's rules state no replication law.",
          )
        const entitled = (
          recordFamily: FleetPeerAuthorityRule["family"]["recordFamily"],
          version: {
            readonly ruleId: string
            readonly recordSchemaVersion: string
          },
        ) =>
          Effect.gen(function* () {
            const family = {
              recordFamily,
              recordSchemaVersion: version.recordSchemaVersion,
            }
            if (!(yield* families.supportsFamily(family)))
              return yield* denied(
                "family_refused",
                "The requested family and schema version lack an installed domain admission owner.",
              )
            const rule = law.replication.find(
              (candidate) => candidate.ruleId === version.ruleId,
            )
            const matches = (candidate: typeof rule, computerId: string) =>
              candidate !== undefined &&
              candidate.subject.computer.computerId === computerId &&
              ownerPrincipalRefsEqual(candidate.subject.owner, owner) &&
              candidate.recordFamily === family.recordFamily &&
              candidate.recordSchemaVersion === family.recordSchemaVersion &&
              candidate.actions.includes("read") &&
              candidate.expiresAt > now
            const held = law.replication.filter((candidate) =>
              matches(candidate, target.computerId),
            )
            if (!rule || !matches(rule, auth.computerId) || held.length === 0)
              return yield* denied(
                "policy_refused",
                "Both full computers require explicit current read entitlement for the exact replicated family and schema version.",
              )
            return {
              rule,
              until: earliest([
                rule.expiresAt,
                held
                  .map((candidate) => candidate.expiresAt)
                  .reduce((last, instant) => (instant > last ? instant : last)),
              ]),
            }
          })
        const entitledRule = (selection: FleetPeerAuthorityRule) =>
          Effect.gen(function* () {
            const named = yield* entitled(selection.family.recordFamily, {
              ruleId: selection.ruleId,
              recordSchemaVersion: selection.family.recordSchemaVersion,
            })
            const untils = [named.until]
            for (const version of selection.additionalVersions ?? []) {
              const additional = yield* entitled(
                selection.family.recordFamily,
                version,
              ).pipe(
                Effect.map(Option.some),
                Effect.catchIf(
                  (cause) =>
                    cause.code === "family_refused" ||
                    (cause.code === "policy_refused" &&
                      cause.currentPolicyRevision === undefined),
                  () => Effect.succeed(Option.none()),
                ),
              )
              if (Option.isSome(additional)) untils.push(additional.value.until)
            }
            return { rule: named.rule, refusal: null, until: earliest(untils) }
          })
        const rules = yield* Effect.forEach(input.rules, (selection) =>
          input.refusals === "first"
            ? entitledRule(selection)
            : entitledRule(selection).pipe(
                Effect.catchIf(
                  (cause) =>
                    cause.code === "family_refused" ||
                    (cause.code === "policy_refused" &&
                      cause.currentPolicyRevision === undefined),
                  (cause) =>
                    Effect.succeed({
                      rule: null,
                      refusal: {
                        code:
                          cause.code === "family_refused"
                            ? ("family_refused" as const)
                            : ("policy_refused" as const),
                        message: cause.message,
                      },
                      until: null,
                    }),
                ),
              ),
        )
        const publicAuthority = yield* ownerAuthority.resolve({
          owner,
          spaceId: request.space.spaceId,
          at: now,
        })
        const asMember = standing?.kind === "member"
        const requesterContext = asMember ? localOwner : request.owner
        const requesterIdentity = asMember
          ? (yield* ownerAuthority.resolve({ owner: localOwner, at: now }))
              .identity
          : publicAuthority.identity
        const certifyingKey = yield* fleetOwnerMemberView(
          requesterIdentity,
        ).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.map((view) => {
            const member = currentComputerMember(
              view,
              request.sourceComputer.computerId,
            )
            return member === undefined
              ? undefined
              : contextMemberPublicKey(member)
          }),
          Effect.orElseSucceed(() => undefined),
        )
        if (certifyingKey === undefined)
          return yield* denied(
            "verification_unavailable",
            asMember
              ? "The asking computer is not one of its person's current members on this computer."
              : "The asking computer is not one of the owner's current members on this computer.",
          )
        const requesterAuthor = facts.resolveCurrentCertifiedComputerAuthor({
          context: requesterContext,
          computer: request.sourceComputer,
        })
        const named = input.requester
        const peerAuthor =
          input.requesterHistoryPending === true
            ? null
            : named === undefined
              ? yield* requesterAuthor
              : yield* requesterAuthor.pipe(
                  Effect.map((held) =>
                    canonicalJson(held.identity.author) === canonicalJson(named)
                      ? held
                      : null,
                  ),
                  Effect.catchIf(
                    (cause) => cause.code === "projection_missing",
                    () => Effect.succeed(null),
                  ),
                )
        const targetAuthor = yield* facts.resolveCurrentCertifiedComputerAuthor(
          {
            context: request.owner,
            computer: target,
          },
        )
        if (
          (peerAuthor !== null &&
            peerAuthor.identity.issuedAt > latestPeerTime(now)) ||
          targetAuthor.identity.issuedAt > latestPeerTime(now) ||
          (peerAuthor !== null && peerAuthor.identity.expiresAt <= now) ||
          targetAuthor.identity.expiresAt <= now
        )
          return yield* denied(
            "authentication_refused",
            "Fact exchange requires unexpired independently admitted full-computer author identities.",
          )
        if (law.revision !== request.expectedPolicyRevision)
          return yield* Effect.fail(
            new FleetPeerAuthorityError({
              code: "policy_refused",
              message:
                "The authorized peer must refresh its exact Space law revision.",
              currentPolicyRevision: law.revision,
            }),
          )
        return {
          owner,
          requesterContext,
          space,
          law,
          rules: rules.map(({ rule, refusal }) => ({ rule, refusal })),
          peerAuthor,
          targetAuthor,
          certifyingKey,
          publicAuthority,
          pairId: pair.pairId,
          target,
          at: now,
          validUntil: earliest([
            targetAuthor.identity.expiresAt,
            ...rules.flatMap(({ until }) => (until === null ? [] : [until])),
            ...(peerAuthor === null ? [] : [peerAuthor.identity.expiresAt]),
            ...(certifyingKey.validUntil === null
              ? []
              : [certifyingKey.validUntil]),
            ...(auth.expiresAt === undefined || auth.expiresAt === null
              ? []
              : [auth.expiresAt]),
          ]),
        }
      }),
      database,
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof FleetPeerAuthorityError
          ? cause
          : new FleetPeerAuthorityError({
              code: "verification_unavailable",
              message:
                "Current fact synchronization authority could not be established.",
              cause,
            }),
      ),
    )
  return {
    authorizeOwner,
    authorizeComputer: (input: {
      readonly auth: GatewayAuthContext
      readonly request: {
        readonly sourceComputer: { readonly computerId: string }
        readonly targetComputer: { readonly computerId: string }
      }
    }) =>
      Effect.gen(function* () {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const { target, pair, localOwner } = yield* pairedComputer({
          ...input,
          at,
        })
        return {
          target,
          pairId: pair.pairId,
          person: localOwner,
          peerComputerId: pair.peer.computerId,
        }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof FleetPeerAuthorityError
            ? cause
            : new FleetPeerAuthorityError({
                code: "verification_unavailable",
                message:
                  "The paired computer's current authority could not be established.",
                cause,
              }),
        ),
      ),
    authorizeRules: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetPeerAuthorityBinding
      readonly rules: ReadonlyArray<FleetPeerAuthorityRule>
      readonly requesterHistoryPending?: true
      readonly requester?: FleetFactSyncStreamsRequest["requester"]
    }) => authorizeRules({ ...input, refusals: "each" }),
    authorize: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetPeerAuthorityBinding & FleetPeerAuthorityRule
      readonly requesterHistoryPending?: true
    }) =>
      authorizeRules({
        ...input,
        rules: [input.request],
        refusals: "first",
      }).pipe(
        Effect.flatMap(({ rules, ...current }) => {
          const peerRule = rules[0]?.rule
          return peerRule === null || peerRule === undefined
            ? denied(
                "policy_refused",
                "Fact synchronization names one entitled rule.",
              )
            : Effect.succeed({ ...current, peerRule })
        }),
      ),
  }
})
export type FleetPeerAuthorityApi = Effect.Success<
  typeof makeFleetPeerAuthority
>
export class FleetPeerAuthority extends Context.Service<
  FleetPeerAuthority,
  FleetPeerAuthorityApi
>()("@outer/distro/FleetPeerAuthority") {}
export const fleetPeerAuthorityLayer = Layer.effect(
  FleetPeerAuthority,
  makeFleetPeerAuthority,
)
