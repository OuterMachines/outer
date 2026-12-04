import {
  contextMemberSigningBytes,
  currentComputerMember,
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
import { Clock, Context, Data, Effect, Layer } from "effect"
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
          "A member record was not signed by one of the person's members when it was signed.",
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
          canonicalJson(standing.member) === canonicalJson(input.member),
      )
      if (known !== undefined) return identity
      const signer = yield* requireSelf(members)
      const record = yield* sign(
        owner,
        yield* voucher({ signer, ...input, at: yield* now }),
      )
      return yield* append(identity, [record])
    }).pipe(Effect.mapError(unavailable))

  const admit = (owner: ContextIdentityRef, record: ContextMemberVoucher) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(owner)
      return yield* append(identity, [record])
    }).pipe(Effect.mapError(unavailable))

  const remove = (owner: ContextIdentityRef, keyId: string) =>
    Effect.gen(function* () {
      const identity = yield* identityOf(owner)
      const members = yield* viewOf(identity)
      const target = members.standings.find(
        (standing) => standing.key.keyId === keyId && standing.until === null,
      )
      if (target === undefined) return identity
      const signer = yield* requireSelf(members)
      const at = yield* now
      const exclusion = yield* sign(owner, {
        kind: "exclusion",
        keyId,
        signedAt: at,
        signerKeyId: signer.key.keyId,
      } as const)
      const revouched: Array<ContextMemberRecord> = []
      for (;;) {
        const after = yield* viewOf({
          ...identity,
          members: [...identity.members, ...revouched, exclusion],
        })
        const dropped = after.standings.filter(
          (standing) =>
            standing.until === at &&
            standing.key.keyId !== keyId &&
            !revouched.some(
              (record) =>
                record.kind === "voucher" &&
                record.key.keyId === standing.key.keyId,
            ),
        )
        if (dropped.length === 0) break
        for (const standing of dropped)
          revouched.push(
            yield* sign(
              owner,
              yield* voucher({
                signer,
                member: standing.member,
                key: standing.key,
                name: standing.name,
                at,
              }),
            ),
          )
      }
      return yield* append(identity, [...revouched, exclusion])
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

  return { view, self, vouch, admit, remove, follow, genesis }
})

export class PersonMembers extends Context.Service<
  PersonMembers,
  Effect.Success<typeof makePersonMembers>
>()("@outer/distro/PersonMembers") {}

export const personMembersLayer = Layer.effect(PersonMembers, makePersonMembers)
