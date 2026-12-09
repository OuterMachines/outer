import type { LeadOwner } from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option } from "effect"
import { backFromAway, whileGoing } from "#outer/lead/going-away"
import { TaskHolders } from "#outer/lead/task-holders"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { anotherRanked } from "#outer/task/core/claim-rank"
import { TaskCarryService } from "#outer/task/carry/task-carry"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"

const RELEASES_AT_ONCE = 8
const RECORDS_SENT_MARGIN_MS = 250
const CARRY_RESERVE_MS = 1_000

type ClaimsReleased = {
  readonly stoppedTurns: number
  readonly released: number
  readonly stillHeld: number
  readonly ms: number
}

type ReleaseBeforeAway = {
  readonly reason: string
  readonly stopTurns: boolean
  readonly onlyWhereAnotherCanTake: boolean
  readonly withinMs: number
  readonly askedAt?: number
  readonly going?: "sleep"
}

export const releaseClaimsBeforeAway = (input: ReleaseBeforeAway) =>
  whileGoing(input.going, releaseClaims(input))

const releaseClaims = (input: ReleaseBeforeAway) =>
  Effect.gen(function* () {
    const holders = yield* Effect.serviceOption(TaskHolders)
    const startedAt = input.askedAt ?? (yield* Clock.currentTimeMillis)
    if (Option.isNone(holders))
      return {
        stoppedTurns: 0,
        released: 0,
        stillHeld: 0,
        ms: 0,
      } satisfies ClaimsReleased
    const since = yield* holders.value.awayGeneration
    const answer = yield* holders.value.awaySerially(
      Effect.gen(function* () {
        const database = yield* SqliteGatewayDatabase
        const held: Array<{
          readonly taskId: string
          readonly owner: LeadOwner
          readonly spaceId: string
        }> = []
        for (const taskId of yield* holders.value.heldInCopy) {
          const place = yield* readTaskSpaceId({ taskId })
          if (place === undefined) continue
          const space = yield* readSpaceIdentity(database, place.spaceId)
          if (space === undefined) continue
          held.push({
            taskId,
            owner: spaceOwnerPrincipalOf(space),
            spaceId: place.spaceId,
          })
        }
        const releasing: typeof held = []
        const takenElsewhere = new Set<string>()
        for (const task of held) {
          const another = yield* anotherRanked({
            owner: task.owner,
            spaceId: task.spaceId,
          }).pipe(Effect.orElseSucceed(() => false))
          if (another) takenElsewhere.add(task.taskId)
          if (another || !input.onlyWhereAnotherCanTake) releasing.push(task)
        }
        if (
          releasing.length === 0 ||
          (yield* holders.value.awayGeneration) !== since
        )
          return { stoppedTurns: 0, released: 0 }
        const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
        const carrying = yield* Effect.serviceOption(TaskCarryService)
        const paused =
          input.stopTurns && Option.isSome(scheduler)
            ? yield* scheduler.value.pauseForAway(
                input.reason,
                new Set(releasing.map((task) => task.taskId)),
              )
            : { stopped: 0, failed: new Set<string>() }
        const stoppedTurns = paused.stopped
        if (!(yield* holders.value.goAway(since)))
          return { stoppedTurns, released: 0 }
        let released = 0
        let failed = 0
        const startedAt = yield* Clock.currentTimeMillis
        const carryUntil = startedAt + input.withinMs - CARRY_RESERVE_MS
        const toRelease = releasing.filter(
          (task) => !paused.failed.has(task.taskId),
        )
        let carriesLeft = toRelease.filter((task) =>
          takenElsewhere.has(task.taskId),
        ).length
        yield* Effect.forEach(
          toRelease,
          (task) =>
            Effect.gen(function* () {
              if ((yield* holders.value.awayGeneration) !== since) return
              if (Option.isSome(carrying) && takenElsewhere.has(task.taskId)) {
                const now = yield* Clock.currentTimeMillis
                const share =
                  (Math.max(0, carryUntil - now) * RELEASES_AT_ONCE) /
                  Math.max(1, carriesLeft)
                carriesLeft -= 1
                yield* carrying.value.beforeRelease({
                  owner: task.owner,
                  taskId: task.taskId,
                  until: Math.min(carryUntil, now + share),
                  going: "away",
                })
              }
              if ((yield* holders.value.awayGeneration) !== since) return
              const outcome = yield* holders.value
                .release({
                  owner: task.owner,
                  taskId: task.taskId,
                  quietSince: Number.POSITIVE_INFINITY,
                  recordsWithinMs: Math.max(
                    0,
                    startedAt +
                      input.withinMs -
                      RECORDS_SENT_MARGIN_MS -
                      (yield* Clock.currentTimeMillis),
                  ),
                })
                .pipe(Effect.orElseSucceed(() => "failed" as const))
              if (outcome === "released") released += 1
              if (outcome === "failed") failed += 1
            }),
          { concurrency: RELEASES_AT_ONCE, discard: true },
        ).pipe(Effect.timeoutOption(input.withinMs))
        if (failed > 0)
          yield* Effect.logWarning(
            "Some claims could not be released before this computer went away; another computer takes those Tasks once this computer's connection has been ended for the grace.",
            { failed },
          )
        return { stoppedTurns, released }
      }),
    )
    const result = {
      ...answer,
      stillHeld: (yield* holders.value.heldInCopy).length,
      ms: (yield* Clock.currentTimeMillis) - startedAt,
    } satisfies ClaimsReleased
    yield* Effect.logInfo(
      "This computer stopped the running turns and released the claims another computer could take before going away.",
      { code: "claims_released_before_away", reason: input.reason, ...result },
    )
    return result
  })

export const comeBackAfterAway = Effect.gen(function* () {
  yield* backFromAway
  const holders = yield* Effect.serviceOption(TaskHolders)
  if (Option.isSome(holders)) yield* holders.value.comeBack
  const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
  const resume = Option.isSome(scheduler)
    ? scheduler.value.resumeAfterAway()
    : Effect.succeed(0)
  const resumed = Option.isSome(holders)
    ? yield* holders.value.awaySerially(resume)
    : yield* resume
  yield* Effect.logInfo(
    "This computer is back and carries on the turns it stopped before going away.",
    { code: "claims_back_after_away", resumed },
  )
  return { resumed }
})
