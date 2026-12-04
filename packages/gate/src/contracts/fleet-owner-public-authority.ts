import {
  collectiveMemberView,
  collectivePeopleView,
} from "@outer/gate/contracts/collective-authority"
import {
  CollectiveContextIdSchema,
  CollectivePeopleSchema,
} from "@outer/gate/contracts/collective-context"
import {
  ContextIdentitySchema,
  computerCertifyingKey,
  contextMemberAt,
  type ContextIdentity,
  type ContextMemberView,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Schema } from "effect"

export const COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION =
  "collective-fleet-authority.v1" as const

export const FleetCollectiveAuthorityIdentitySchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION),
  collectiveContextId: CollectiveContextIdSchema,
  people: CollectivePeopleSchema,
  persons: Schema.Array(ContextIdentitySchema),
  createdAt: SpaceTimestampSchema,
  updatedAt: SpaceTimestampSchema,
})
export type FleetCollectiveAuthorityIdentity = Schema.Schema.Type<
  typeof FleetCollectiveAuthorityIdentitySchema
>
export const FleetOwnerPublicIdentitySchema = Schema.Union([
  ContextIdentitySchema,
  FleetCollectiveAuthorityIdentitySchema,
])
export type FleetOwnerPublicIdentity =
  | ContextIdentity
  | FleetCollectiveAuthorityIdentity
export const FleetOwnerPublicAuthoritySchema = Schema.Struct({
  identity: FleetOwnerPublicIdentitySchema,
})
export type FleetOwnerPublicAuthority = Schema.Schema.Type<
  typeof FleetOwnerPublicAuthoritySchema
>
export type FleetOwnerUnheardCertifier = {
  readonly certifyingKeyId: string
  readonly computerId: string
  readonly admittedAt: string
}
export class FleetOwnerPublicAuthorityError extends Data.TaggedError(
  "FleetOwnerPublicAuthorityError",
)<{
  readonly message: string
  readonly unheardCertifier?: FleetOwnerUnheardCertifier
}> {}
const refuse = (message: string) =>
  Effect.fail(new FleetOwnerPublicAuthorityError({ message }))

const collectiveFleetPeople = (identity: FleetCollectiveAuthorityIdentity) => {
  const persons = new Map(
    identity.persons.map((person) => [person.contextIdentityId, person]),
  )
  return collectivePeopleView({
    identity: {
      collectiveContextId: identity.collectiveContextId,
      people: identity.people,
    },
    persons: (id) => persons.get(id),
  }).pipe(
    Effect.map((people) => ({
      people,
      persons: (id: string) => persons.get(id),
    })),
  )
}

const memberViewRefused = (identity: FleetOwnerPublicIdentity) =>
  new FleetOwnerPublicAuthorityError({
    message:
      identity.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
        ? "The collective's people could not be verified against their own members."
        : "A person's identity requires members signed from the computer whose key names the person.",
  })

export const fleetOwnerMemberView = (
  identity: FleetOwnerPublicIdentity,
): Effect.Effect<
  ContextMemberView,
  FleetOwnerPublicAuthorityError,
  FleetEd25519Verifier
> =>
  identity.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
    ? collectiveFleetPeople(identity).pipe(
        Effect.flatMap(collectiveMemberView),
        Effect.mapError(() => memberViewRefused(identity)),
      )
    : contextMemberView(identity).pipe(
        Effect.mapError(() => memberViewRefused(identity)),
      )

export const fleetOwnerIdentityId = (identity: FleetOwnerPublicIdentity) =>
  identity.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION
    ? identity.collectiveContextId
    : identity.contextIdentityId

export const verifyFleetOwnerPublicAuthority = (
  input: FleetOwnerPublicAuthority,
) =>
  Effect.gen(function* () {
    const authority = yield* Schema.decodeUnknownEffect(
      FleetOwnerPublicAuthoritySchema,
      { onExcessProperty: "error" },
    )(input)
    yield* fleetOwnerMemberView(authority.identity)
    return authority
  })

export const fleetOwnerPublicAdmissionAuthority = (input: {
  readonly authority: FleetOwnerPublicAuthority
  readonly certifyingKeyId: string
  readonly computer: ComputerIdentityRef
  readonly admittedAt: string
}) =>
  verifyFleetOwnerPublicAuthority(input.authority).pipe(
    Effect.flatMap((authority) =>
      fleetOwnerVerifiedAdmissionAuthority({ ...input, authority }),
    ),
  )

export const fleetOwnerVerifiedAdmissionAuthority = (input: {
  readonly authority: FleetOwnerPublicAuthority
  readonly certifyingKeyId: string
  readonly computer: ComputerIdentityRef
  readonly admittedAt: string
}) =>
  Effect.gen(function* () {
    const view = yield* fleetOwnerMemberView(input.authority.identity)
    const certifyingKey = computerCertifyingKey(view, {
      keyId: input.certifyingKeyId,
      computerId: input.computer.computerId,
    })
    if (
      certifyingKey === undefined ||
      contextMemberAt(view, input.certifyingKeyId, input.admittedAt) ===
        undefined
    )
      return yield* Effect.fail(
        new FleetOwnerPublicAuthorityError({
          message:
            "An original fact of an owner requires a computer that was one of the owner's members at its retained admission time.",
          unheardCertifier: {
            certifyingKeyId: input.certifyingKeyId,
            computerId: input.computer.computerId,
            admittedAt: input.admittedAt,
          },
        }),
      )
    return { certifyingKey }
  })

export const verifyFleetOwnerPublicAuthorityExtension = (input: {
  readonly previous: FleetOwnerPublicAuthority
  readonly next: FleetOwnerPublicAuthority
}) =>
  Effect.gen(function* () {
    const previous = (yield* verifyFleetOwnerPublicAuthority(input.previous))
      .identity
    const next = (yield* verifyFleetOwnerPublicAuthority(input.next)).identity
    if (
      previous.schemaVersion !== next.schemaVersion ||
      fleetOwnerIdentityId(previous) !== fleetOwnerIdentityId(next) ||
      (previous.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION &&
        next.schemaVersion === COLLECTIVE_FLEET_AUTHORITY_SCHEMA_VERSION &&
        canonicalJson(previous.people[0]) !== canonicalJson(next.people[0]))
    )
      return yield* refuse(
        "An owner's replica refresh cannot replace its owner or the record that began it.",
      )
    return input.next
  })
