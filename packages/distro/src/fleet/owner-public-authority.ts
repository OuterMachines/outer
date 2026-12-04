import {
  COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION,
  FleetOwnerPublicAuthoritySchema,
  fleetOwnerIdentityId as publicIdentityId,
  fleetOwnerMemberView,
  verifyFleetOwnerPublicAuthority,
  type FleetOwnerPublicAuthority as PublicAuthority,
} from "@outer/gate/contracts/fleet-owner-public-authority"
import {
  FleetEd25519Verifier,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  computerCertifyingKey,
  contextMemberAt,
} from "@outer/gate/contracts/context-identity"
import type { FleetSeatRecoveryAuthority } from "@outer/gate/contracts/fleet-seat"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq } from "drizzle-orm"
import { Context, Data, Effect, Layer, Schema } from "effect"
import { CollectiveIdentityLifecycle } from "#outer/collectives/collective-identity-lifecycle"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { outerFleetReplicaBootstraps } from "#outer/database/fleet-fact-schema"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

export const fleetOwnerIdentityId = (owner: FleetOwnerRef) =>
  owner.kind === "context_identity"
    ? owner.contextIdentityId
    : owner.collectiveContextId

export const ownerHoldsSeatRecovery = (
  authority: FleetSeatRecoveryAuthority,
  publicAuthority: { readonly identity: PublicAuthority["identity"] },
) =>
  authority.owner.kind ===
    (publicAuthority.identity.schemaVersion ===
    COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
      ? "collective"
      : "context_identity") &&
  fleetOwnerIdentityId(authority.owner) ===
    publicIdentityId(publicAuthority.identity)

export const ownerCertifyingKeyAt = (input: {
  readonly identity: PublicAuthority["identity"]
  readonly certifyingKeyId: string
  readonly computer: { readonly computerId: string }
  readonly at: string
}) =>
  Effect.gen(function* () {
    const view = yield* fleetOwnerMemberView(input.identity).pipe(Effect.option)
    if (view._tag === "None") return undefined
    return contextMemberAt(view.value, input.certifyingKeyId, input.at) ===
      undefined
      ? undefined
      : computerCertifyingKey(view.value, {
          keyId: input.certifyingKeyId,
          computerId: input.computer.computerId,
        })
  })

export class FleetOwnerPublicAuthorityError extends Data.TaggedError(
  "FleetOwnerPublicAuthorityError",
)<{ readonly message: string; readonly cause?: unknown }> {}
const refuse = (message: string) =>
  Effect.fail(new FleetOwnerPublicAuthorityError({ message }))

const makeFleetOwnerPublicAuthority = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const contexts = yield* ContextIdentityPersistenceRepository
  const collectives = yield* CollectiveContextPersistenceRepository
  const lifecycle = yield* CollectiveIdentityLifecycle
  const verifier = yield* FleetEd25519Verifier
  const verifiedByOwner = new Map<
    string,
    { readonly content: string; readonly authority: PublicAuthority }
  >()
  const verifiedOnce = (authority: PublicAuthority) =>
    Effect.gen(function* () {
      const ownerId = publicIdentityId(authority.identity)
      const content = canonicalJson(authority)
      const remembered = verifiedByOwner.get(ownerId)
      if (remembered?.content === content) return remembered.authority
      const verified = yield* verifyFleetOwnerPublicAuthority(authority)
      verifiedByOwner.set(ownerId, { content, authority: verified })
      return verified
    })
  const resolve = (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId?: string
    readonly at: string
  }) =>
    Effect.gen(function* () {
      const authority: PublicAuthority = yield* Effect.gen(function* () {
        if (input.owner.kind === "context_identity") {
          const identity = yield* contexts.getIdentity(input.owner)
          if (!identity)
            return yield* refuse(
              "The requested Context has no verified public identity.",
            )
          return { identity }
        }
        const local = yield* collectives.getCollective(input.owner)
        if (local) {
          const state = yield* lifecycle.load(input.owner)
          return { identity: state.identity }
        }
        if (input.spaceId === undefined)
          return yield* refuse(
            "Remote Collective public authority requires its exact admitted Space replica.",
          )
        const replicas = yield* database.db
          .select()
          .from(outerFleetReplicaBootstraps)
          .where(
            and(
              eq(outerFleetReplicaBootstraps.ownerKind, input.owner.kind),
              eq(
                outerFleetReplicaBootstraps.ownerIdentityId,
                input.owner.collectiveContextId,
              ),
              eq(outerFleetReplicaBootstraps.spaceId, input.spaceId),
            ),
          )
        const originals = yield* Effect.forEach(replicas, (replica) =>
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(FleetOwnerPublicAuthoritySchema),
            { onExcessProperty: "error" },
          )(replica.ownerAuthorityJson),
        )
        const original = originals[0]
        if (
          !original ||
          originals.some(
            (entry) => canonicalJson(entry) !== canonicalJson(original),
          )
        )
          return yield* refuse(
            "The Collective Space has no unambiguous admitted public replica authority.",
          )
        return original
      })
      const verified = yield* verifiedOnce(authority)
      const identity = verified.identity
      const actualOwner =
        identity.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
          ? {
              kind: "collective",
              collectiveContextId: identity.collectiveContextId,
            }
          : {
              kind: "context_identity",
              contextIdentityId: identity.contextIdentityId,
            }
      const at = Date.parse(input.at)
      if (
        canonicalJson(actualOwner) !== canonicalJson(input.owner) ||
        !Number.isFinite(at) ||
        new Date(at).toISOString() !== input.at
      )
        return yield* refuse(
          "The requested owner public authority is foreign or names no exact time.",
        )
      return verified
    }).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError((cause) =>
        cause instanceof FleetOwnerPublicAuthorityError
          ? cause
          : new FleetOwnerPublicAuthorityError({
              message:
                "The exact public owner authority could not be verified.",
              cause,
            }),
      ),
    )
  const resolveHeld = (input: {
    readonly owner: FleetOwnerRef
    readonly at: string
  }) =>
    Effect.gen(function* () {
      if (
        input.owner.kind === "context_identity" ||
        (yield* collectives.getCollective(input.owner))
      )
        return yield* resolve(input)
      const replica = yield* database.db
        .select({ spaceId: outerFleetReplicaBootstraps.spaceId })
        .from(outerFleetReplicaBootstraps)
        .where(
          and(
            eq(outerFleetReplicaBootstraps.ownerKind, input.owner.kind),
            eq(
              outerFleetReplicaBootstraps.ownerIdentityId,
              input.owner.collectiveContextId,
            ),
          ),
        )
        .orderBy(asc(outerFleetReplicaBootstraps.spaceId))
        .limit(1)
        .get()
      return yield* resolve({
        ...input,
        ...(replica === undefined ? {} : { spaceId: replica.spaceId }),
      })
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof FleetOwnerPublicAuthorityError
          ? cause
          : new FleetOwnerPublicAuthorityError({
              message: "The owner's admitted replica could not be read.",
              cause,
            }),
      ),
    )
  return { resolve, resolveHeld }
})
export class FleetOwnerPublicAuthority extends Context.Service<
  FleetOwnerPublicAuthority,
  Effect.Success<typeof makeFleetOwnerPublicAuthority>
>()("@outer/distro/FleetOwnerPublicAuthority") {}
export const fleetOwnerPublicAuthorityLayer = Layer.effect(
  FleetOwnerPublicAuthority,
  makeFleetOwnerPublicAuthority,
)
