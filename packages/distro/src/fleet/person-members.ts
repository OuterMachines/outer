import {
  contextMemberNeedsPossession,
  contextMemberPossessionBytes,
  contextMemberSigningBytes,
  currentComputerMember,
  currentContextMembers,
  type ContextIdentity,
  type ContextIdentityRef,
  type ContextMember,
  type ContextMemberKey,
  type ContextMemberRecord,
  type ContextMemberStanding,
  type ContextMemberView,
  type ContextMemberVoucher,
  type UnsignedContextMemberRecord,
} from "@outer/gate/contracts/context-identity"
import {
  contextIdentityFingerprint,
  contextMemberView,
} from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Context, Data, Effect, Layer, Option } from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { ComputerKeyService } from "#outer/computers/computer-key"
import * as Crypto from "@outer/utils/crypto"

export class PersonMembersError extends Data.TaggedError("PersonMembersError")<{
  readonly code: "members_unavailable" | "not_a_member" | "record_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

const refuse = (
  code: PersonMembersError["code"],
  message: string,
  cause?: unknown,
) =>
  new PersonMembersError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })

export const signContextMemberRecord = <
  R extends UnsignedContextMemberRecord,
>(input: {
  readonly contextIdentityId: string | null
  readonly record: R
  readonly privateKeyPkcs8Base64Url: string
}) =>
  FleetRosterCrypto.pipe(
    Effect.flatMap((crypto) =>
      crypto.signEd25519({
        payload: contextMemberSigningBytes({
          contextIdentityId: input.contextIdentityId,
          record: input.record,
        }),
        privateKeyPkcs8Base64Url: input.privateKeyPkcs8Base64Url,
      }),
    ),
    Effect.map((signature) => ({ ...input.record, signature })),
  )

export const signContextMemberPossession = (input: {
  readonly contextIdentityId: string
  readonly computerId: string
  readonly key: ContextMemberKey
  readonly signerKeyId: string
  readonly privateKeyPkcs8Base64Url: string
}) =>
  FleetRosterCrypto.pipe(
    Effect.flatMap((crypto) =>
      crypto.signEd25519({
        payload: contextMemberPossessionBytes({
          contextIdentityId: input.contextIdentityId,
          computerId: input.computerId,
          key: input.key,
          signerKeyId: input.signerKeyId,
        }),
        privateKeyPkcs8Base64Url: input.privateKeyPkcs8Base64Url,
      }),
    ),
  )

const NO_POSSESSION =
  "The computer that asks to join did not sign for its own key, so no computer can vouch for it."
const BAD_POSSESSION =
  "The joining computer's signature for its own key does not name this person, this computer and the computer vouching for it, so no computer can vouch for it."
const KEY_REMOVED =
  "This computer's key was removed from the person's members, so it joins again only under a new key."
const takenBy = (computerId: string) =>
  `Another key already stands for ${computerId} in the person's members, so a voucher for it is taken only when that key signs it. If that member is not this computer, remove it from the person's computers and join again.`

const makePersonMembers = Effect.gen(function* () {
  const identities = yield* ContextIdentityPersistenceRepository
  const keys = yield* ComputerKeyService
  const crypto = yield* FleetRosterCrypto
  const verifier = yield* FleetEd25519Verifier
  const random = yield* Crypto.Crypto
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )
  const unavailable = (cause: unknown) =>
    cause instanceof PersonMembersError
      ? cause
      : refuse(
          "members_unavailable",
          "The person's members could not be read on this computer.",
          cause,
        )

  const identityOf = (owner: ContextIdentityRef) =>
    identities
      .getIdentity(owner)
      .pipe(
        Effect.flatMap((identity) =>
          identity === null
            ? Effect.fail(
                refuse(
                  "members_unavailable",
                  "This computer does not know the person.",
                ),
              )
            : Effect.succeed(identity),
        ),
      )

  const viewOf = (identity: ContextIdentity) =>
    contextMemberView(identity).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
    )

  const view = (owner: ContextIdentityRef) =>
    identityOf(owner).pipe(Effect.flatMap(viewOf), Effect.mapError(unavailable))

  const selfIn = (members: ContextMemberView) =>
    Effect.gen(function* () {
      const current = yield* keys.current()
      const standing = currentComputerMember(
        members,
        current.computer.computerId,
      )
      return standing !== undefined &&
        standing.key.keyId === current.computerKey.keyId
        ? standing
        : undefined
    })

  const self = (owner: ContextIdentityRef) =>
    view(owner).pipe(Effect.flatMap(selfIn), Effect.mapError(unavailable))

  const requireSelf = (members: ContextMemberView) =>
    selfIn(members).pipe(
      Effect.flatMap((standing) =>
        standing === undefined
          ? Effect.fail(
              refuse(
                "not_a_member",
                "This computer is not one of the person's members, so it cannot vouch for or remove anyone.",
              ),
            )
          : Effect.succeed(standing),
      ),
    )

  const sign = <R extends UnsignedContextMemberRecord>(
    owner: ContextIdentityRef,
    record: R,
  ) =>
    keys.signingKeyPair().pipe(
      Effect.flatMap((pair) =>
        signContextMemberRecord({
          contextIdentityId: owner.contextIdentityId,
          record,
          privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
        }),
      ),
      Effect.provideService(FleetRosterCrypto, crypto),
    )

  const append = (
    identity: ContextIdentity,
    records: ReadonlyArray<ContextMemberRecord>,
  ) =>
    Effect.gen(function* () {
      const at = yield* now
      const merged = yield* identities.registerIdentity({
        identity: {
          ...identity,
          members: [...identity.members, ...records],
          updatedAt: at > identity.updatedAt ? at : identity.updatedAt,
        },
      })
      const applied = new Set(merged.members.map((record) => record.signature))
      if (records.some((record) => !applied.has(record.signature)))
        return yield* refuse(
          "record_refused",
          "A member record was refused: its signer is not one of the person's members where it falls in the list, or it would give a member a second key or bring back a removed key.",
        )
      return merged
    })

  const voucher = (input: {
    readonly signer: ContextMemberStanding
    readonly member: ContextMember
    readonly key: ContextMemberKey
    readonly name: string
    readonly at: string
  }) =>
    random.randomUUIDv4.pipe(
      Effect.map(
        (id) =>
          ({
            kind: "voucher",
            voucherId: `voucher:${id}`,
            member: input.member,
            key: input.key,
            name: input.name,
            signedAt: input.at,
            signerKeyId: input.signer.key.keyId,
          }) as const,
      ),
    )

  const vouch = (
    owner: ContextIdentityRef,
    input: {
      readonly member: ContextMember
      readonly key: ContextMemberKey
      readonly name: string
    },
  ) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(owner)
      const members = yield* viewOf(identity)
      const known = members.standings.find(
        (standing) =>
          standing.until === null &&
          standing.key.keyId === input.key.keyId &&
          standing.key.publicKeyMultibase === input.key.publicKeyMultibase &&
          canonicalJson(standing.member) === canonicalJson(input.member),
      )
      if (known !== undefined) return Option.none<ContextMemberVoucher>()
      const signer = yield* requireSelf(members)
      const record = yield* sign(
        owner,
        yield* voucher({ signer, ...input, at: yield* now }),
      )
      yield* append(identity, [record])
      return Option.some<ContextMemberVoucher>(record)
    }).pipe(Effect.mapError(unavailable))

  const removal = (
    owner: ContextIdentityRef,
    identity: ContextIdentity,
    keyId: string,
  ) =>
    Effect.gen(function* () {
      const members = yield* viewOf(identity)
      const target = members.standings.find(
        (standing) => standing.key.keyId === keyId && standing.until === null,
      )
      if (target === undefined) return []
      const signer = yield* requireSelf(members)
      const exclusion = yield* sign(owner, {
        kind: "exclusion",
        keyId,
        signedAt: yield* now,
        signerKeyId: signer.key.keyId,
      } as const)
      const records: ReadonlyArray<ContextMemberRecord> = [exclusion]
      return records
    })

  const possessionRefusal = (
    owner: ContextIdentityRef,
    input: {
      readonly computerId: string
      readonly key: ContextMemberKey
      readonly signerKeyId: string
      readonly possession: string | undefined
    },
  ) =>
    input.possession === undefined
      ? Effect.succeed<string | undefined>(NO_POSSESSION)
      : verifier
          .verifyEd25519({
            payload: contextMemberPossessionBytes({
              contextIdentityId: owner.contextIdentityId,
              computerId: input.computerId,
              key: input.key,
              signerKeyId: input.signerKeyId,
            }),
            publicKeyMultibase: input.key.publicKeyMultibase,
            signature: input.possession,
          })
          .pipe(Effect.map((holds) => (holds ? undefined : BAD_POSSESSION)))

  const voucherRefusal = (
    owner: ContextIdentityRef,
    record: ContextMemberVoucher,
  ) =>
    Effect.gen(function* () {
      if (record.member.kind !== "computer") return undefined
      const members = yield* view(owner)
      const standing = currentComputerMember(members, record.member.computerId)
      if (
        standing !== undefined &&
        standing.key.keyId === record.key.keyId &&
        standing.key.publicKeyMultibase === record.key.publicKeyMultibase
      )
        return undefined
      if (
        members.standings.some(
          (held) => held.until !== null && held.key.keyId === record.key.keyId,
        )
      )
        return KEY_REMOVED
      if (contextMemberNeedsPossession(record)) {
        const refusal = yield* possessionRefusal(owner, {
          computerId: record.member.computerId,
          key: record.key,
          signerKeyId: record.signerKeyId,
          possession: record.possession,
        })
        if (refusal !== undefined) return refusal
      }
      return standing !== undefined && record.signerKeyId !== standing.key.keyId
        ? takenBy(record.member.computerId)
        : undefined
    }).pipe(Effect.mapError(unavailable))

  const admission = (
    owner: ContextIdentityRef,
    input: {
      readonly member: ContextMember
      readonly key: ContextMemberKey
      readonly name: string
      readonly replacing: ReadonlyArray<string>
      readonly possession: string | undefined
    },
  ) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(owner)
      const records: Array<ContextMemberRecord> = []
      const planned = () => ({
        ...identity,
        members: [...identity.members, ...records],
      })
      for (const keyId of new Set(input.replacing))
        if (keyId !== input.key.keyId)
          records.push(...(yield* removal(owner, planned(), keyId)))
      const members = yield* viewOf(planned())
      const known = members.applied.find(
        (record): record is ContextMemberVoucher =>
          record.kind === "voucher" &&
          record.key.keyId === input.key.keyId &&
          record.key.publicKeyMultibase === input.key.publicKeyMultibase &&
          canonicalJson(record.member) === canonicalJson(input.member),
      )
      const live = members.standings.some(
        (standing) =>
          standing.until === null && standing.key.keyId === input.key.keyId,
      )
      if (known !== undefined && live) return [...records, known]
      const signer = yield* requireSelf(members)
      const unsigned = yield* voucher({ signer, ...input, at: yield* now })
      if (
        input.member.kind === "computer" &&
        contextMemberNeedsPossession({ ...unsigned, signature: "" })
      ) {
        const refusal = yield* possessionRefusal(owner, {
          computerId: input.member.computerId,
          key: input.key,
          signerKeyId: unsigned.signerKeyId,
          possession: input.possession,
        })
        if (refusal !== undefined)
          return yield* refuse("record_refused", refusal)
      }
      const signed = {
        ...(yield* sign(owner, unsigned)),
        ...(input.possession === undefined
          ? {}
          : { possession: input.possession }),
      }
      const after = yield* viewOf({
        ...identity,
        members: [...identity.members, ...records, signed],
      })
      if (
        !after.applied.some((record) => record.signature === signed.signature)
      )
        return yield* refuse(
          "record_refused",
          currentComputerMember(
            after,
            input.member.kind === "computer" ? input.member.computerId : "",
          ) === undefined
            ? KEY_REMOVED
            : takenBy(
                input.member.kind === "computer"
                  ? input.member.computerId
                  : "this computer",
              ),
        )
      const admitted: ReadonlyArray<ContextMemberRecord> = [...records, signed]
      return admitted
    }).pipe(Effect.mapError(unavailable))

  const signers = (
    owner: ContextIdentityRef,
    records: ReadonlyArray<ContextMemberRecord>,
  ) =>
    view(owner).pipe(
      Effect.map((members): ReadonlyArray<ContextMemberVoucher> => {
        const voucherOf = new Map<string, ContextMemberVoucher>()
        for (const record of members.applied)
          if (record.kind === "voucher" && !voucherOf.has(record.key.keyId))
            voucherOf.set(record.key.keyId, record)
        const position = new Map(
          members.applied.map((record, at) => [record.signature, at] as const),
        )
        const own = new Set(records.map((record) => record.signature))
        const chain = new Map<string, ContextMemberVoucher>()
        const signersOf = (signerKeyId: string) => {
          for (
            let voucher = voucherOf.get(signerKeyId);
            voucher !== undefined &&
            voucher.signerKeyId !== voucher.key.keyId &&
            !chain.has(voucher.signature) &&
            !own.has(voucher.signature);
            voucher = voucherOf.get(voucher.signerKeyId)
          )
            chain.set(voucher.signature, voucher)
        }
        for (const record of records) signersOf(record.signerKeyId)
        return [...chain.values()].toSorted(
          (left, right) =>
            (position.get(left.signature) ?? 0) -
            (position.get(right.signature) ?? 0),
        )
      }),
    )

  const computerKeyNow = (owner: ContextIdentityRef, computerId: string) =>
    view(owner).pipe(
      Effect.map((members) => currentComputerMember(members, computerId)?.key),
    )

  const removedComputers = (owner: ContextIdentityRef) =>
    view(owner).pipe(
      Effect.map((members) => {
        const current = new Set(
          currentContextMembers(members).flatMap((standing) =>
            standing.member.kind === "computer"
              ? [standing.member.computerId]
              : [],
          ),
        )
        return [
          ...new Set(
            members.standings.flatMap((standing) =>
              standing.member.kind === "computer" &&
              standing.until !== null &&
              !current.has(standing.member.computerId)
                ? [standing.member.computerId]
                : [],
            ),
          ),
        ]
      }),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )

  const admit = (
    owner: ContextIdentityRef,
    records: ReadonlyArray<ContextMemberRecord>,
  ) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(owner)
      return yield* append(identity, records)
    }).pipe(Effect.mapError(unavailable))

  const remove = (owner: ContextIdentityRef, keyId: string) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(owner)
      const signed = yield* removal(owner, identity, keyId)
      if (signed.length > 0) {
        yield* append(identity, signed)
        return signed
      }
      const stored: ReadonlyArray<ContextMemberRecord> = (yield* viewOf(
        identity,
      )).applied.filter(
        (record) => record.kind === "exclusion" && record.keyId === keyId,
      )
      return stored
    }).pipe(Effect.mapError(unavailable))

  const follow = (heard: ContextIdentity) =>
    identities.registerIdentity({ identity: heard })

  const genesis = (input: { readonly name: string; readonly at: string }) =>
    Effect.gen(function* () {
      const current = yield* keys.current()
      const pair = yield* keys.signingKeyPair()
      const id = yield* random.randomUUIDv4
      const record = yield* signContextMemberRecord({
        contextIdentityId: null,
        record: {
          kind: "voucher",
          voucherId: `voucher:${id}`,
          member: { kind: "computer", computerId: current.computer.computerId },
          key: {
            keyId: current.computerKey.keyId,
            algorithm: "Ed25519",
            publicKeyMultibase: current.computerKey.publicKeyMultibase,
          },
          name: input.name,
          signedAt: input.at,
          signerKeyId: current.computerKey.keyId,
        } as const,
        privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
      }).pipe(Effect.provideService(FleetRosterCrypto, crypto))
      const contextIdentityId = yield* contextIdentityFingerprint(record).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
      return { contextIdentityId, genesis: record }
    })

  return {
    view,
    self,
    vouch,
    admission,
    voucherRefusal,
    signers,
    computerKeyNow,
    removedComputers,
    admit,
    remove,
    follow,
    genesis,
  }
})

export class PersonMembers extends Context.Service<
  PersonMembers,
  Effect.Success<typeof makePersonMembers>
>()("@outer/distro/PersonMembers") {}

export const personMembersLayer = Layer.effect(PersonMembers, makePersonMembers)
