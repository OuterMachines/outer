import {
  FleetEd25519Verifier,
  fleetOwnerFactScope,
  fleetOwnerRefId,
  type FleetFactRef,
  type FleetFactRetentionPolicyRef,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  decodeJournalPolicyBinding,
  type JournalPolicyBinding,
} from "@outer/gate/contracts/journal"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type {
  ContextIdentityRef,
  ContextPublicKey,
} from "@outer/gate/contracts/context-identity"
import { Data, Effect, Context as EffectContext, Layer, Option } from "effect"
import { CollectiveSeatAuthority } from "#outer/collectives/collective-seat-authority-contract"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { isStorageFailure } from "#outer/database/storage-failure"
import {
  CertifiedComputerAuthorLifecycle,
  fleetAuthorityAnchor,
  type CertifiedComputerAuthorFactAuthority,
  type FleetAuthorityIdentity,
  type ResolvedLocalComputerAuthor,
} from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  addMilliseconds,
  authorPolicy,
  entitlement,
} from "#outer/fleet/task-seat-birth-authority"
import { journalBindingDigest, journalDigest } from "#outer/journal/entry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

const JOURNAL_SIGNATURE_DOMAIN = "outer.journal.signature.v1"
const AUTHORITY_NAMESPACE = "journal-context"
const CERTIFICATE_LIFETIME_MS = 86_400_000
const ROTATION_MARGIN_MS = 990_000

export class JournalAuthorError extends Data.TaggedError("JournalAuthorError")<{
  readonly code:
    | "context_unavailable"
    | "author_unavailable"
    | "persistence_failure"
  readonly message: string
  readonly cause?: unknown
}> {}

export type JournalSigner = {
  readonly owner: FleetOwnerRef
  readonly computer: ComputerIdentityRef
  readonly identity: FleetAuthorityIdentity
  readonly certifyingKey: ContextPublicKey
  readonly author: ResolvedLocalComputerAuthor
  readonly binding: JournalPolicyBinding
  readonly bindingDigest: string
  readonly introducedBy: FleetFactRef
  readonly entitlementFrontierDigest: string
}

type JournalAuthorApi = {
  readonly resolve: (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId?: string
    readonly at: string
  }) => Effect.Effect<JournalSigner, JournalAuthorError>
}

export class JournalAuthor extends EffectContext.Service<
  JournalAuthor,
  JournalAuthorApi
>()("@outer/distro/JournalAuthor") {}

function authorFailure(
  code: JournalAuthorError["code"],
  message: string,
  cause?: unknown,
) {
  return new JournalAuthorError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

const journalContextLaw = (
  identity: FleetAuthorityIdentity,
  owner: FleetOwnerRef,
  computer: ComputerIdentityRef,
) =>
  Effect.gen(function* () {
    const scope = fleetOwnerFactScope(owner)
    const anchor = fleetAuthorityAnchor(identity)
    const lawFrontierDigest = yield* journalDigest(
      "outer.journal.context-law.v1",
      { owner, anchor: anchor.id },
    )
    const revocationFrontierDigest = yield* journalDigest(
      "outer.journal.context-revocation.v1",
      { owner, anchor: anchor.id },
    )
    const retentionPolicy = {
      class: "standard",
      requiredDurableCopies: 1,
      retainUntil: null,
    } as const
    const retention: FleetFactRetentionPolicyRef = {
      ...retentionPolicy,
      policyId: "retention-policy:journal-context",
      revision: 1,
      policyDigest: yield* journalDigest(
        "outer.journal.context-retention.v1",
        retentionPolicy,
      ),
    }
    const policy = yield* authorPolicy({
      family: "fleet_trust",
      scope,
      lawFrontierDigest,
      ownerContextId: fleetOwnerRefId(owner),
      activeFrom: anchor.from,
      authorityNamespace: AUTHORITY_NAMESPACE,
    })
    const entitled = yield* entitlement({
      family: "fleet_trust",
      scope,
      lawFrontierDigest,
      revocationFrontierDigest,
      computerId: computer.computerId,
      issuedAt: anchor.from,
      authorityNamespace: AUTHORITY_NAMESPACE,
    })
    return {
      owner,
      lawFrontierDigest,
      authority: {
        authorPolicy: policy,
        entitlement: entitled,
        retention,
        entitlementFrontierDigest: entitled.entitlementDigest,
      } satisfies CertifiedComputerAuthorFactAuthority,
    }
  })

export const journalAuthorLayer = Layer.effect(
  JournalAuthor,
  Effect.gen(function* () {
    const identities = yield* ContextIdentityPersistenceRepository
    const authors = yield* CertifiedComputerAuthorLifecycle
    const facts = yield* FleetFactRepository
    const localComputer = yield* LocalComputerIdentity
    const verifier = yield* FleetEd25519Verifier
    const collectiveSeats = yield* Effect.serviceOption(CollectiveSeatAuthority)

    const ensureSigner = (input: {
      readonly identity: FleetAuthorityIdentity
      readonly computer: ComputerIdentityRef
      readonly lawFrontierDigest: string
      readonly authority: CertifiedComputerAuthorFactAuthority
      readonly owner: FleetOwnerRef
      readonly at: string
    }) =>
      Effect.gen(function* () {
        const base = {
          identity: input.identity,
          computer: input.computer,
          lawFrontierDigest: input.lawFrontierDigest,
          authority: input.authority,
          admittedAt: input.at,
        }
        const renewal = {
          effectiveAt: input.at,
          expiresAt: addMilliseconds(input.at, CERTIFICATE_LIFETIME_MS),
        }
        const prior = yield* facts
          .resolveCertifiedComputerAuthor({
            context: input.owner,
            computer: input.computer,
            lawFrontierDigest: input.lawFrontierDigest,
          })
          .pipe(
            Effect.catch((cause) =>
              cause.code === "projection_missing"
                ? Effect.succeed(null)
                : Effect.fail(cause),
            ),
          )
        const current = yield* facts
          .resolveCurrentCertifiedComputerAuthor({
            context: input.owner,
            computer: input.computer,
          })
          .pipe(
            Effect.catch((cause) =>
              cause.code === "projection_missing"
                ? Effect.succeed(null)
                : Effect.fail(cause),
            ),
          )
        const lawBound =
          prior !== null &&
          (current === null || current.identity.generation <= prior.generation)
            ? prior
            : null
        const certifies = () => authors.certifies(input.identity)
        if (
          lawBound !== null &&
          lawBound.expiresAt <= input.at &&
          (yield* certifies())
        )
          yield* authors.recover({ ...base, ...renewal, prior: lawBound })
        else if (
          lawBound !== null &&
          lawBound.expiresAt <= addMilliseconds(input.at, ROTATION_MARGIN_MS) &&
          (yield* certifies())
        )
          yield* authors.rotate({ ...base, ...renewal, prior: lawBound })
        if (
          lawBound === null &&
          current !== null &&
          (yield* certifies()) &&
          current.identity.certifyingKeyId ===
            (yield* authors.certifyingKey({
              identity: input.identity,
              computer: input.computer,
            })).keyId &&
          current.identity.expiresAt <=
            addMilliseconds(input.at, ROTATION_MARGIN_MS) &&
          (yield* certifies())
        ) {
          const currentLaw = yield* facts.resolveAdmittedLawFrontier({
            computer: input.computer,
            lawFrontierDigest: current.lawFrontierDigest,
          })
          const renewCurrent = {
            ...base,
            ...renewal,
            lawFrontierDigest: current.lawFrontierDigest,
            authority: {
              authorPolicy: currentLaw.authorPolicy,
              entitlement: currentLaw.entitlement,
              retention: currentLaw.retention,
              entitlementFrontierDigest: currentLaw.entitlementFrontierDigest,
            },
            prior: current.identity,
          }
          yield* current.identity.expiresAt <= input.at
            ? authors.recover(renewCurrent)
            : authors.rotate(renewCurrent)
        }
        if (lawBound === null && prior !== null && current !== null)
          return yield* authors.adoptLocalAuthor({
            ...base,
            sourceLawFrontierDigest: current.lawFrontierDigest,
            signatureDomain: JOURNAL_SIGNATURE_DOMAIN,
            issuedAt: input.at,
            expiresAt: addMilliseconds(input.at, 1),
          })
        if (authors.ensureLocalAuthor === undefined)
          return yield* Effect.fail(
            authorFailure(
              "author_unavailable",
              "This computer cannot establish a local Journal author.",
            ),
          )
        return yield* authors.ensureLocalAuthor({
          ...base,
          signatureDomain: JOURNAL_SIGNATURE_DOMAIN,
          issuedAt: input.at,
          expiresAt: addMilliseconds(input.at, 1),
          enrollmentExpiresAt: renewal.expiresAt,
          generation: 1,
        })
      })

    const introducingEntry = (input: {
      readonly author: ResolvedLocalComputerAuthor
      readonly lawFrontierDigest: string
    }) =>
      Effect.gen(function* () {
        const view = yield* facts.resolveFrontier({
          frontierId: input.author.authority.frontier.frontierId,
        })
        const candidates = view.facts
          .filter(
            ({ envelope }) =>
              envelope.payload.recordFamily === "fleet_trust" &&
              envelope.payload.authorPolicy.lawFrontierDigest ===
                input.lawFrontierDigest &&
              envelope.payload.author.computer.computerId ===
                input.author.identity.author.computer.computerId,
          )
          .toSorted(
            (left, right) =>
              right.envelope.payload.stream.sequence -
              left.envelope.payload.stream.sequence,
          )
        const law = candidates[0]
        if (law === undefined)
          return yield* Effect.fail(
            authorFailure(
              "author_unavailable",
              "The Journal law has no admitted introducing entry for this computer.",
            ),
          )
        return { factId: law.factId, payloadDigest: law.factId }
      })

    const resolvedInWrite = new WeakMap<
      SqliteTransactionState,
      Map<string, JournalSigner>
    >()
    const stillCurrent = (signer: JournalSigner, at: string) =>
      facts
        .resolveCurrentCertifiedComputerAuthor({
          context: signer.owner,
          computer: signer.computer,
        })
        .pipe(
          Effect.map(
            ({ identity }) =>
              canonicalJson(identity) ===
                canonicalJson(signer.author.identity) &&
              Date.parse(at) >= Date.parse(identity.issuedAt) &&
              Date.parse(addMilliseconds(at, ROTATION_MARGIN_MS)) <
                Date.parse(identity.expiresAt),
          ),
          Effect.orElseSucceed(() => false),
        )
    const contextIdentityOf = (owner: ContextIdentityRef) =>
      identities
        .getIdentity(owner)
        .pipe(
          Effect.mapError((cause) =>
            authorFailure(
              "persistence_failure",
              "The Journal owner Context could not be read.",
              cause,
            ),
          ),
        )
    const resolveNow = (
      input: Parameters<JournalAuthorApi["resolve"]>[0],
      contextIdentity?: FleetAuthorityIdentity | null,
    ) =>
      Effect.gen(function* () {
        const owner = input.owner
        const identity: FleetAuthorityIdentity | null =
          owner.kind === "context_identity"
            ? contextIdentity !== undefined
              ? contextIdentity
              : yield* contextIdentityOf(owner)
            : collectiveSeats._tag === "None"
              ? null
              : (yield* collectiveSeats.value
                  .resolve({
                    owner,
                    at: input.at,
                    ...(input.spaceId === undefined
                      ? {}
                      : { spaceId: input.spaceId }),
                  })
                  .pipe(
                    Effect.mapError((cause) =>
                      authorFailure(
                        "context_unavailable",
                        "The Journal collective owner has no current authority on this computer.",
                        cause,
                      ),
                    ),
                  )).identity
        if (identity === null)
          return yield* Effect.fail(
            authorFailure(
              "context_unavailable",
              "The Journal owner is not known on this computer.",
            ),
          )
        const computer = yield* localComputer.current()
        const law = yield* journalContextLaw(identity, owner, computer)
        const author = yield* ensureSigner({
          identity,
          computer,
          lawFrontierDigest: law.lawFrontierDigest,
          authority: law.authority,
          owner: law.owner,
          at: input.at,
        })
        const scopedEntitlement =
          input.spaceId === undefined
            ? law.authority.entitlement
            : yield* entitlement({
                family: "fleet_trust",
                scope: {
                  kind: "space",
                  space: { kind: "space", spaceId: input.spaceId },
                },
                lawFrontierDigest: law.lawFrontierDigest,
                revocationFrontierDigest:
                  law.authority.entitlement.revocationFrontierDigest,
                computerId: computer.computerId,
                issuedAt: fleetAuthorityAnchor(identity).from,
                authorityNamespace: AUTHORITY_NAMESPACE,
              })
        const binding = yield* decodeJournalPolicyBinding({
          lawFrontierDigest: law.lawFrontierDigest,
          authorPolicy: law.authority.authorPolicy,
          entitlement: scopedEntitlement,
          retention: law.authority.retention,
        }).pipe(
          Effect.mapError((cause) =>
            authorFailure(
              "author_unavailable",
              "The Journal policy binding does not hold one law revision.",
              cause,
            ),
          ),
        )
        return {
          owner: input.owner,
          computer,
          identity,
          certifyingKey: yield* authors.certifyingKey({ identity, computer }),
          author,
          binding,
          bindingDigest: yield* journalBindingDigest(binding),
          introducedBy: yield* introducingEntry({
            author,
            lawFrontierDigest: law.lawFrontierDigest,
          }),
          entitlementFrontierDigest: scopedEntitlement.entitlementDigest,
        }
      }).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
        Effect.mapError((cause) =>
          cause instanceof JournalAuthorError
            ? cause
            : isStorageFailure(cause)
              ? authorFailure(
                  "persistence_failure",
                  "The local Journal author could not be read from storage.",
                  cause,
                )
              : authorFailure(
                  "author_unavailable",
                  "The local Journal author could not be established.",
                  cause,
                ),
        ),
      )

    const keptSigners = new Map<
      string,
      { readonly identity: string; readonly signer: JournalSigner }
    >()
    const resolveContextSigner = (
      input: Parameters<JournalAuthorApi["resolve"]>[0],
      owner: ContextIdentityRef,
    ) =>
      Effect.gen(function* () {
        const identity = yield* contextIdentityOf(owner)
        const key = canonicalJson([owner, input.spaceId ?? null])
        const identityText = canonicalJson(identity)
        const kept = keptSigners.get(key)
        if (
          kept !== undefined &&
          kept.identity === identityText &&
          (yield* stillCurrent(kept.signer, input.at))
        )
          return kept.signer
        const signer = yield* resolveNow(input, identity)
        keptSigners.set(key, { identity: identityText, signer })
        return signer
      })

    return JournalAuthor.of({
      resolve: (input) =>
        Effect.gen(function* () {
          if (input.owner.kind === "context_identity")
            return yield* resolveContextSigner(input, input.owner)
          const active = yield* SqliteTransactionContext
          const writing =
            Option.isSome(active) && active.value.readOnly !== true
              ? active.value
              : undefined
          if (writing === undefined) return yield* resolveNow(input)
          const key = canonicalJson([input.owner, input.spaceId ?? null])
          const held =
            resolvedInWrite.get(writing) ?? new Map<string, JournalSigner>()
          resolvedInWrite.set(writing, held)
          const known = held.get(key)
          if (known !== undefined && (yield* stillCurrent(known, input.at)))
            return known
          const resolved = yield* resolveNow(input)
          held.set(key, resolved)
          return resolved
        }),
    })
  }),
)
