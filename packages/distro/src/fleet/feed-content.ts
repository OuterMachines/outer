import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import { Cause, Clock, Duration, Effect, Queue } from "effect"
import { FleetFactAdmissionRegistry } from "#outer/fleet/fact-admission-registry"
import { readableRulesHere } from "#outer/fleet/named-record-pull"
import { FleetPeerContentProgress } from "#outer/fleet/peer-content-progress"
import { peerSyncPlan } from "#outer/fleet/peer-sync-plan"
import { SpaceRepository } from "#outer/spaces/space-repository"

const CONTENT_RETRY_MILLIS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000]

type ContentWanted = {
  readonly owner: FleetOwnerRef
  readonly families: ReadonlySet<string> | null
}

export const feedContentCopier = (source: {
  readonly pairId: string
  readonly peerComputerId: string
  readonly localComputerId: string
}) =>
  Effect.gen(function* () {
    const progress = yield* FleetPeerContentProgress
    const admissions = yield* FleetFactAdmissionRegistry
    const policies = yield* SpaceRepository
    const wanted = new Map<string, ContentWanted>()
    const tries = new Map<string, number>()
    const retrying = new Set<string>()
    const nudge = yield* Queue.sliding<true>(1)
    const ask = (input: {
      readonly spaceId: string
      readonly owner: FleetOwnerRef
      readonly families: ReadonlyArray<string> | null
    }) =>
      Effect.gen(function* () {
        const known = wanted.get(input.spaceId)
        wanted.set(input.spaceId, {
          owner: input.owner,
          families:
            input.families === null || known?.families === null
              ? null
              : new Set([...(known?.families ?? []), ...input.families]),
        })
        yield* Queue.offer(nudge, true)
      })
    const copySpace = (spaceId: string, want: ContentWanted) =>
      Effect.gen(function* () {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const law = yield* policies.loadCurrentLaw(spaceId)
        const localRules = yield* readableRulesHere(admissions, {
          replication: law.replication,
          computerId: source.localComputerId,
          at,
        })
        const entries =
          localRules.length === 0
            ? []
            : peerSyncPlan({
                replication: law.replication,
                localRules,
                computerId: source.localComputerId,
                at,
              }).filter(
                (entry) =>
                  entry.peerRule.subject.computer.computerId ===
                    source.peerComputerId &&
                  entry.authorComputerId !== source.localComputerId &&
                  !entry.formerAuthor &&
                  (want.families === null ||
                    want.families.has(entry.localRule.recordFamily)),
              )
        let pending = false
        for (const entry of entries) {
          const progressed = yield* progress.progress({
            owner: want.owner,
            spaceId,
            pairId: source.pairId,
            peerComputerId: source.peerComputerId,
            authorComputerId: entry.authorComputerId,
            ruleId: entry.localRule.ruleId,
            recordFamily: entry.localRule.recordFamily,
            recordSchemaVersion: entry.localRule.recordSchemaVersion,
            additionalVersions: entry.additionalVersions.map(
              (version) => version.recordSchemaVersion,
            ),
            frontierId: null,
          })
          if (progressed.status !== "pending") continue
          pending = true
          yield* Effect.logDebug(
            "Content behind records that came over a feed is not here yet; it is asked for again.",
            {
              spaceId,
              peerComputerId: source.peerComputerId,
              authorComputerId: entry.authorComputerId,
              recordFamily: entry.localRule.recordFamily,
              reason: progressed.reason,
            },
          )
        }
        return pending
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logInfo(
                "Content behind records that came over a feed could not be asked for; it is asked for again.",
                { spaceId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(true)),
        ),
      )
    const retryLater = (spaceId: string, want: ContentWanted) =>
      Effect.gen(function* () {
        const tried = (tries.get(spaceId) ?? 0) + 1
        tries.set(spaceId, tried)
        if (retrying.has(spaceId)) return
        retrying.add(spaceId)
        const wait =
          CONTENT_RETRY_MILLIS[
            Math.min(tried - 1, CONTENT_RETRY_MILLIS.length - 1)
          ] ?? 5_000
        yield* Effect.sleep(Duration.millis(wait)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              retrying.delete(spaceId)
            }),
          ),
          Effect.andThen(
            ask({
              spaceId,
              owner: want.owner,
              families:
                want.families === null ? null : [...want.families].sort(),
            }),
          ),
          Effect.forkScoped,
        )
      })
    yield* Effect.gen(function* () {
      for (;;) {
        yield* Queue.take(nudge)
        const asked = [...wanted]
        wanted.clear()
        for (const [spaceId, want] of asked) {
          if (yield* copySpace(spaceId, want)) yield* retryLater(spaceId, want)
          else tries.delete(spaceId)
        }
      }
    }).pipe(Effect.forkScoped)
    return { ask }
  })
