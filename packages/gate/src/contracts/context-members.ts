import { canonicalJson } from "@outer/utils/canonical-json"
import {
  contextIdentityIdFromDigest,
  contextMemberRecordOrder,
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

type Live = {
  readonly standing: ContextMemberStanding
  readonly supporters: Set<string>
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
    const live = new Map<string, Live>([
      [
        genesis.key.keyId,
        {
          standing: {
            member: genesis.member,
            key: genesis.key,
            name: genesis.name,
            vouchedBy: genesis.signerKeyId,
            since: genesis.signedAt,
            until: null,
          },
          supporters: new Set([genesis.key.keyId]),
        },
      ],
    ])
    const departed = new Map<string, ContextMemberStanding>()
    const applied: Array<ContextMemberRecord> = [genesis]
    const signedBy = (record: ContextMemberRecord) => {
      const signer = live.get(record.signerKeyId)
      if (signer === undefined || record.signedAt < genesis.signedAt)
        return Effect.succeed(false)
      return crypto.verifyEd25519({
        payload: contextMemberSigningBytes({
          contextIdentityId: identity.contextIdentityId,
          record: unsignedContextMemberRecord(record),
        }),
        publicKeyMultibase: signer.standing.key.publicKeyMultibase,
        signature: record.signature,
      })
    }
    for (const record of [...rest].sort(contextMemberRecordOrder)) {
      if (!(yield* signedBy(record))) continue
      if (record.kind === "voucher") {
        if (departed.has(record.key.keyId)) continue
        const known = live.get(record.key.keyId)
        if (known !== undefined) {
          if (
            canonicalJson(known.standing.member) !==
            canonicalJson(record.member)
          )
            continue
          known.supporters.add(record.signerKeyId)
        } else
          live.set(record.key.keyId, {
            standing: {
              member: record.member,
              key: record.key,
              name: record.name,
              vouchedBy: record.signerKeyId,
              since: record.signedAt,
              until: null,
            },
            supporters: new Set([record.signerKeyId]),
          })
        applied.push(record)
        continue
      }
      const excluded = live.get(record.keyId)
      if (excluded === undefined) continue
      applied.push(record)
      const leave = (keyId: string, entry: Live) => {
        live.delete(keyId)
        departed.set(keyId, { ...entry.standing, until: record.signedAt })
      }
      leave(record.keyId, excluded)
      for (;;) {
        const unsupported = [...live].find(
          ([, entry]) =>
            ![...entry.supporters].some((supporter) => live.has(supporter)),
        )
        if (unsupported === undefined) break
        leave(unsupported[0], unsupported[1])
      }
    }
    return remember(memoryKey, {
      contextIdentityId: identity.contextIdentityId,
      standings: [
        ...[...live.values()].map((entry) => entry.standing),
        ...departed.values(),
      ],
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
    const records = new Map<string, ContextMemberRecord>()
    for (const record of [...held.members, ...heard.members])
      records.set(record.signature, record)
    const [genesis] = held.members
    const candidate = {
      contextIdentityId: held.contextIdentityId,
      members: [
        genesis!,
        ...[...records.values()]
          .filter((record) => record.signature !== genesis!.signature)
          .sort(contextMemberRecordOrder),
      ],
    }
    const view = yield* contextMemberView(candidate)
    const newer = heard.updatedAt > held.updatedAt ? heard : held
    const members = [
      genesis!,
      ...view.applied
        .filter((record) => record.signature !== genesis!.signature)
        .sort(contextMemberRecordOrder),
    ]
    return {
      ...newer,
      members,
      updatedAt:
        heard.updatedAt > held.updatedAt ? heard.updatedAt : held.updatedAt,
    } satisfies ContextIdentity
  })
}
