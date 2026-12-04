import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  FLEET_FACT_SYNC_SIGNATURE_DOMAIN,
  FleetFactSyncRangesRequestSchema,
  FleetFactSyncRangesResponseSchema,
  FleetFactSyncRangesStatementSchema,
  fleetFactSyncRangesStatementDigest,
  type FleetFactSyncRangesRequest,
  FleetFactSyncContentRequestSchema,
  FleetFactSyncContentResponseSchema,
  FleetFactSyncOwnerRequestSchema,
  FleetFactSyncOwnerResponseSchema,
  type FleetFactSyncContentRequest,
  type FleetFactSyncOwnerRequest,
  type FleetFactSyncFrontierRequest,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  FLEET_FACT_SYNC_MAX_BATCH_BYTES,
  FleetEd25519Verifier,
  type FleetFactEnvelope,
  type FleetFactFrontier,
  FleetFactEnvelopeSchema,
  fleetWireJsonBytes,
  type FleetFullComputerFactAuthor,
  type FleetHeldStream,
} from "@outer/gate/contracts/fleet-fact"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { type GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect"
import {
  asReadOnlySqliteWork,
  withSqliteReadSnapshot,
} from "#outer/database/sqlite-transaction"
import { FleetPeerAuthority } from "#outer/fleet/peer-authority"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { sha256Hex } from "#outer/crypto/hash"
import { peerJournalContent } from "#outer/fleet/peer-disclosure"
import { makeFleetFeedServe } from "#outer/fleet/peer-feed-serve"
import { makeSpaceLawReader } from "#outer/spaces/space-law"
import { JournalKinds } from "#outer/journal/registry"
import { makePeerAskedSelections } from "#outer/fleet/peer-asked-selections"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import {
  outerFleetFacts,
  outerJournalContent,
} from "#outer/database/fleet-fact-schema"
import { and, eq, inArray } from "drizzle-orm"
import { spaceLawDigestBody } from "#outer/spaces/space-fleet-rules"
import * as Crypto from "@outer/utils/crypto"

const decodeEnvelope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetFactEnvelopeSchema),
)

export class FleetPeerExchangeError extends Data.TaggedError(
  "FleetPeerExchangeError",
)<{
  readonly code:
    | "authority_refused"
    | "request_refused"
    | "requester_trust_stale"
    | "transfer_unavailable"
    | "space_deleted"
  readonly message: string
  readonly requesterHeld?: ReadonlyArray<FleetHeldStream>
  readonly cause?: unknown
}> {}
const refuse = (message: string) =>
  Effect.fail(new FleetPeerExchangeError({ code: "request_refused", message }))

function readableVersions(input: {
  readonly current: {
    readonly law: {
      readonly replication: ReadonlyArray<FleetSpaceReplicationRule>
    }
    readonly target: ComputerIdentityRef
    readonly at: string
  }
  readonly owner: OwnerPrincipalRef
  readonly reader: ComputerIdentityRef
  readonly family: {
    readonly recordFamily: string
    readonly recordSchemaVersion: string
  }
}) {
  const readBy = (computer: ComputerIdentityRef) =>
    new Set(
      input.current.law.replication
        .filter(
          (rule) =>
            rule.recordFamily === input.family.recordFamily &&
            rule.subject.computer.computerId === computer.computerId &&
            ownerPrincipalRefsEqual(rule.subject.owner, input.owner) &&
            rule.actions.includes("read") &&
            rule.expiresAt > input.current.at,
        )
        .map((rule) => rule.recordSchemaVersion),
    )
  const held = readBy(input.current.target)
  return [
    ...new Set([
      input.family.recordSchemaVersion,
      ...[...readBy(input.reader)].filter((version) => held.has(version)),
    ]),
  ]
}

const makeFleetPeerExchange = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const authority = yield* FleetPeerAuthority
  const facts = yield* FleetFactRepository
  const authors = yield* CertifiedComputerAuthorLifecycle
  const crypto = yield* Crypto.Crypto
  const verifier = yield* FleetEd25519Verifier
  const journalKinds = yield* JournalKinds
  const pairings = yield* OuterComputerPairingRepository
  const transfers = yield* Semaphore.make(4)
  const ownerCursorRun = yield* crypto.randomUUIDv4
  const askedSelections = yield* makePeerAskedSelections
  const noteAsked = askedSelections.note
  type SubscriptionRequest = Omit<
    FleetFactSyncFrontierRequest,
    "author" | "streamId"
  >
  const authorize = (
    auth: GatewayAuthContext,
    request: SubscriptionRequest,
    author: FleetFullComputerFactAuthor | null,
    authorComputer: ComputerIdentityRef,
  ) =>
    Effect.gen(function* () {
      const current = yield* authority.authorize({
        auth,
        request,
      })
      if (
        author !== null &&
        !ownerPrincipalRefsEqual(author.owner, request.owner)
      )
        return yield* refuse(
          "A requested fact author must belong to the exact entitled owner.",
        )
      const originalAuthor = yield* facts.resolveCurrentCertifiedComputerAuthor(
        {
          context: request.owner,
          computer: authorComputer,
        },
      )
      if (
        author !== null &&
        canonicalJson(originalAuthor.identity.author) !== canonicalJson(author)
      )
        return yield* refuse(
          "A peer cannot substitute an unadmitted or obsolete author identity in a stream request.",
        )
      return { current, originalAuthor }
    })
  const releasable = (current: { readonly validUntil: string }) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        new Date(now).toISOString() < current.validUntil
          ? Effect.void
          : refuse(
              "Current pairing, signed policy, ROOT, or author authority expired before releasing the exact fact stream.",
            ),
      ),
    )
  const transfer = <A, E>(effect: Effect.Effect<A, E>) =>
    transfers
      .withPermitsIfAvailable(1)(effect.pipe(Effect.timeout("30 seconds")))
      .pipe(
        Effect.flatMap((result) =>
          Option.isSome(result)
            ? Effect.succeed(result.value)
            : refuse(
                "The bounded fact transfer capacity is currently occupied.",
              ),
        ),
        Effect.mapError((cause) =>
          cause instanceof FleetPeerExchangeError
            ? cause
            : new FleetPeerExchangeError({
                code: "transfer_unavailable",
                message:
                  "The exact current fact exchange could not be established.",
                cause,
              }),
        ),
      )
  const served = <A, E>(effect: Effect.Effect<A, E>) =>
    asReadOnlySqliteWork(withSqliteReadSnapshot(effect, database))
  const boundary = <A, E>(effect: Effect.Effect<A, E>) =>
    transfer(served(effect))
  const feedLaws = yield* makeSpaceLawReader
  const feed = makeFleetFeedServe({
    database,
    authority,
    facts,
    standing: ({ pairId, spaceId }) =>
      Effect.gen(function* () {
        const pair = yield* pairings
          .getPairedComputerByPairId(pairId)
          .pipe(Effect.orElseSucceed(() => null))
        const law =
          spaceId === null
            ? Option.none()
            : yield* feedLaws.current(spaceId).pipe(Effect.option)
        return JSON.stringify([
          pair?.status ?? null,
          pair?.revokedAt ?? null,
          pair?.personId ?? null,
          pair?.peer.computerId ?? null,
          Option.isSome(law) ? law.value.revision : null,
        ])
      }),
    readableVersions,
    bounded: boundary,
    recipientContent: (recipient) =>
      peerJournalContent({ recipient }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(FleetFactRepository, facts),
        Effect.provideService(JournalKinds, journalKinds),
      ),
  })
  const servedRanges = (input: {
    readonly auth: GatewayAuthContext
    readonly request: FleetFactSyncRangesRequest
    readonly trustBudgetBytes: number
  }) =>
    Effect.gen(function* () {
      const request = yield* Schema.decodeUnknownEffect(
        FleetFactSyncRangesRequestSchema,
        { onExcessProperty: "error" },
      )(input.request)
      const authorized = yield* authorize(
        input.auth,
        request,
        request.author,
        request.author.computer,
      )
      const { current, originalAuthor } = authorized
      const scope = {
        kind: "space" as const,
        space: { kind: "space" as const, spaceId: request.space.spaceId },
      }
      const versions = readableVersions({
        current,
        owner: request.owner,
        reader: request.sourceComputer,
        family: request.family,
      })
      const recipientContent = yield* peerJournalContent({
        recipient: request.sourceComputer,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(FleetFactRepository, facts),
        Effect.provideService(JournalKinds, journalKinds),
      )
      const serve = (maximumFacts: number, maximumBytes: number) =>
        Effect.gen(function* () {
          const heads: Array<{
            readonly streamId: string
            readonly frontier: FleetFactFrontier
          }> = []
          const ranges: Array<{
            readonly streamId: string
            readonly afterSequence: number
            readonly throughSequence: number
            readonly entries: ReadonlyArray<{
              readonly envelope: FleetFactEnvelope
              readonly frontier: FleetFactFrontier
              readonly content?: ReadonlyArray<JournalContentObject>
            }>
            readonly nextAfterSequence: number | null
          }> = []
          let servedFacts = 0
          let bytes = 0
          for (const wanted of request.streams) {
            const frontier = yield* facts.readAuthorStreamFrontier({
              scope,
              author: originalAuthor.identity.author,
              streamId: wanted.streamId,
            })
            const head = frontier?.streams.find(
              (stream) => stream.streamId === wanted.streamId,
            )
            if (
              frontier === null ||
              head === undefined ||
              head.contiguousSequence < wanted.throughSequence
            )
              return yield* refuse(
                "A requested range reaches past this computer's admitted head of its stream.",
              )
            const headBytes = fleetWireJsonBytes(frontier)
            if (
              servedFacts >= maximumFacts ||
              bytes + headBytes >= maximumBytes
            )
              break
            const range = yield* facts.readAuthorRange({
              scope,
              author: originalAuthor.identity.author,
              streamId: wanted.streamId,
              throughFrontierId: frontier.frontierId,
              recordFamily: request.family.recordFamily,
              recordSchemaVersion: request.family.recordSchemaVersion,
              additionalRecordSchemaVersions: versions,
              afterSequence: wanted.afterSequence,
              throughSequence: wanted.throughSequence,
              maximumFacts: maximumFacts - servedFacts,
              maximumBytes: maximumBytes - bytes - headBytes,
              allowEmpty: ranges.length > 0,
            })
            if (range.facts.length === 0) break
            const entries = yield* Effect.forEach(
              range.facts,
              (envelope, index) =>
                Effect.gen(function* () {
                  const original = range.frontiers[index]
                  if (original === undefined)
                    return yield* refuse(
                      "A bounded transfer entry lost its exact original admission frontier.",
                    )
                  const content = yield* recipientContent(envelope)
                  return content.length === 0
                    ? { envelope, frontier: original }
                    : { envelope, frontier: original, content }
                }),
            )
            heads.push({ streamId: wanted.streamId, frontier })
            ranges.push({
              streamId: wanted.streamId,
              afterSequence: wanted.afterSequence,
              throughSequence: wanted.throughSequence,
              entries,
              nextAfterSequence: range.nextAfterSequence,
            })
            servedFacts += entries.length
            bytes += headBytes + fleetWireJsonBytes(entries)
            if (range.nextAfterSequence !== null) break
          }
          if (ranges.length === 0)
            return yield* refuse(
              "No requested range fits one bounded transfer.",
            )
          const trust = yield* facts.exportTrustClosure({
            owner: request.owner,
            frontierIds: [],
            factIds: ranges.flatMap((range) =>
              range.entries.flatMap(({ envelope }) =>
                envelope.payload.causalParents.map(({ factId }) => factId),
              ),
            ),
            held: request.heldTrust,
            unnamedStreams: "needed",
            budgetBytes: Math.max(
              0,
              Math.min(
                input.trustBudgetBytes,
                FLEET_FACT_SYNC_MAX_BATCH_BYTES,
              ) - bytes,
            ),
          })
          return { heads, ranges, facts: servedFacts, trust }
        })
      const full = yield* serve(request.maximumFacts, request.maximumBytes)
      const { heads, ranges, trust } =
        full.trust.complete || full.facts <= 1
          ? full
          : yield* serve(1, request.maximumBytes)
      const expiresAt = new Date(
        Math.min(
          Date.parse(current.at) + 30_000,
          Date.parse(current.peerRule.expiresAt),
          Date.parse(current.targetAuthor.identity.expiresAt),
        ),
      ).toISOString()
      const signer = yield* authors.resolveLocalAuthor({
        computer: current.target,
        lawFrontierDigest: current.targetAuthor.lawFrontierDigest,
        signatureDomain: FLEET_FACT_SYNC_SIGNATURE_DOMAIN,
        issuedAt: current.at,
        expiresAt,
      })
      if (
        canonicalJson(signer.identity) !==
        canonicalJson(current.targetAuthor.identity)
      )
        return yield* refuse(
          "The exact current target certificate does not match its local signing authority.",
        )
      const {
        heldTrust: _heldTrust,
        streams: _streams,
        maximumFacts: _maximumFacts,
        maximumBytes: _maximumBytes,
        ...binding
      } = request
      const statement = yield* Schema.decodeUnknownEffect(
        FleetFactSyncRangesStatementSchema,
      )({
        ...binding,
        kind: "ranges",
        sourceComputer: current.target,
        targetComputer: request.sourceComputer,
        signer: signer.identity.author,
        authorFrontierId: current.targetAuthor.frontierId,
        policyDigest: `sha256:${yield* sha256Hex([canonicalJson(spaceLawDigestBody(current.law))]).pipe(Effect.provideService(Crypto.Crypto, crypto))}`,
        heads,
        issuedAt: current.at,
        expiresAt,
      })
      const digest = yield* fleetFactSyncRangesStatementDigest(statement).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
      const signatureMultibase = yield* signer.signPayloadSha256(digest)
      yield* releasable(authorized.current)
      return yield* Schema.decodeUnknownEffect(
        FleetFactSyncRangesResponseSchema,
      )({
        protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
        exchangeId: request.exchangeId,
        sourceComputer: current.target,
        targetComputer: request.sourceComputer,
        signed: {
          statement,
          signature: {
            algorithm: "Ed25519",
            keyId: signer.identity.signingKey.keyId,
            signedPayloadSha256: digest,
            signatureMultibase,
          },
        },
        ranges,
        trust: trust.facts,
        moreTrust: !trust.complete,
        needs: trust.needs,
      })
    })
  return {
    ranges: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncRangesRequest
    }) =>
      boundary(
        servedRanges({
          ...input,
          trustBudgetBytes: FLEET_FACT_SYNC_MAX_BATCH_BYTES,
        }),
      ).pipe(
        Effect.tap(() =>
          input.request.author.computer.computerId ===
          input.request.targetComputer.computerId
            ? noteAsked(
                {
                  peerComputerId: input.request.sourceComputer.computerId,
                  owner: input.request.owner,
                  recordFamily: input.request.family.recordFamily,
                  authorComputerId: input.request.targetComputer.computerId,
                },
                input.request,
              )
            : Effect.void,
        ),
      ),
    askedSelection: askedSelections.get,
    rangesFor: (input: {
      readonly pairId: string
      readonly request: FleetFactSyncRangesRequest
      readonly trustBudgetBytes: number
    }) =>
      Effect.gen(function* () {
        const pair = yield* pairings
          .getPairedComputerByPairId(input.pairId)
          .pipe(
            Effect.mapError(
              (cause) =>
                new FleetPeerExchangeError({
                  code: "transfer_unavailable",
                  message: "The paired computer could not be read.",
                  cause,
                }),
            ),
          )
        if (
          pair === null ||
          pair.status !== "active" ||
          pair.revokedAt !== null
        )
          return yield* refuse(
            "Ranges are made only for an active paired computer.",
          )
        const auth: GatewayAuthContext = {
          personId: pair.personId,
          tokenId: null,
          authPrincipal: "computer_token",
          tokenPrefix: "computer_proof",
          computerPairId: pair.pairId,
          computerId: pair.peer.computerId,
        }
        return yield* boundary(
          servedRanges({
            auth,
            request: input.request,
            trustBudgetBytes: input.trustBudgetBytes,
          }),
        )
      }),
    feed,
    owner: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncOwnerRequest
    }) =>
      boundary(
        Effect.gen(function* () {
          const request = yield* Schema.decodeUnknownEffect(
            FleetFactSyncOwnerRequestSchema,
            { onExcessProperty: "error" },
          )(input.request)
          const authorized = yield* authority
            .authorizeOwner({ auth: input.auth, request })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new FleetPeerExchangeError({
                    code:
                      cause.code === "verification_unavailable"
                        ? "transfer_unavailable"
                        : "authority_refused",
                    message: cause.message,
                    cause,
                  }),
              ),
            )
          const answer = {
            protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
            exchangeId: request.exchangeId,
            sourceComputer: authorized.target,
            targetComputer: request.sourceComputer,
            owner: request.owner,
          }
          const cursorRun = yield* sha256Hex([
            canonicalJson([
              ownerCursorRun,
              request.sourceComputer.computerId,
              request.owner,
            ]),
          ]).pipe(Effect.provideService(Crypto.Crypto, crypto))
          if (request.since !== undefined && request.since.run !== cursorRun)
            return yield* Schema.decodeUnknownEffect(
              FleetFactSyncOwnerResponseSchema,
            )({ ...answer, entries: [], complete: false, sinceUnknown: true })
          const recipientContent = yield* peerJournalContent({
            recipient: request.sourceComputer,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.provideService(FleetFactRepository, facts),
            Effect.provideService(JournalKinds, journalKinds),
          )
          const page = yield* facts.exportOwnerStreams({
            owner: request.owner,
            held: request.held,
            budgetBytes: FLEET_FACT_SYNC_MAX_BATCH_BYTES,
            since:
              request.since === undefined
                ? undefined
                : {
                    position: request.since.position,
                    asker: request.sourceComputer.computerId,
                  },
            window: request.window,
          })
          const entries: Array<
            (typeof page.facts)[number] & {
              readonly content?: ReadonlyArray<JournalContentObject>
            }
          > = []
          let entriesBytes = 2
          for (const fact of page.facts) {
            const content = yield* recipientContent(fact.envelope)
            const entry = content.length === 0 ? fact : { ...fact, content }
            const entryBytes =
              fleetWireJsonBytes(entry) + (entries.length === 0 ? 0 : 1)
            if (
              entries.length > 0 &&
              entriesBytes + entryBytes > FLEET_FACT_SYNC_MAX_BATCH_BYTES
            )
              break
            entries.push(entry)
            entriesBytes += entryBytes
          }
          const complete = page.complete && entries.length === page.facts.length
          return yield* Schema.decodeUnknownEffect(
            FleetFactSyncOwnerResponseSchema,
          )({
            ...answer,
            entries,
            complete,
            ...(complete
              ? { cursor: { run: cursorRun, position: page.mark } }
              : {}),
          })
        }),
      ),
    content: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncContentRequest
    }) =>
      boundary(
        Effect.gen(function* () {
          const request = yield* Schema.decodeUnknownEffect(
            FleetFactSyncContentRequestSchema,
            { onExcessProperty: "error" },
          )(input.request)
          const authorized = yield* authorize(
            input.auth,
            request,
            request.author,
            request.author.computer,
          )
          const recipientContent = yield* peerJournalContent({
            recipient: request.sourceComputer,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.provideService(FleetFactRepository, facts),
            Effect.provideService(JournalKinds, journalKinds),
          )
          const wanted = new Set(request.digests)
          const held = yield* database.db
            .select({ subject: outerJournalContent.subject })
            .from(outerJournalContent)
            .where(
              and(
                eq(outerJournalContent.scopeKind, "space"),
                eq(outerJournalContent.scopeIdentityId, request.space.spaceId),
                inArray(outerJournalContent.digest, [...wanted]),
              ),
            )
          const families = readableVersions({
            current: authorized.current,
            owner: request.owner,
            reader: request.sourceComputer,
            family: request.family,
          })
          const author = authorized.originalAuthor.identity.author
          const carrying =
            held.length === 0
              ? []
              : yield* database.db
                  .select({ envelopeJson: outerFleetFacts.envelopeJson })
                  .from(outerFleetFacts)
                  .where(
                    and(
                      eq(outerFleetFacts.scopeKind, "space"),
                      eq(
                        outerFleetFacts.scopeIdentityId,
                        request.space.spaceId,
                      ),
                      eq(
                        outerFleetFacts.contextIdentityId,
                        author.owner.kind === "context_identity"
                          ? author.owner.contextIdentityId
                          : author.owner.collectiveContextId,
                      ),
                      eq(outerFleetFacts.authorPrincipalId, author.principalId),
                      eq(
                        outerFleetFacts.authorComputerId,
                        author.computer.computerId,
                      ),
                      eq(outerFleetFacts.streamId, request.streamId),
                      eq(
                        outerFleetFacts.recordFamily,
                        request.family.recordFamily,
                      ),
                      inArray(outerFleetFacts.recordSchemaVersion, families),
                      inArray(outerFleetFacts.recordRef, [
                        ...new Set(held.map((row) => row.subject)),
                      ]),
                    ),
                  )
          const content: Array<JournalContentObject> = []
          let contentBytes = 2
          for (const row of carrying) {
            if (wanted.size === 0) break
            const envelope = yield* decodeEnvelope(row.envelopeJson)
            for (const object of yield* recipientContent(envelope, wanted)) {
              const objectBytes =
                fleetWireJsonBytes(object) + (content.length === 0 ? 0 : 1)
              if (contentBytes + objectBytes > FLEET_FACT_SYNC_MAX_BATCH_BYTES)
                break
              wanted.delete(object.digest)
              content.push(object)
              contentBytes += objectBytes
            }
          }
          yield* releasable(authorized.current)
          const { digests: _digests, ...binding } = request
          return yield* Schema.decodeUnknownEffect(
            FleetFactSyncContentResponseSchema,
          )({
            ...binding,
            sourceComputer: authorized.current.target,
            targetComputer: request.sourceComputer,
            content,
          })
        }),
      ),
  }
})

export class FleetPeerExchange extends Context.Service<
  FleetPeerExchange,
  Effect.Success<typeof makeFleetPeerExchange>
>()("@outer/distro/FleetPeerExchange") {}
export const fleetPeerExchangeLayer = Layer.effect(
  FleetPeerExchange,
  makeFleetPeerExchange,
)
