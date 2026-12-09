import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  CollectiveContextRefSchema,
  CollectiveMembershipSchema,
  CollectiveSha256DigestSchema,
  collectiveContextIdFromDigest,
  collectiveGatewaySigningBytes,
  collectivePersonRecordOrder,
  collectivePersonSigningBytes,
  unsignedCollectiveGatewayRecord,
  unsignedCollectivePersonRecord,
  type CollectiveContextIdentity,
  type CollectiveGatewayRecord,
  type CollectivePersonRecord,
  type CollectiveRole,
} from "@outer/gate/contracts/collective-context"
import {
  ContextIdentityRefSchema,
  contextMemberAt,
  type ContextIdentity,
  type ContextIdentityRef,
  type ContextMemberStanding,
  type ContextMemberView,
} from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  SpaceLawFrontierCommitmentSchema,
  SpaceRecoveryAuthorityRefSchema,
} from "@outer/gate/contracts/space"
import { SettlementConsequenceClassSchema } from "@outer/settlement"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Schema } from "effect"

const Text = Schema.String.check(Schema.isMinLength(1))
const Timestamp = Schema.String.check(
  Schema.makeFilter((value) => {
    const epoch = Date.parse(value)
    return Number.isFinite(epoch) && new Date(epoch).toISOString() === value
      ? undefined
      : "A collective record requires a canonical UTC millisecond timestamp."
  }),
)

export class CollectivePeopleError extends Data.TaggedError(
  "CollectivePeopleError",
)<{ readonly message: string }> {}

export function collectiveDigest(value: GatewayUnknownValue) {
  return Effect.flatMap(FleetEd25519Verifier, (crypto) =>
    crypto.sha256(new TextEncoder().encode(canonicalJson(value))),
  )
}

export function collectiveIdentityFingerprint(
  founding: CollectivePersonRecord,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(
        collectivePersonSigningBytes({
          collectiveContextId: null,
          record: unsignedCollectivePersonRecord(founding),
        }),
      ),
    ),
    Effect.map(collectiveContextIdFromDigest),
  )
}

export type CollectivePersonStanding = {
  readonly person: ContextIdentityRef
  readonly membershipId: string
  readonly role: CollectiveRole
  readonly since: string
  readonly until: string | null
}

export type CollectivePeopleView = {
  readonly collectiveContextId: string
  readonly standings: ReadonlyArray<CollectivePersonStanding>
  readonly applied: ReadonlyArray<CollectivePersonRecord>
  readonly refused: ReadonlyArray<{
    readonly record: CollectivePersonRecord
    readonly reason: string
  }>
}

export type CollectivePersons = (
  contextIdentityId: string,
) => ContextIdentity | undefined

type Live = {
  readonly person: ContextIdentityRef
  readonly membershipId: string
  readonly role: CollectiveRole
  readonly since: string
}

export function collectivePeopleRoles(input: {
  readonly identity: CollectiveContextIdentity
  readonly refused?: ReadonlyMap<string, string>
}): CollectivePeopleView {
  const { collectiveContextId, people } = input.identity
  const [founding, ...rest] = people
  const live = new Map<string, Live>()
  if (founding !== undefined)
    live.set(founding.person.contextIdentityId, {
      person: founding.person,
      membershipId: founding.recordId,
      role: "admin",
      since: founding.signedAt,
    })
  const ended: Array<CollectivePersonStanding> = []
  const applied: Array<CollectivePersonRecord> =
    founding === undefined ? [] : [founding]
  const refused: Array<{
    readonly record: CollectivePersonRecord
    readonly reason: string
  }> = []
  const admins = () =>
    [...live.values()].filter((entry) => entry.role === "admin").length
  for (const record of [...rest].sort(collectivePersonRecordOrder)) {
    const signer = record.signer.contextIdentityId
    const subject = record.person.contextIdentityId
    const refuse = (reason: string) => refused.push({ record, reason })
    const unsigned = input.refused?.get(record.signature)
    if (unsigned !== undefined) {
      refuse(unsigned)
      continue
    }
    if (founding === undefined || record.signedAt < founding.signedAt) {
      refuse("It was signed before the collective began.")
      continue
    }
    const leaving = record.role === null && subject === signer
    if (!leaving && live.get(signer)?.role !== "admin") {
      refuse(
        `${signer} was not an admin of the collective when it was signed, so it cannot add or remove a person or change a role.`,
      )
      continue
    }
    const current = live.get(subject)
    if (current === undefined) {
      if (record.role === null) {
        refuse(`${subject} was not one of the collective's people.`)
        continue
      }
      live.set(subject, {
        person: record.person,
        membershipId: record.recordId,
        role: record.role,
        since: record.signedAt,
      })
      applied.push(record)
      continue
    }
    if (current.role === "admin" && record.role !== "admin" && admins() === 1) {
      refuse(
        `${subject} is the collective's last admin; make another admin first.`,
      )
      continue
    }
    if (current.role === record.role) {
      applied.push(record)
      continue
    }
    ended.push({ ...current, until: record.signedAt })
    if (record.role === null) live.delete(subject)
    else
      live.set(subject, {
        ...current,
        role: record.role,
        since: record.signedAt,
      })
    applied.push(record)
  }
  return {
    collectiveContextId,
    standings: [
      ...[...live.values()].map((entry) => ({ ...entry, until: null })),
      ...ended,
    ],
    applied,
    refused,
  }
}

export function verifyCollectivePersonRecord(input: {
  readonly collectiveContextId: string | null
  readonly record: CollectivePersonRecord
  readonly signer: ContextMemberView | null
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const device =
      input.signer === null ||
      input.signer.contextIdentityId !== input.record.signer.contextIdentityId
        ? undefined
        : contextMemberAt(
            input.signer,
            input.record.signerKeyId,
            input.record.signedAt,
          )
    if (device === undefined) return false
    return yield* crypto.verifyEd25519({
      payload: collectivePersonSigningBytes({
        collectiveContextId: input.collectiveContextId,
        record: unsignedCollectivePersonRecord(input.record),
      }),
      publicKeyMultibase: device.key.publicKeyMultibase,
      signature: input.record.signature,
    })
  })
}

export function verifyCollectiveGatewayRecord(input: {
  readonly collectiveContextId: string
  readonly record: CollectiveGatewayRecord
  readonly signer: ContextMemberView | null
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const device =
      input.signer === null ||
      input.signer.contextIdentityId !== input.record.signer.contextIdentityId
        ? undefined
        : contextMemberAt(
            input.signer,
            input.record.signerKeyId,
            input.record.signedAt,
          )
    if (device === undefined) return false
    return yield* crypto.verifyEd25519({
      payload: collectiveGatewaySigningBytes({
        collectiveContextId: input.collectiveContextId,
        record: unsignedCollectiveGatewayRecord(input.record),
      }),
      publicKeyMultibase: device.key.publicKeyMultibase,
      signature: input.record.signature,
    })
  })
}

export function collectiveAdminAt(
  view: CollectivePeopleView,
  contextIdentityId: string,
  at: string,
) {
  return view.standings.some(
    (standing) =>
      standing.person.contextIdentityId === contextIdentityId &&
      standing.role === "admin" &&
      standing.since <= at &&
      (standing.until === null || at < standing.until),
  )
}

export function collectivePeopleView(input: {
  readonly identity: CollectiveContextIdentity
  readonly persons: CollectivePersons
}) {
  return Effect.gen(function* () {
    const { collectiveContextId, people } = input.identity
    const memberViews = new Map<string, ContextMemberView | null>()
    const membersOf = (contextIdentityId: string) =>
      Effect.gen(function* () {
        if (memberViews.has(contextIdentityId))
          return memberViews.get(contextIdentityId) ?? null
        const identity = input.persons(contextIdentityId)
        const view =
          identity === undefined
            ? null
            : Option.getOrNull(
                yield* contextMemberView(identity).pipe(Effect.option),
              )
        memberViews.set(contextIdentityId, view)
        return view
      })
    const [founding, ...rest] = people
    if (
      founding === undefined ||
      founding.role !== "admin" ||
      founding.person.contextIdentityId !== founding.signer.contextIdentityId ||
      (yield* collectiveIdentityFingerprint(founding)) !==
        collectiveContextId ||
      !(yield* verifyCollectivePersonRecord({
        collectiveContextId: null,
        record: founding,
        signer: yield* membersOf(founding.signer.contextIdentityId),
      }))
    )
      return yield* new CollectivePeopleError({
        message:
          "The collective's people do not begin with its first admin, signed by one of that person's own devices, whose record names this collective.",
      })
    const refused = new Map<string, string>()
    for (const record of rest)
      if (
        !(yield* verifyCollectivePersonRecord({
          collectiveContextId,
          record,
          signer: yield* membersOf(record.signer.contextIdentityId),
        }))
      )
        refused.set(
          record.signature,
          `It is not signed by a device that was one of ${record.signer.contextIdentityId}'s members when it was signed.`,
        )
    return collectivePeopleRoles({ identity: input.identity, refused })
  })
}

export function collectiveRoleAt(
  view: CollectivePeopleView,
  contextIdentityId: string,
  at: string,
): CollectiveRole | undefined {
  return view.standings.find(
    (standing) =>
      standing.person.contextIdentityId === contextIdentityId &&
      standing.since <= at &&
      (standing.until === null || at < standing.until),
  )?.role
}

export function collectivePersonIds(identity: CollectiveContextIdentity) {
  return [
    ...new Set(
      identity.people.flatMap((record) => [
        record.person.contextIdentityId,
        record.signer.contextIdentityId,
      ]),
    ),
  ].sort()
}

const later = (left: string, right: string) => (left > right ? left : right)
const earlier = (left: string | null, right: string | null) =>
  left === null ? right : right === null ? left : left < right ? left : right

export function collectiveMemberView(input: {
  readonly people: CollectivePeopleView
  readonly persons: CollectivePersons
}) {
  return Effect.gen(function* () {
    const tenures = new Map<
      string,
      Array<{ since: string; until: string | null }>
    >()
    for (const standing of [...input.people.standings].sort((left, right) =>
      left.since < right.since ? -1 : left.since > right.since ? 1 : 0,
    )) {
      const id = standing.person.contextIdentityId
      const spans = tenures.get(id) ?? []
      const last = spans.at(-1)
      if (last !== undefined && last.until === standing.since)
        last.until = standing.until
      else spans.push({ since: standing.since, until: standing.until })
      tenures.set(id, spans)
    }
    const standings: Array<ContextMemberStanding> = []
    for (const [id, spans] of tenures) {
      const identity = input.persons(id)
      if (identity === undefined || identity.contextIdentityId !== id) continue
      const members = yield* contextMemberView(identity).pipe(Effect.option)
      if (Option.isNone(members)) continue
      for (const span of spans)
        for (const member of members.value.standings) {
          const since = later(member.since, span.since)
          const until = earlier(member.until, span.until)
          if (until === null || since < until)
            standings.push({ ...member, since, until })
        }
    }
    return {
      contextIdentityId: input.people.collectiveContextId,
      standings: standings.sort(
        (left, right) =>
          (left.until === null ? 0 : 1) - (right.until === null ? 0 : 1),
      ),
      applied: [],
    } satisfies ContextMemberView
  })
}

export function mergeCollectivePeople(
  held: CollectiveContextIdentity,
  heard: ReadonlyArray<CollectivePersonRecord>,
): CollectiveContextIdentity {
  const [founding, ...rest] = held.people
  const records = new Map<string, CollectivePersonRecord>()
  for (const record of [...rest, ...heard])
    if (record.signature !== founding?.signature)
      records.set(record.signature, record)
  return {
    collectiveContextId: held.collectiveContextId,
    people: [
      ...(founding === undefined ? [] : [founding]),
      ...[...records.values()].sort(collectivePersonRecordOrder),
    ],
  }
}

export const COLLECTIVE_TASK_PROVISION_SCHEMA_VERSION =
  "collective-task-provision.v1" as const
export const CollectiveTaskProvisionDeclarationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_TASK_PROVISION_SCHEMA_VERSION),
  owner: CollectiveContextRefSchema,
  actor: ContextIdentityRefSchema,
  taskId: Text,
  spaceId: Text,
  admissionFingerprint: CollectiveSha256DigestSchema,
  membership: CollectiveMembershipSchema,
  membershipDigest: CollectiveSha256DigestSchema,
  consequenceClass: SettlementConsequenceClassSchema,
  lawFrontier: SpaceLawFrontierCommitmentSchema,
  recoveryAuthority: SpaceRecoveryAuthorityRefSchema,
  issuedAt: Timestamp,
}).check(
  Schema.makeFilter((value) =>
    value.membership.status === "joined" &&
    value.membership.collective.collectiveContextId ===
      value.owner.collectiveContextId &&
    value.membership.memberContext.contextIdentityId ===
      value.actor.contextIdentityId &&
    value.lawFrontier.space.spaceId === value.spaceId &&
    value.recoveryAuthority.space.spaceId === value.spaceId &&
    value.recoveryAuthority.lawFrontierCommitmentDigest ===
      value.lawFrontier.commitmentDigest
      ? undefined
      : "Collective Task provision requires one joined actor membership and exact space law.",
  ),
)
export const CollectiveTaskProvisionSchema = Schema.Struct({
  declaration: CollectiveTaskProvisionDeclarationSchema,
  witnessDigest: CollectiveSha256DigestSchema,
})
export type CollectiveTaskProvision = Schema.Schema.Type<
  typeof CollectiveTaskProvisionSchema
>

export function verifyCollectiveTaskProvision(input: {
  readonly witness: CollectiveTaskProvision
  readonly collectiveContextId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const witness = yield* Schema.decodeUnknownEffect(
      CollectiveTaskProvisionSchema,
    )(input.witness, { onExcessProperty: "error" })
    const { declaration, witnessDigest } = witness
    return (
      declaration.owner.collectiveContextId === input.collectiveContextId &&
      declaration.issuedAt <= input.at &&
      declaration.membershipDigest ===
        (yield* collectiveDigest(declaration.membership)) &&
      witnessDigest === (yield* collectiveDigest({ declaration }))
    )
  })
}
