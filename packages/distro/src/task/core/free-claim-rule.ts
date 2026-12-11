import type { LeadOwner } from "@outer/gate/contracts/lead"
import { Cause, Effect, Option } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerAway } from "#outer/lead/computer-away"
import { LeadConnections } from "#outer/lead/lead-connections"
import { type FreeClaim, TaskHolders } from "#outer/lead/task-holders"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { stoppedForAway } from "#outer/task/core/away-stop"
import { rankHere, waitBehindOthers } from "#outer/task/core/claim-rank"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { nextAttemptQueued } from "#outer/execution-core/rows"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { leadSpaceRulesKey } from "@outer/gate/contracts/lead"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { eq } from "drizzle-orm"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"

const NOW: FreeClaim = { kind: "now" }
const LET_GO_RECORDS_MS = 10_000
const LET_GO_TRIES = 5
const LET_GO_RETRY_MS = 6_000
const CARRY_ON_TRIES = 3
const WAKE_POLL_MS = 250
const WAKE_WAIT_MOST_MS = 120_000

const freeClaimOf = (
  owner: LeadOwner,
  of: { readonly taskId: string } | { readonly spaceId: string },
) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (
      (yield* connections.leads(owner)) &&
      !(yield* connections.present(owner)).some(
        (present) => present.computer !== here,
      )
    )
      return NOW
    const known =
      "spaceId" in of
        ? of.spaceId
        : ((yield* readTaskSpaceId({ taskId: of.taskId }))?.spaceId ??
          undefined)
    if (known === undefined) return NOW
    const ranked = yield* rankHere({ owner, spaceId: known })
    if (ranked.rank === 0) return NOW
    const away = yield* Effect.serviceOption(ComputerAway)
    const status =
      Option.isSome(away) && owner.kind === "context_identity"
        ? yield* away.value.judged(ranked.first, owner.contextIdentityId)
        : undefined
    return {
      kind: "after",
      ms: ranked.waitMs,
      first: status?.heard && status.ready ? ranked.first : null,
    } satisfies FreeClaim
  })

const behindOthers = (owner: LeadOwner) =>
  waitBehindOthers(owner).pipe(
    Effect.map(
      ({ others, waitMs }): FreeClaim =>
        others === 0 ? NOW : { kind: "after", ms: waitMs, first: null },
    ),
  )

export const installFreeClaimRule = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const holders = yield* TaskHolders
  const scheduler = yield* AttemptSchedulerService
  const context =
    yield* Effect.context<
      Effect.Services<
        ReturnType<typeof freeClaimOf> | ReturnType<typeof behindOthers>
      >
    >()
  yield* holders.ruleFreeClaims((owner, of) =>
    freeClaimOf(owner, of).pipe(
      Effect.catch(() => behindOthers(owner)),
      Effect.provide(context),
      Effect.orElseSucceed(() => NOW),
    ),
  )
  const starting =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof scheduler.release>>
    >()
  const spaces = yield* SpaceRepository
  const queries = yield* TaskQueryService
  const commands = yield* TaskCommandService
  yield* holders.leaseWith((taskId, effect) =>
    commands.withTaskPermit(taskId, effect),
  )
  const awayTurnLeft = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* queries.getTask(taskId)
      if (Option.isNone(task)) return false
      const latest = latestOwnAttempt(task.value)
      if (latest === undefined || !stoppedForAway(latest)) return false
      return !(yield* nextAttemptQueued(taskId).pipe(Effect.provide(context)))
    }).pipe(Effect.orElseSucceed(() => false))
  const startSetup = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* queries.getTask(taskId)
      const place = yield* readTaskSpaceId({ taskId })
      const rules =
        place === undefined
          ? undefined
          : yield* (yield* SqliteGatewayDatabase).db
              .select({ version: outerLeadObjects.version })
              .from(outerLeadObjects)
              .where(eq(outerLeadObjects.key, leadSpaceRulesKey(place.spaceId)))
              .get()
      return JSON.stringify([
        Option.isSome(task) ? task.value.updatedAt : null,
        rules?.version ?? null,
      ])
    }).pipe(
      Effect.provide(context),
      Effect.orElseSucceed(() => ""),
    )
  const letGo = (
    taskId: string,
    stillNeeded: Effect.Effect<boolean>,
    why: "away" | "start",
  ) =>
    Effect.gen(function* () {
      const place = yield* readTaskSpaceId({ taskId })
      if (place === undefined) return
      const owner = yield* spaces.loadSpaceOwner(place.spaceId)
      let released: string = "claimed_since"
      for (let tried = 0; tried < LET_GO_TRIES; tried += 1) {
        if (tried > 0) {
          yield* Effect.sleep(LET_GO_RETRY_MS)
          if (!(yield* stillNeeded)) return
        }
        released = yield* holders
          .release({
            owner,
            taskId,
            quietSince: Number.POSITIVE_INFINITY,
            recordsWithinMs: LET_GO_RECORDS_MS,
          })
          .pipe(Effect.orElseSucceed(() => "claimed_since" as const))
        if (released === "released") {
          yield* holders.noteStartRefused(
            taskId,
            why === "start"
              ? { kind: "start", setup: startSetup(taskId) }
              : { kind: "away" },
          )
          return
        }
        if (released === "not_held") return
      }
      if (!(yield* stillNeeded)) return
      if (why === "start") {
        yield* Effect.logWarning(
          "A Task this computer could not start could not be let go either, so it stays held here; this computer starts it at its next change.",
          {
            code: "task_start_let_go_failed",
            taskId,
            released,
            tries: LET_GO_TRIES,
          },
        )
        return
      }
      const gaveUp = yield* scheduler.carryOnNoMore(taskId)
      yield* Effect.logWarning(
        "A turn stopped while its computer was away could not be carried on here, and its Task could not be let go, so this computer stops the turn there; the Task says so, and its next message starts it again.",
        {
          code: "task_carry_given_up",
          taskId,
          released,
          tries: LET_GO_TRIES,
          gaveUp,
        },
      )
    }).pipe(Effect.provide(context), Effect.ignore)
  const carryFailures = new Map<string, number>()
  const checking = new Set<string>()
  const stranded = (taskId: string) =>
    Effect.gen(function* () {
      if (checking.has(taskId)) return
      checking.add(taskId)
      yield* Effect.gen(function* () {
        for (let waited = 0; yield* scheduler.wakingAfterAway(taskId); ) {
          if (waited >= WAKE_WAIT_MOST_MS) return
          yield* Effect.sleep(WAKE_POLL_MS)
          waited += WAKE_POLL_MS
        }
        if (!(yield* awayTurnLeft(taskId))) {
          carryFailures.delete(taskId)
          return
        }
        const failures = (carryFailures.get(taskId) ?? 0) + 1
        if (failures >= CARRY_ON_TRIES) {
          carryFailures.delete(taskId)
          const gaveUp = yield* scheduler.carryOnNoMore(taskId)
          yield* Effect.logWarning(
            "A turn stopped while its computer was away could not be carried on here, again, so this computer stops it there; the Task says so, and its next message starts it again.",
            { code: "task_carry_given_up", taskId, failures, gaveUp },
          )
          return
        }
        carryFailures.set(taskId, failures)
        yield* Effect.logWarning(
          "A turn stopped while its computer was away could not be carried on here, so this computer lets its Task go for the computer that ran it or one ranked after this one.",
          { code: "task_carry_refused_here", taskId, failures },
        )
        yield* letGo(taskId, awayTurnLeft(taskId), "away")
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            checking.delete(taskId)
          }),
        ),
      )
    })
  yield* holders.whenStranded(stranded)
  yield* holders.whenStartable((taskId) =>
    scheduler.release({ taskIds: [taskId] }).pipe(
      Effect.provide(starting),
      Effect.andThen(holders.startTookHere(taskId)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "A Task this computer took up could not be started here, so this computer lets it go for a computer ranked after it.",
              {
                code: "task_start_refused_here",
                taskId,
                cause: Cause.pretty(cause),
              },
            ).pipe(
              Effect.andThen(letGo(taskId, Effect.succeed(true), "start")),
            ),
      ),
    ),
  )
  yield* holders.whenTakenFree((_owner, taskId) =>
    scheduler
      .cutOffLeftBehind(taskId)
      .pipe(
        Effect.andThen(scheduler.resumeAfterAway([taskId])),
        Effect.andThen(Effect.forkIn(stranded(taskId), scope)),
        Effect.asVoid,
      ),
  )
})
