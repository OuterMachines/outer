import {
  collectiveIdentityFingerprint,
  collectivePeopleView,
  collectivePersonIds,
  type CollectivePeopleView,
} from "@outer/gate/contracts/collective-authority"
import {
  COLLECTIVE_CONTEXT_SCHEMA_VERSION,
  collectiveGatewaySigningBytes,
  collectivePersonSigningBytes,
  type CollectiveContext,
  type CollectiveContextRef,
  type CollectiveGatewayRecord,
  type CollectivePersonRecord,
  type CollectiveRole,
} from "@outer/gate/contracts/collective-context"
import {
  personRef,
  type ContextIdentity,
  type ContextIdentityDisplayMetadata,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  type FleetFactJsonValueSchema,
} from "@outer/gate/contracts/fleet-fact"
import {
  collectivePolicySigningBytes,
  type CollectivePolicyRecord,
} from "@outer/gate/contracts/managed-policy"
import type { FleetCollectiveAuthorityIdentity } from "@outer/gate/contracts/fleet-owner-public-authority"
import { Clock, Context, Data, Effect, Layer, type Schema } from "effect"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { PersonMembers } from "#outer/fleet/person-members"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-owner-public-authority"
import * as Crypto from "@outer/utils/crypto"

export class CollectiveIdentityLifecycleError extends Data.TaggedError(
  "CollectiveIdentityLifecycleError",
)<{
  readonly code: "refused" | "unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

export type CollectiveState = {
  readonly collective: CollectiveContext
  readonly people: CollectivePeopleView
  readonly identity: FleetCollectiveAuthorityIdentity
}

type CollectiveIdentityLifecycleApi = {
  readonly found: (input: {
    readonly personId: string
    readonly display: ContextIdentityDisplayMetadata
  }) => Effect.Effect<
    {
      readonly collective: CollectiveContext
      readonly founder: ContextIdentity
    },
    CollectiveIdentityLifecycleError
  >
  readonly load: (
    owner: CollectiveContextRef,
  ) => Effect.Effect<CollectiveState, CollectiveIdentityLifecycleError>
  readonly signRecord: (input: {
    readonly owner: CollectiveContextRef
    readonly signer: ContextIdentityRef
    readonly person: ContextIdentityRef
    readonly role: CollectiveRole | null
  }) => Effect.Effect<
    {
      readonly record: CollectivePersonRecord
      readonly signer: ContextIdentity
    },
    CollectiveIdentityLifecycleError
  >
  readonly signGatewayRecord: (input: {
    readonly owner: CollectiveContextRef
    readonly signer: ContextIdentityRef
    readonly computerId: string
    readonly enrolled: boolean
  }) => Effect.Effect<
    {
      readonly record: CollectiveGatewayRecord
      readonly signer: ContextIdentity
    },
    CollectiveIdentityLifecycleError
  >
  readonly signPolicyRecord: (input: {
    readonly owner: CollectiveContextRef
    readonly signer: ContextIdentityRef
    readonly policy: Schema.Schema.Type<typeof FleetFactJsonValueSchema>
  }) => Effect.Effect<
    {
      readonly record: CollectivePolicyRecord
      readonly signer: ContextIdentity
    },
    CollectiveIdentityLifecycleError
  >
  readonly signBytes: (input: {
    readonly signer: ContextIdentityRef
    readonly bytes: Uint8Array
  }) => Effect.Effect<
    { readonly keyId: string; readonly signatureMultibase: string },
    CollectiveIdentityLifecycleError
  >
  readonly identityOf: (
    person: ContextIdentityRef,
  ) => Effect.Effect<ContextIdentity, CollectiveIdentityLifecycleError>
}

export class CollectiveIdentityLifecycle extends Context.Service<
  CollectiveIdentityLifecycle,
  CollectiveIdentityLifecycleApi
>()("@outer/distro/CollectiveIdentityLifecycle") {}

export const collectiveIdentityLifecycleLayer = Layer.effect(
  CollectiveIdentityLifecycle,
  Effect.gen(function* () {
    const crypto = yield* FleetRosterCrypto
    const collectives = yield* CollectiveContextPersistenceRepository
    const contexts = yield* ContextIdentityPersistenceRepository
    const computerKey = yield* ComputerKeyService
    const members = yield* PersonMembers
    const random = yield* Crypto.Crypto
    const refused = (message: string) =>
      new CollectiveIdentityLifecycleError({ code: "refused", message })
    const boundary = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause instanceof CollectiveIdentityLifecycleError
            ? cause
            : new CollectiveIdentityLifecycleError({
                code: "unavailable",
                message: "The collective's people could not be read or signed.",
                cause,
              }),
        ),
      )
    const now = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )
    const identityOf = (person: ContextIdentityRef) =>
      contexts
        .getIdentity(person)
        .pipe(
          Effect.flatMap((identity) =>
            identity === null
              ? Effect.fail(
                  refused(
                    `This computer does not know ${person.contextIdentityId}'s members.`,
                  ),
                )
              : Effect.succeed(identity),
          ),
        )
    const signBytes = (input: {
      readonly signer: ContextIdentityRef
      readonly bytes: Uint8Array
    }) =>
      Effect.gen(function* () {
        const standing = yield* members.self(input.signer)
        if (standing === undefined)
          return yield* refused(
            `This computer is not one of ${input.signer.contextIdentityId}'s devices, so it cannot sign for them.`,
          )
        const pair = yield* computerKey.signingKeyPair()
        return {
          keyId: standing.key.keyId,
          signatureMultibase: yield* crypto.signEd25519({
            payload: input.bytes,
            privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
          }),
        }
      })
    const sign = (input: {
      readonly collectiveContextId: string | null
      readonly signer: ContextIdentityRef
      readonly person: ContextIdentityRef
      readonly role: CollectiveRole | null
    }) =>
      Effect.gen(function* () {
        const standing = yield* members.self(input.signer)
        if (standing === undefined)
          return yield* refused(
            `This computer is not one of ${input.signer.contextIdentityId}'s devices, so it cannot sign for them.`,
          )
        const unsigned = {
          recordId: `mem_${yield* random.randomUUIDv4}`,
          person: input.person,
          role: input.role,
          signedAt: yield* now,
          signer: input.signer,
          signerKeyId: standing.key.keyId,
        }
        const signed = yield* signBytes({
          signer: input.signer,
          bytes: collectivePersonSigningBytes({
            collectiveContextId: input.collectiveContextId,
            record: unsigned,
          }),
        })
        return {
          record: {
            ...unsigned,
            signature: signed.signatureMultibase,
          } satisfies CollectivePersonRecord,
          signer: yield* identityOf(input.signer),
        }
      })
    const load = (owner: CollectiveContextRef) =>
      Effect.gen(function* () {
        const collective = yield* collectives.getCollective(owner)
        if (collective === null)
          return yield* refused("This computer does not hold the collective.")
        const persons = new Map<string, ContextIdentity>()
        for (const id of collectivePersonIds(collective.identity)) {
          const identity = yield* contexts.getIdentity(personRef(id))
          if (identity !== null) persons.set(id, identity)
        }
        const people = yield* collectivePeopleView({
          identity: collective.identity,
          persons: (id) => persons.get(id),
        }).pipe(Effect.provideService(FleetEd25519Verifier, crypto))
        return {
          collective,
          people,
          identity: {
            schemaVersion: COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION,
            collectiveContextId: collective.identity.collectiveContextId,
            people: collective.identity.people,
            persons: [...persons.values()],
            createdAt: collective.createdAt,
            updatedAt: collective.updatedAt,
          },
        } satisfies CollectiveState
      })
    return CollectiveIdentityLifecycle.of({
      found: (input) =>
        boundary(
          Effect.gen(function* () {
            const founder = personRef(input.personId)
            const { record } = yield* sign({
              collectiveContextId: null,
              signer: founder,
              person: founder,
              role: "admin",
            })
            const collectiveContextId = yield* collectiveIdentityFingerprint(
              record,
            ).pipe(Effect.provideService(FleetEd25519Verifier, crypto))
            return {
              collective: {
                schemaVersion: COLLECTIVE_CONTEXT_SCHEMA_VERSION,
                identity: { collectiveContextId, people: [record] },
                display: input.display,
                status: "active",
                createdAt: record.signedAt,
                updatedAt: record.signedAt,
              } satisfies CollectiveContext,
              founder: yield* identityOf(founder),
            }
          }),
        ),
      load: (owner) => boundary(load(owner)),
      signRecord: (input) =>
        boundary(
          sign({
            collectiveContextId: input.owner.collectiveContextId,
            signer: input.signer,
            person: input.person,
            role: input.role,
          }),
        ),
      signGatewayRecord: (input) =>
        boundary(
          Effect.gen(function* () {
            const standing = yield* members.self(input.signer)
            if (standing === undefined)
              return yield* refused(
                `This computer is not one of ${input.signer.contextIdentityId}'s devices, so it cannot sign for them.`,
              )
            const unsigned = {
              recordId: `gwr_${yield* random.randomUUIDv4}`,
              computerId: input.computerId,
              enrolled: input.enrolled,
              signedAt: yield* now,
              signer: input.signer,
              signerKeyId: standing.key.keyId,
            }
            const signed = yield* signBytes({
              signer: input.signer,
              bytes: collectiveGatewaySigningBytes({
                collectiveContextId: input.owner.collectiveContextId,
                record: unsigned,
              }),
            })
            return {
              record: {
                ...unsigned,
                signature: signed.signatureMultibase,
              } satisfies CollectiveGatewayRecord,
              signer: yield* identityOf(input.signer),
            }
          }),
        ),
      signPolicyRecord: (input) =>
        boundary(
          Effect.gen(function* () {
            const standing = yield* members.self(input.signer)
            if (standing === undefined)
              return yield* refused(
                `This computer is not one of ${input.signer.contextIdentityId}'s devices, so it cannot sign for them.`,
              )
            const unsigned = {
              recordId: `pol_${yield* random.randomUUIDv4}`,
              policy: input.policy,
              signedAt: yield* now,
              signer: input.signer,
              signerKeyId: standing.key.keyId,
            }
            const signed = yield* signBytes({
              signer: input.signer,
              bytes: collectivePolicySigningBytes({
                collectiveContextId: input.owner.collectiveContextId,
                record: unsigned,
              }),
            })
            return {
              record: {
                ...unsigned,
                signature: signed.signatureMultibase,
              } satisfies CollectivePolicyRecord,
              signer: yield* identityOf(input.signer),
            }
          }),
        ),
      signBytes: (input) => boundary(signBytes(input)),
      identityOf: (person) => boundary(identityOf(person)),
    })
  }),
)
