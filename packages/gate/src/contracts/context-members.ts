import { canonicalJson } from "@outer/utils/canonical-json"
import {
  contextIdentityIdFromDigest,
  contextMemberNeedsPossession,
  contextMemberPossessionBytes,
  contextMemberSigningBytes,
  unsignedContextMemberRecord,
  type ContextIdentity,
  type ContextMemberRecord,
  type ContextMemberStanding,
  type ContextMemberView,
  type ContextMemberVoucher,
} from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { Data, Effect } from "effect"

export class ContextMembersError extends Data.TaggedError(
  "ContextMembersError",
)<{ readonly message: string }> {}

const views = new Map<string, ContextMemberView>()
const VIEW_MEMORY = 256

function remember(key: string, view: ContextMemberView) {
  if (views.size >= VIEW_MEMORY) {
    const oldest = views.keys().next()
    if (oldest.done !== true) views.delete(oldest.value)
  }
  views.set(key, view)
  return view
}

export function contextIdentityFingerprint(genesis: ContextMemberVoucher) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(
        contextMemberSigningBytes({
          contextIdentityId: null,
          record: unsignedContextMemberRecord(genesis),
        }),
      ),
    ),
    Effect.map(contextIdentityIdFromDigest),
  )
}

export function contextMemberView(identity: {
  readonly contextIdentityId: string
  readonly members: ReadonlyArray<ContextMemberRecord>
}) {
  return Effect.gen(function* () {
    const memoryKey = canonicalJson([
      identity.contextIdentityId,
      identity.members,
    ])
    const remembered = views.get(memoryKey)
    if (remembered !== undefined) return remembered
    const crypto = yield* FleetEd25519Verifier
    const [genesis, ...rest] = identity.members
    if (
      genesis === undefined ||
      genesis.kind !== "voucher" ||
      genesis.member.kind !== "computer" ||
      genesis.signerKeyId !== genesis.key.keyId ||
      (yield* contextIdentityFingerprint(genesis)) !==
        identity.contextIdentityId ||
      !(yield* crypto.verifyEd25519({
        payload: contextMemberSigningBytes({
          contextIdentityId: null,
          record: unsignedContextMemberRecord(genesis),
        }),
        publicKeyMultibase: genesis.key.publicKeyMultibase,
        signature: genesis.signature,
      }))
    )
      return yield* new ContextMembersError({
        message:
          "The person's members do not begin with the first computer whose key names this person.",
      })
    const memberName = (member: ContextMemberStanding["member"]) =>
      canonicalJson(member)
    const live = new Map<string, ContextMemberStanding>([
      [
        genesis.key.keyId,
        {
          member: genesis.member,
          key: genesis.key,
          name: genesis.name,
          vouchedBy: genesis.signerKeyId,
          since: genesis.signedAt,
          until: null,
        },
      ],
    ])
    const holders = new Map<string, string>([
      [memberName(genesis.member), genesis.key.keyId],
    ])
    const departed = new Map<string, ContextMemberStanding>()
    const ended = new Set<string>()
    const applied: Array<ContextMemberRecord> = [genesis]
    const seen = new Set<string>([genesis.signature])
    const signedBy = (record: ContextMemberRecord) => {
      const signer = live.get(record.signerKeyId)
      if (signer === undefined) return Effect.succeed(false)
      return crypto.verifyEd25519({
        payload: contextMemberSigningBytes({
          contextIdentityId: identity.contextIdentityId,
          record: unsignedContextMemberRecord(record),
        }),
        publicKeyMultibase: signer.key.publicKeyMultibase,
        signature: record.signature,
      })
    }
    const possessed = (record: ContextMemberVoucher) => {
      if (!contextMemberNeedsPossession(record)) return Effect.succeed(true)
      if (record.possession === undefined || record.member.kind !== "computer")
        return Effect.succeed(false)
      return crypto.verifyEd25519({
        payload: contextMemberPossessionBytes({
          contextIdentityId: identity.contextIdentityId,
          computerId: record.member.computerId,
          key: record.key,
          signerKeyId: record.signerKeyId,
        }),
        publicKeyMultibase: record.key.publicKeyMultibase,
        signature: record.possession,
      })
    }
    const leave = (
      keyId: string,
      standing: ContextMemberStanding,
      until: string,
    ) => {
      live.delete(keyId)
      ended.add(keyId)
      if (holders.get(memberName(standing.member)) === keyId)
        holders.delete(memberName(standing.member))
      departed.set(keyId, { ...standing, until })
    }
    const vouched = (record: ContextMemberVoucher) => {
      if (ended.has(record.key.keyId)) return false
      const member = memberName(record.member)
      const known = live.get(record.key.keyId)
      if (known !== undefined) return memberName(known.member) === member
      const standing: ContextMemberStanding = {
        member: record.member,
        key: record.key,
        name: record.name,
        vouchedBy: record.signerKeyId,
        since: record.signedAt,
        until: null,
      }
      const held = holders.get(member)
      if (held !== undefined) {
        const previous = live.get(held)
        if (previous === undefined || record.signerKeyId !== held) return false
        leave(held, previous, record.signedAt)
      }
      departed.delete(record.key.keyId)
      live.set(record.key.keyId, standing)
      holders.set(member, record.key.keyId)
      return true
    }
    for (const record of rest) {
      if (seen.has(record.signature)) continue
      if (!(yield* signedBy(record))) continue
      if (record.kind === "voucher") {
        if (!(yield* possessed(record))) continue
        if (!vouched(record)) continue
        seen.add(record.signature)
        applied.push(record)
        continue
      }
      const excluded = live.get(record.keyId)
      if (excluded === undefined) continue
      seen.add(record.signature)
      applied.push(record)
      leave(record.keyId, excluded, record.signedAt)
    }
    return remember(memoryKey, {
      contextIdentityId: identity.contextIdentityId,
      standings: [...live.values(), ...departed.values()],
      applied,
    })
  })
}

export function mergeContextIdentities(
  held: ContextIdentity,
  heard: ContextIdentity,
) {
  return Effect.gen(function* () {
    if (
      held.contextIdentityId !== heard.contextIdentityId ||
      canonicalJson(held.members[0]) !== canonicalJson(heard.members[0])
    )
      return yield* new ContextMembersError({
        message:
          "Another copy of the person's members begins with a different first computer.",
      })
    const taken = new Set(held.members.map((record) => record.signature))
    const view = yield* contextMemberView({
      contextIdentityId: held.contextIdentityId,
      members: [
        ...held.members,
        ...heard.members.filter((record) => !taken.has(record.signature)),
      ],
    })
    const newer = heard.updatedAt > held.updatedAt ? heard : held
    return {
      ...newer,
      members: view.applied,
      updatedAt:
        heard.updatedAt > held.updatedAt ? heard.updatedAt : held.updatedAt,
    } satisfies ContextIdentity
  })
}
