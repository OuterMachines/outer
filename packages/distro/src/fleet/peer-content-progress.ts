import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  FleetEd25519Verifier,
  type FleetFactRecordFamily,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Layer,
  Semaphore,
} from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import {
  currentFolderCustodyFacts,
  currentFolderVersionFacts,
} from "#outer/folders/folder-entry"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { folderHeadFrontiers } from "#outer/fleet/folder-content-replication"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { FleetFrontierContent } from "#outer/fleet/frontier-content"
import { FleetFrontierContentRecord } from "#outer/fleet/frontier-content-record"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { verifyTaskSeatRecoveryAuthority } from "#outer/fleet/task-seat-recovery-authority"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SpaceRepository } from "#outer/spaces/space-repository"
import * as Crypto from "@outer/utils/crypto"

const FLEET_PEER_CONTENT_MAX_FACTS = 128

type FleetPeerContentSubscription = {
  readonly owner: FleetOwnerRef
  readonly spaceId: string
  readonly pairId: string
  readonly peerComputerId: string
  readonly authorComputerId: string
  readonly ruleId: string
  readonly recordFamily: FleetFactRecordFamily
  readonly recordSchemaVersion: string
  readonly additionalVersions: ReadonlyArray<string>
  readonly frontierId: string | null
}

type FleetPeerContentProgressResult = {
  readonly status: "not_required" | "pending" | "content_complete"
  readonly frontierId: string | null
  readonly observationFactId: string | null
  readonly reason: string | null
}

class FleetPeerContentProgressError extends Data.TaggedError(
  "FleetPeerContentProgressError",
)<{
  readonly message: string
}> {}

const COMPLETE_FRONTIERS_KEPT = 1024

const refuse = (message: string) =>
  Effect.fail(new FleetPeerContentProgressError({ message }))

const familyKey = (value: {
  readonly recordFamily: string
  readonly recordSchemaVersion: string
}) => `${value.recordFamily}:${value.recordSchemaVersion}`

const result = (
  status: FleetPeerContentProgressResult["status"],
  frontierId: string | null,
  reason: string | null = null,
): FleetPeerContentProgressResult => ({
  status,
  frontierId,
  observationFactId: null,
  reason,
})

const makeFleetPeerContentProgress = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const policies = yield* SpaceRepository
  const owners = yield* FleetOwnerPublicAuthority
  const verifier = yield* FleetEd25519Verifier
  const crypto = yield* Crypto.Crypto
  const frontiers = yield* FleetFrontierContent
  const observations = yield* FleetFrontierContentRecord
  const folders = yield* SpaceFolderRuntimeService
  const turns = yield* Semaphore.make(1)
  const background = yield* Effect.scope
  const inFlight = new Map<
    string,
    Deferred.Deferred<FleetPeerContentProgressResult, unknown>
  >()
  const completeFrontiers = new Map<string, FleetPeerContentProgressResult>()
  const observedContent = new Map<
    string,
    { readonly content: string; readonly observationFactId: string }
  >()
  const subscriptionOf = (input: FleetPeerContentSubscription) =>
    canonicalJson({
      owner: input.owner,
      spaceId: input.spaceId,
      pairId: input.pairId,
      peerComputerId: input.peerComputerId,
      authorComputerId: input.authorComputerId,
      ruleId: input.ruleId,
      recordFamily: input.recordFamily,
      recordSchemaVersion: input.recordSchemaVersion,
      additionalVersions: input.additionalVersions,
    })
  const rememberObserved = (
    subscription: string,
    observed: { readonly content: string; readonly observationFactId: string },
  ) => {
    observedContent.delete(subscription)
    observedContent.set(subscription, observed)
    for (const kept of observedContent.keys()) {
      if (observedContent.size <= COMPLETE_FRONTIERS_KEPT) break
      observedContent.delete(kept)
    }
  }
  const frontierProgress = (input: FleetPeerContentSubscription) =>
    Effect.suspend(() => {
      if (input.frontierId === null)
        return contentRequired(input)
          ? progressOfFrontier(input)
          : Effect.succeed(result("not_required", null))
      const key = canonicalJson({
        owner: input.owner,
        spaceId: input.spaceId,
        pairId: input.pairId,
        peerComputerId: input.peerComputerId,
        authorComputerId: input.authorComputerId,
        ruleId: input.ruleId,
        recordFamily: input.recordFamily,
        recordSchemaVersion: input.recordSchemaVersion,
        additionalVersions: input.additionalVersions,
        frontierId: input.frontierId,
      })
      const complete = completeFrontiers.get(key)
      if (complete !== undefined) return Effect.succeed(complete)
      return (
        contentRequired(input)
          ? progressOfFrontier(input)
          : Effect.succeed(result("not_required", input.frontierId))
      ).pipe(
        Effect.tap((outcome) =>
          Effect.sync(() => {
            if (outcome.status !== "content_complete") return
            completeFrontiers.set(key, outcome)
            for (const kept of completeFrontiers.keys()) {
              if (completeFrontiers.size <= COMPLETE_FRONTIERS_KEPT) break
              completeFrontiers.delete(kept)
            }
          }),
        ),
      )
    })
  const contentRequired = (input: FleetPeerContentSubscription) =>
    input.recordFamily === "folder"
  const progressOfFrontier = (input: FleetPeerContentSubscription) =>
    Effect.gen(function* () {
      const load = () =>
        Effect.gen(function* () {
          const at = new Date(yield* Clock.currentTimeMillis).toISOString()
          const computer = yield* local.current()
          const pair = yield* pairings.getPairedComputerByPairId(input.pairId)
          if (
            !pair ||
            pair.status !== "active" ||
            pair.revokedAt !== null ||
            pair.peer.computerId !== input.peerComputerId ||
            pair.peer.computerId === computer.computerId
          )
            return yield* refuse(
              "Content progression requires its exact active distinct subscribed peer.",
            )
          const policy = yield* policies.loadCurrentLaw(input.spaceId)
          if (policy.replication.length === 0)
            return yield* refuse(
              "Content progression requires current signed Space replication law.",
            )
          const rules = [computer.computerId, input.peerComputerId].map(
            (computerId) =>
              policy.replication.find(
                (rule) =>
                  rule.subject.computer.computerId === computerId &&
                  canonicalJson(rule.subject.owner) ===
                    canonicalJson(input.owner) &&
                  familyKey(rule) === familyKey(input) &&
                  rule.actions.includes("read") &&
                  rule.expiresAt > at &&
                  (computerId !== computer.computerId ||
                    rule.ruleId === input.ruleId),
              ),
          )
          if (rules.some((rule) => rule === undefined))
            return yield* refuse(
              "Both subscribed computers require the exact current family read law.",
            )
          if (
            !policy.replication.some(
              (rule) =>
                rule.subject.computer.computerId === input.authorComputerId &&
                canonicalJson(rule.subject.owner) ===
                  canonicalJson(input.owner) &&
                familyKey(rule) === familyKey(input) &&
                rule.actions.includes("author") &&
                rule.expiresAt > at,
            )
          )
            return yield* refuse(
              "The original author no longer belongs to this current replication subscription.",
            )
          const owner = yield* owners.resolve({
            owner: input.owner,
            spaceId: input.spaceId,
            at,
          })
          const law = yield* verifyTaskSeatRecoveryAuthority({
            database,
            facts,
            identity: owner.identity,
            owner: input.owner,
            spaceId: input.spaceId,
            at,
          })
          const author = yield* facts.resolveCurrentCertifiedComputerAuthor({
            context: input.owner,
            computer: { computerId: input.authorComputerId },
          })
          if (
            author.identity.issuedAt > latestPeerTime(at) ||
            author.identity.expiresAt <= at
          )
            return yield* refuse(
              "The subscribed original author certificate is no longer current.",
            )
          return { at, computer, pair, policy, author, law }
        })
      const initial = yield* load()
      const binding = (value: typeof initial) =>
        canonicalJson({
          computer: value.computer,
          pair: value.pair,
          policy: value.policy,
          author: value.author.identity,
          authorLaw: value.author.lawFrontierDigest,
          seat: value.law.seat,
          transition: value.law.currentTransition,
        })
      const assertCurrent = () =>
        Effect.gen(function* () {
          if (binding(yield* load()) !== binding(initial))
            return yield* refuse(
              "The subscribed content authority changed during progression.",
            )
          return yield* Effect.void
        })
      const scope = {
        kind: "space" as const,
        space: { kind: "space" as const, spaceId: input.spaceId },
      }
      const frontierId =
        input.frontierId ??
        (yield* facts.resolveCurrentObjectProjection({
          scope,
          recordFamily: "seat",
          recordRef: initial.law.seat.object.objectId,
        })).frontier.frontierId
      const view = yield* facts.resolveFrontier({ frontierId })
      if (
        view.gaps.length > 0 ||
        canonicalJson(view.frontier.scope) !== canonicalJson(scope)
      )
        return yield* refuse(
          "Content progression requires its exact independently admitted gap-free Space frontier.",
        )
      const versions = new Set([
        input.recordSchemaVersion,
        ...input.additionalVersions,
      ])
      const subscribed = view.facts.filter(
        (fact) =>
          fact.recordFamily === input.recordFamily &&
          versions.has(fact.recordSchemaVersion) &&
          fact.envelope.payload.author.computer.computerId ===
            input.authorComputerId &&
          canonicalJson(fact.envelope.payload.author.owner) ===
            canonicalJson(input.owner),
      )
      const folderVersions = yield* currentFolderVersionFacts(
        view.facts,
        database,
      )
      const custodyVersions = yield* currentFolderCustodyFacts(
        view.facts,
        database,
      )
      const required = subscribed.filter(
        (fact) =>
          folderVersions.has(fact.factId) || custodyVersions.has(fact.factId),
      )
      if (required.length === 0) return result("not_required", frontierId)
      if (required.length > FLEET_PEER_CONTENT_MAX_FACTS)
        return yield* refuse(
          "The subscribed content set exceeds its bounded per-frontier limit.",
        )
      const subscription = subscriptionOf(input)
      const content = required
        .map((fact) => fact.factId)
        .sort()
        .join("\n")
      const observed = observedContent.get(subscription)
      const candidates = required
        .filter((fact) => folderVersions.has(fact.factId))
        .sort((left, right) => (left.factId < right.factId ? -1 : 1))
      for (const fact of candidates) {
        yield* assertCurrent()
        const folderVersion = folderVersions.get(fact.factId)
        if (folderVersion === undefined) continue
        yield* folders.ensureManifestContent({
          spaceId: input.spaceId,
          folderId: folderVersion.folderId,
          manifestAddress: folderVersion.manifestAddress,
          preferPairId: input.pairId,
        })
        yield* assertCurrent()
      }
      for (const fact of required) {
        const custodyVersion = custodyVersions.get(fact.factId)
        if (custodyVersion === undefined) continue
        yield* folders.ensureVersionCustody({
          spaceId: input.spaceId,
          folderId: custodyVersion.folderId,
          versionId: custodyVersion.versionId,
          preferPairId: input.pairId,
        })
        yield* assertCurrent()
      }
      yield* folders.contentArriving(input.spaceId)
      yield* assertCurrent()
      if (observed?.content === content)
        return {
          ...result("content_complete", frontierId),
          observationFactId: observed.observationFactId,
        } satisfies FleetPeerContentProgressResult
      const receipt = yield* observations.observeCurrent({
        owner: input.owner,
        spaceId: input.spaceId,
        frontierId,
      })
      if (receipt.disposition === "replayed")
        yield* frontiers.acknowledge({
          owner: input.owner,
          spaceId: input.spaceId,
          frontierId,
        })
      yield* assertCurrent()
      rememberObserved(subscription, {
        content,
        observationFactId: receipt.fact.factId,
      })
      return {
        ...result("content_complete", frontierId),
        observationFactId: receipt.fact.factId,
      } satisfies FleetPeerContentProgressResult
    }).pipe(
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.provideService(Crypto.Crypto, crypto),
    )

  const folderProgress = (input: FleetPeerContentSubscription) =>
    Effect.gen(function* () {
      const heads = yield* folderHeadFrontiers(input.spaceId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      let outcome = result("not_required", null)
      for (const head of heads.values()) {
        const next = yield* frontierProgress({
          ...input,
          frontierId: head.frontierId,
        })
        if (next.status === "pending") return next
        if (next.status === "content_complete") outcome = next
      }
      return outcome
    })

  const progress = (input: FleetPeerContentSubscription) =>
    input.recordFamily === "folder" && input.frontierId === null
      ? folderProgress(input)
      : frontierProgress(input)

  const goingOn = (input: FleetPeerContentSubscription) =>
    Effect.suspend(() => {
      const key = canonicalJson({
        owner: input.owner,
        spaceId: input.spaceId,
        pairId: input.pairId,
        peerComputerId: input.peerComputerId,
        authorComputerId: input.authorComputerId,
        ruleId: input.ruleId,
        recordFamily: input.recordFamily,
        recordSchemaVersion: input.recordSchemaVersion,
        additionalVersions: input.additionalVersions,
        frontierId: input.frontierId,
      })
      const running = inFlight.get(key)
      if (running !== undefined) return Effect.succeed(running)
      const done = Deferred.makeUnsafe<
        FleetPeerContentProgressResult,
        unknown
      >()
      inFlight.set(key, done)
      return turns
        .withPermits(1)(progress(input))
        .pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.ensuring(Effect.sync(() => inFlight.delete(key))),
          Effect.forkIn(background),
          Effect.as(done),
        )
    })

  return {
    progress: (input: FleetPeerContentSubscription) =>
      goingOn(input).pipe(
        Effect.flatMap(Deferred.await),
        Effect.timeout("6 seconds"),
        Effect.catch((cause) =>
          Effect.succeed(
            result(
              "pending",
              input.frontierId,
              cause instanceof Error
                ? cause.message
                : messageFromUnknown(cause),
            ),
          ),
        ),
      ),
  }
})

export class FleetPeerContentProgress extends Context.Service<
  FleetPeerContentProgress,
  Effect.Success<typeof makeFleetPeerContentProgress>
>()("@outer/distro/FleetPeerContentProgress") {}

export const fleetPeerContentProgressLayer = Layer.effect(
  FleetPeerContentProgress,
  makeFleetPeerContentProgress,
)
