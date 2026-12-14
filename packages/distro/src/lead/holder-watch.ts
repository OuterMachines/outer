import { installAgentChildPlacement } from "#outer/task/core/agent-child-placement"
import { activeAgentChildren } from "#outer/execution-host/agent-child-capacity"
import {
  pendingJobKeys,
  pendingTaskJob,
  taskHasJobs,
} from "#outer/execution-host/declared-job-store"
import { automaticChild } from "#outer/task/core/agent-child"
import {
  LEAD_CONNECTION_KEY_PREFIX,
  LEAD_HOLDER_GRACE_MS,
  LeadConnectionStatementSchema,
  LeadTaskHolderSchema,
  leadConnectionKey,
  leadTaskHolderKey,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, inArray, like, lt, sql } from "drizzle-orm"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Option,
  PubSub,
  Result,
  Schema,
  Stream,
} from "effect"
import { LEAD_MAX_READ_KEYS } from "@outer/gate/contracts/lead-verbs"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import { leadFeedMoved } from "#outer/lead/lead-feed-moved"
import {
  intakeLookedThrough,
  intakeLooksThrough,
} from "#outer/lead/lead-intake-signals"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { LeadReplica } from "#outer/lead/lead-replica"
import { pullTaskOnDemand } from "#outer/lead/lead-sync-signals"
import { taskRecordLeftUntaken } from "#outer/lead/task-records-untaken"
import { taskTakenThrough } from "#outer/lead/task-heads"
import { taskBasisAt } from "#outer/lead/lead-task-head"
import { TaskHolders } from "#outer/lead/task-holders"
import { unnamedByRootGraph } from "#outer/roots/graph-revision-row"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { spaceRulesDerived } from "#outer/spaces/space-rules-derived"
import { SpaceRulesError } from "#outer/spaces/space-rules-read"
import { rankHere } from "#outer/task/core/claim-rank"
import { takeOverKind } from "#outer/task/core/takeover-kind"
import { addressedCommandsHub } from "#outer/task/core/addressed-command-kinds"
import {
  stopAskedFrom,
  waitsOnCommand,
  waitsOnCommandFrom,
} from "#outer/task/core/addressed-commands"
import { taskHasTurnWork, taskHasWorkNow } from "#outer/task/core/task-work"
import {
  answerKeptTurns,
  answerKeptTurnsWhenSettled,
  channelTurnWaitsFrom,
  keptTurnsOf,
} from "#outer/task/core/kept-turns"
import type { Journal } from "#outer/journal/journal"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { withSqliteReadSnapshot } from "#outer/database/sqlite-transaction"
import { lastWrittenAt } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { TaskQueryService } from "#outer/task/queries/service"

const prefixUpperBound = (prefix: string) =>
  `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`

const keyPrefixRange = (prefix: string) =>
  and(
    gte(outerLeadObjects.key, prefix),
    lt(outerLeadObjects.key, prefixUpperBound(prefix)),
  )

const FREE_RESTING_CONTROL_TABLES = [
  "outer_command_outbox",
  "outer_declared_jobs",
  "outer_task_trigger_sources",
]
import { OuterTaskRepository } from "#outer/task/persistence/repository"

const WATCH_SETTLE_MS = 250
const TAKE_OVER_TRIES = 12
const TAKE_OVER_RETRY_MS = 5_000
const TAKE_OVER_LATER_MS = 30_000
const backoffAfter = (tries: number) =>
  tries < TAKE_OVER_TRIES ? TAKE_OVER_RETRY_MS : TAKE_OVER_LATER_MS
const RERUN_AFTER_MS = 1_000
type RerunKind = "take_over" | "command" | "free"
const HOLDER_KEY_PREFIX = "task/"
const HOLDER_KEY_SUFFIX = "/holder"

const decodeHolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadTaskHolderSchema),
)
const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)

type Removal = "told" | "noted"

type JobGrace = {
  readonly revision: number
  readonly origin: string
}

export const startHolderWatch = Effect.gen(function* () {
  const watching = yield* Effect.scope
  const database = yield* SqliteGatewayDatabase
  const holders = yield* TaskHolders
  const children = yield* installAgentChildPlacement
  const scheduler = yield* AttemptSchedulerService
  const queries = yield* TaskQueryService
  const rulesStore = yield* SpaceRulesStore
  const context =
    yield* Effect.context<Effect.Services<ReturnType<typeof rankHere>>>()
  const keptTurnsServices = yield* Effect.context<Journal | TaskQueryService>()
  const clients = yield* LeadClients
  const connections = yield* LeadConnections
  const replica = yield* LeadReplica
  const moved = yield* PubSub.subscribe(yield* leadFeedMoved(database))
  const rulesDerived = yield* spaceRulesDerived(database)
  const levelled = yield* connections.levelled
  const committed = yield* Effect.serviceOption(OuterTaskRepository)
  const asked = yield* PubSub.subscribe(
    yield* addressedCommandsHub(database, "waiting"),
  )
  const forgotten = yield* PubSub.subscribe(holders.lost)
  yield* PubSub.take(forgotten).pipe(
    Effect.tap(({ taskId }) => Effect.sync(() => children.forget(taskId))),
    Effect.flatMap(({ taskId, version }) =>
      scheduler.endWorkTakenOver([taskId], version),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  const refusalEnded = yield* PubSub.subscribe(holders.startRefusalEnded)
  const presence = yield* connections.presence
  const shared = new Set(
    (yield* database.db
      .selectDistinct({ owner: outerLeadObjects.owner })
      .from(outerLeadObjects)
      .where(keyPrefixRange(LEAD_CONNECTION_KEY_PREFIX))
      .all()).map((row) => row.owner),
  )
  yield* PubSub.take(presence).pipe(
    Effect.tap((change) =>
      Effect.sync(() => shared.add(leadOwnerId(change.owner))),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  const alone = (id: string) =>
    Effect.gen(function* () {
      if (shared.has(id)) return false
      const owner = leadOwnerOfId(id)
      return Option.isSome(owner) && (yield* connections.leads(owner.value))
    })
  const endedTaskSeen = new Map<string, string>()
  const activeTakeOver = new Map<string, string>()
  const takingOver = new Set<string>()
  const reruns = new Map<
    string,
    Map<RerunKind, Effect.Effect<void, never, SqliteGatewayDatabase>>
  >()
  const loggedCause = new Map<string, Set<string>>()
  const logOnce = (taskId: string, cause: string, log: Effect.Effect<void>) =>
    Effect.suspend(() => {
      const logged = loggedCause.get(taskId) ?? new Set<string>()
      if (logged.has(cause)) return Effect.void
      loggedCause.set(taskId, logged.add(cause))
      return log
    })
  const busyWith = (
    taskId: string,
    kind: RerunKind,
    rerun: Effect.Effect<void, never, SqliteGatewayDatabase>,
  ) => {
    if (!takingOver.has(taskId)) return false
    const queued = reruns.get(taskId) ?? new Map()
    reruns.set(taskId, queued.set(kind, rerun))
    return true
  }
  const nudges = new Map<string, Deferred.Deferred<void>>()
  const sleepUnlessNudged = (taskId: string, millis: number) =>
    Effect.gen(function* () {
      const nudge = yield* Deferred.make<void>()
      nudges.set(taskId, nudge)
      return yield* Effect.raceFirst(
        Effect.sleep(millis).pipe(Effect.as(false)),
        Deferred.await(nudge).pipe(Effect.as(true)),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (nudges.get(taskId) === nudge) nudges.delete(taskId)
          }),
        ),
      )
    })
  const nudge = (taskId: string) =>
    Effect.suspend(() => {
      const waiting = nudges.get(taskId)
      return waiting === undefined
        ? Effect.void
        : Deferred.succeed(waiting, undefined).pipe(Effect.asVoid)
    })
  const heard = (owner: string, computer: string, at: string) =>
    holders.endedHeard({ owner, computer, at: Date.parse(at) })
  const doneWith = (taskId: string) =>
    Effect.suspend(() => {
      takingOver.delete(taskId)
      const waiting = reruns.get(taskId)
      reruns.delete(taskId)
      return waiting === undefined
        ? Effect.void
        : Effect.sleep(RERUN_AFTER_MS).pipe(
            Effect.andThen(
              Effect.forEach(waiting.values(), (rerun) => rerun, {
                discard: true,
              }),
            ),
            Effect.forkDetach,
            Effect.asVoid,
          )
    })
  const lostClaims = Effect.gen(function* () {
    const claims = yield* holders.heldClaims
    if (claims.length === 0) return
    const byOwner = new Map<string, Array<(typeof claims)[number]>>()
    for (const claim of claims) {
      const owner = leadOwnerId(claim.owner)
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), claim])
    }
    const lost: Array<(typeof claims)[number]> = []
    for (const [owner, held] of byOwner) {
      const rows = yield* database.db
        .select({
          key: outerLeadObjects.key,
          version: outerLeadObjects.version,
          revision: outerLeadObjects.revision,
        })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, owner),
            inArray(
              outerLeadObjects.key,
              held.map((claim) => leadTaskHolderKey(claim.taskId)),
            ),
          ),
        )
        .all()
      const holding = new Map(rows.map((row) => [row.key, row]))
      for (const claim of held) {
        const now = holding.get(leadTaskHolderKey(claim.taskId))
        if (
          now !== undefined &&
          now.version !== claim.version &&
          now.revision >= claim.revision
        )
          lost.push(claim)
      }
    }
    const taskIds: Array<string> = []
    for (const claim of lost)
      if (yield* holders.forget(claim)) taskIds.push(claim.taskId)
    if (taskIds.length === 0) return
    yield* Effect.logInfo(
      "The lead replaced this computer's claims, so their turns end here.",
      { code: "claims_taken_elsewhere", taskIds },
    )
  })
  const checkReconnectedClaims = (id: string) =>
    Effect.gen(function* () {
      const owner = leadOwnerOfId(id)
      if (Option.isNone(owner)) return
      const claims = (yield* holders.heldClaims).filter(
        (claim) => leadOwnerId(claim.owner) === id,
      )
      // Revisions on the winning feed can be smaller than the claim granted
      // by an isolated lead. Compare the signed versions across that handoff.
      for (let at = 0; at < claims.length; at += LEAD_MAX_READ_KEYS) {
        const batch = claims.slice(at, at + LEAD_MAX_READ_KEYS)
        const answer = yield* clients
          .of(owner.value)
          .read({ keys: batch.map((claim) => leadTaskHolderKey(claim.taskId)) })
        if (answer.outcome !== "read") return
        const versions = new Map(
          answer.objects.map((object) => [object.key, object.version]),
        )
        for (const claim of batch) {
          const version = versions.get(leadTaskHolderKey(claim.taskId))
          if (version !== undefined && version !== claim.version)
            yield* holders.forget(claim)
        }
      }
    })
  const takeOverTask = (
    computer: string,
    endedAt: number,
    owner: string,
    taskId: string,
    removal?: Removal,
  ): Effect.Effect<void, never, SqliteGatewayDatabase> =>
    Effect.gen(function* () {
      const seenKey = `${owner}:${computer}:${taskId}`
      const seenVal = `${removal ?? ""}:${endedAt}`
      if (endedTaskSeen.get(seenKey) === seenVal) return
      if (activeTakeOver.get(taskId) === seenVal) return
      if (
        busyWith(
          taskId,
          "take_over",
          takeOverTask(computer, endedAt, owner, taskId, removal),
        )
      )
        return
      takingOver.add(taskId)
      let handedToFork = false
      yield* Effect.gen(function* () {
        const task = yield* queries.getTask(taskId)
        if (Option.isNone(task)) return
        const place = yield* readTaskSpaceId({ taskId })
        if (place === undefined) return
        const space = yield* readSpaceIdentity(database, place.spaceId)
        if (space === undefined) return
        if (automaticChild(task.value.origin)) return
        const here = {
          spaceId: place.spaceId,
          taskId,
          computerId: yield* holders.computer,
        }
        const askedHere =
          (yield* waitsOnCommandFrom(here)) ||
          (yield* channelTurnWaitsFrom(here).pipe(
            Effect.provide(keptTurnsServices),
          ))
        const leadOwner = spaceOwnerPrincipalOf(space)
        if ((yield* connections.yielding(leadOwner)) !== null) return
        if (!askedHere && (yield* connections.aloneSinceStart(leadOwner)))
          return
        if (
          takeOverKind(task.value) !== "stays_up" &&
          !askedHere &&
          !(removal !== undefined && (yield* taskHasWorkNow(task.value)))
        ) {
          endedTaskSeen.set(seenKey, seenVal)
          return
        }
        activeTakeOver.set(taskId, seenVal)
        handedToFork = true
        yield* takeOverOne({
          taskId,
          computer,
          endedAt,
          owner,
          leadOwner,
          spaceId: place.spaceId,
          askedHere,
          removal,
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              if (activeTakeOver.get(taskId) === seenVal)
                activeTakeOver.delete(taskId)
              return doneWith(taskId)
            }),
          ),
          Effect.forkDetach,
        )
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => (handedToFork ? Effect.void : doneWith(taskId))),
        ),
      )
    }).pipe(
      Effect.catchCause((cause) =>
        logOnce(
          taskId,
          `check:${endedAt}`,
          Effect.logWarning(
            "A Task whose holder's connection ended could not be checked here; the next change checks it again.",
            { taskId, from: computer, cause },
          ),
        ),
      ),
    )
  const takeOver = (
    computer: string,
    endedAt: number,
    owner: string,
    removal?: Removal,
  ) =>
    Effect.gen(function* () {
      const rows = yield* database.db
        .select({ key: outerLeadObjects.key })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, owner),
            keyPrefixRange(HOLDER_KEY_PREFIX),
            like(
              outerLeadObjects.key,
              `${HOLDER_KEY_PREFIX}%${HOLDER_KEY_SUFFIX}`,
            ),
            eq(
              sql<string>`json_extract(${outerLeadObjects.valueJson}, '$.computer')`,
              computer,
            ),
          ),
        )
        .all()
      for (const { key } of rows)
        yield* takeOverTask(
          computer,
          endedAt,
          owner,
          key.slice(HOLDER_KEY_PREFIX.length, -HOLDER_KEY_SUFFIX.length),
          removal,
        )
    })
  const stillEndedAndHeldBy = (input: {
    readonly owner: string
    readonly taskId: string
    readonly computer: string
    readonly endedAt: number
  }) =>
    Effect.gen(function* () {
      const rows = yield* database.db
        .select({
          key: outerLeadObjects.key,
          valueJson: outerLeadObjects.valueJson,
        })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, input.owner),
            inArray(outerLeadObjects.key, [
              leadTaskHolderKey(input.taskId),
              leadConnectionKey(input.computer),
            ]),
          ),
        )
        .all()
      const holder = rows.find(
        (row) => row.key === leadTaskHolderKey(input.taskId),
      )
      const statement = rows.find(
        (row) => row.key === leadConnectionKey(input.computer),
      )
      const holding = Option.flatMap(
        Option.fromNullOr(holder?.valueJson),
        decodeHolder,
      )
      const ended = Option.flatMap(
        Option.fromNullOr(statement?.valueJson),
        decodeStatement,
      )
      return (
        Option.isSome(holding) &&
        holding.value.computer === input.computer &&
        Option.isSome(ended) &&
        ended.value.state === "ended" &&
        Date.parse(ended.value.at) === input.endedAt
      )
    })
  const rulesArriveWithin = (
    input: { readonly spaceId: string },
    waitMs: number,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const arrivals = yield* PubSub.subscribe(rulesDerived)
        const rules = yield* rulesStore
          .current(input.spaceId)
          .pipe(Effect.result)
        if (Result.isSuccess(rules)) return
        yield* PubSub.take(arrivals).pipe(
          Effect.repeat({ until: (spaceId) => spaceId === input.spaceId }),
          Effect.timeoutOption(waitMs),
        )
      }),
    )
  const takeOverOne = (input: {
    readonly taskId: string
    readonly computer: string
    readonly endedAt: number
    readonly owner: string
    readonly leadOwner: LeadOwner
    readonly spaceId: string
    readonly askedHere: boolean
    readonly removal: Removal | undefined
  }) =>
    Effect.gen(function* () {
      let rankTries = 0
      let leadSaidNo = false
      let nudged: boolean = false
      for (let tried = 0; ; tried += 1) {
        const asked =
          input.askedHere ||
          (yield* waitsOnCommandFrom({
            spaceId: input.spaceId,
            taskId: input.taskId,
            computerId: yield* holders.computer,
          }))
        const rule = yield* rulesStore
          .current(input.spaceId)
          .pipe(
            Effect.andThen(rankHere({ owner: input.leadOwner })),
            Effect.provide(context),
            Effect.result,
          )
        if (Result.isFailure(rule)) {
          const cause =
            rule.failure instanceof SpaceRulesError
              ? rule.failure.code
              : rule.failure._tag
          const missing = cause === "rules_missing"
          const waitMs = backoffAfter(rankTries)
          rankTries += 1
          yield* logOnce(
            input.taskId,
            `not_ranked:${input.endedAt}:${cause}`,
            Effect.logInfo(
              missing
                ? "A Task whose holder's connection ended cannot be taken over here until the Space's rules arrive; this computer tries again when they arrive, and while that holder stays away."
                : "A Task whose holder's connection ended could not be ranked here yet; this computer tries again while that holder stays away.",
              {
                code: "take_over_not_ranked",
                taskId: input.taskId,
                from: input.computer,
                cause,
              },
            ),
          )
          yield* missing
            ? rulesArriveWithin(input, waitMs)
            : Effect.sleep(waitMs)
          if (!(yield* stillEndedAndHeldBy(input))) return
          continue
        }
        const ranked = asked ? { ...rule.success, waitMs: 0 } : rule.success
        const heardAt = yield* holders.endedHeard({
          owner: input.owner,
          computer: input.computer,
          at: input.endedAt,
        })
        const graceLeft =
          input.removal === "told"
            ? 0
            : Math.max(
                0,
                heardAt +
                  LEAD_HOLDER_GRACE_MS -
                  (yield* Clock.currentTimeMillis),
              )
        const backoff: number =
          tried === 0 || nudged
            ? ranked.waitMs
            : leadSaidNo
              ? asked
                ? TAKE_OVER_RETRY_MS
                : LEAD_HOLDER_GRACE_MS
              : tried < TAKE_OVER_TRIES
                ? TAKE_OVER_RETRY_MS
                : TAKE_OVER_LATER_MS
        nudged = yield* sleepUnlessNudged(input.taskId, graceLeft + backoff)
        if (nudged) continue
        if (!(yield* stillEndedAndHeldBy(input))) return
        const yieldingTo = yield* connections.yielding(input.leadOwner)
        if (yieldingTo !== null) {
          yield* Effect.logInfo(
            "A Task is not taken over while this computer is handing its term to another lead.",
            {
              code: "take_over_refused_yielding",
              taskId: input.taskId,
              from: input.computer,
              to: yieldingTo,
            },
          )
          return
        }
        if (!asked && (yield* connections.aloneSinceStart(input.leadOwner))) {
          yield* Effect.logInfo(
            "A computer that started offline and leads provisionally alone does not take over another computer's Task without a command asked here.",
            {
              code: "take_over_refused_provisional",
              taskId: input.taskId,
              from: input.computer,
            },
          )
          return
        }
        if ((yield* connections.linkedTo(input.leadOwner)) === input.computer) {
          yield* Effect.logInfo(
            "A Task held by the computer this one follows as its lead is not taken over, though a statement says that computer's connection ended.",
            {
              code: "take_over_refused_own_lead",
              taskId: input.taskId,
              from: input.computer,
            },
          )
          return
        }
        const claimed = yield* holders
          .claim({
            owner: input.leadOwner,
            taskId: input.taskId,
            takeOver: true,
          })
          .pipe(Effect.exit)
        if (claimed._tag === "Failure") {
          leadSaidNo = Option.exists(
            Cause.findErrorOption(claimed.cause),
            (error) => error.code === "held_elsewhere",
          )
          if (tried < TAKE_OVER_TRIES)
            yield* Effect.logInfo(
              tried === TAKE_OVER_TRIES - 1 && !leadSaidNo
                ? "A Task whose holder's connection ended was not taken over here yet; this computer tries again every 30 s while that holder stays away."
                : "A Task whose holder's connection ended was not taken over here yet; this computer tries again while that holder stays away.",
              { taskId: input.taskId, from: input.computer, tried, leadSaidNo },
            )
          continue
        }
        loggedCause.delete(input.taskId)
        const unwoken = yield* stopAskedFrom({
          spaceId: input.spaceId,
          taskId: input.taskId,
          computerId: yield* holders.computer,
        })
        const startHere = Effect.suspend(() =>
          unwoken || !holders.holdsHere(input.taskId)
            ? Effect.void
            : holders.startHere(input.taskId),
        )
        yield* scheduler
          .cutOffTakenOver({
            taskId: input.taskId,
            from: input.computer,
            ...(unwoken ? { unwoken: true as const } : {}),
          })
          .pipe(
            Effect.andThen(scheduler.resumeAfterAway([input.taskId])),
            Effect.andThen(startHere),
            Effect.andThen(holders.stranded(input.taskId)),
          )
        yield* Effect.forkDetach(
          answerKeptTurnsWhenSettled({
            owner: input.leadOwner,
            taskId: input.taskId,
            spaceId: input.spaceId,
          }).pipe(Effect.provide(keptTurnsServices), Effect.andThen(startHere)),
        )
        yield* Effect.logInfo(
          input.removal !== undefined
            ? "This computer took over a Task held by a computer that was removed from the person's computers, as the claiming rule names it."
            : asked
              ? "This computer took over a Task whose holder's connection to the lead ended, to apply a command a person asked here."
              : "This computer took over a Task that must stay up, whose holder's connection to the lead ended.",
          {
            code: "task_taken_over",
            taskId: input.taskId,
            from: input.computer,
            rank: ranked.rank,
            askedHere: asked,
            removed: input.removal !== undefined,
            ...(input.removal === undefined ? {} : { removal: input.removal }),
          },
        )
        return
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "A Task whose holder's connection ended could not be taken over here.",
          { taskId: input.taskId, from: input.computer, cause },
        ),
      ),
    )
  const takeOverForCommand = (taskId: string) =>
    Effect.gen(function* () {
      yield* nudge(taskId)
      if (busyWith(taskId, "command", takeOverForCommand(taskId))) return
      takingOver.add(taskId)
      let handedToFork = false
      yield* Effect.gen(function* () {
        const rows = yield* database.db
          .select({
            owner: outerLeadObjects.owner,
            valueJson: outerLeadObjects.valueJson,
          })
          .from(outerLeadObjects)
          .where(eq(outerLeadObjects.key, leadTaskHolderKey(taskId)))
          .all()
        for (const row of rows) {
          const holding = decodeHolder(row.valueJson)
          if (
            Option.isNone(holding) ||
            holding.value.computer === (yield* holders.computer)
          )
            continue
          const statement = yield* database.db
            .select({ valueJson: outerLeadObjects.valueJson })
            .from(outerLeadObjects)
            .where(
              and(
                eq(outerLeadObjects.owner, row.owner),
                eq(
                  outerLeadObjects.key,
                  leadConnectionKey(holding.value.computer),
                ),
              ),
            )
            .get()
          const ended = Option.flatMap(
            Option.fromUndefinedOr(statement?.valueJson),
            decodeStatement,
          )
          if (Option.isNone(ended) || ended.value.state !== "ended") continue
          yield* heard(row.owner, holding.value.computer, ended.value.at)
          const place = yield* readTaskSpaceId({ taskId })
          if (place === undefined) return
          const space = yield* readSpaceIdentity(database, place.spaceId)
          if (space === undefined) return
          const endedAt = Date.parse(ended.value.at)
          const seenVal = `${ended.value.removal ?? ""}:${endedAt}`
          activeTakeOver.set(taskId, seenVal)
          handedToFork = true
          yield* takeOverOne({
            taskId,
            computer: holding.value.computer,
            endedAt,
            owner: row.owner,
            leadOwner: spaceOwnerPrincipalOf(space),
            spaceId: place.spaceId,
            askedHere: true,
            removal: ended.value.removal,
          }).pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                if (activeTakeOver.get(taskId) === seenVal)
                  activeTakeOver.delete(taskId)
                return doneWith(taskId)
              }),
            ),
            Effect.forkDetach,
          )
          return
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => (handedToFork ? Effect.void : doneWith(taskId))),
        ),
      )
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Whether a Task a person asked something of here has a holder that went away could not be read; the next change of its holder reads it again.",
          { taskId, cause },
        ),
      ),
    )
  yield* PubSub.take(asked).pipe(
    Effect.flatMap(takeOverForCommand),
    Effect.forever,
    Effect.forkScoped,
  )
  const writeClock = writeClockOf(database)
  const freeSeen = new Map<string, number>()
  const freeRestingSeen = new Map<
    string,
    { readonly revision: number; readonly controlClock: number }
  >()
  const awaitingIntake = new Set<string>()
  const pulledBeforeClaim = new Set<string>()
  const pullingBeforeClaim = new Set<string>()
  const readyToClaim = (input: {
    readonly owner: LeadOwner
    readonly taskId: string
    readonly spaceId: string
    readonly revision: number
  }) =>
    Effect.gen(function* () {
      const { owner, taskId, spaceId, revision } = input
      const view = yield* connections.view(owner)
      if (
        view.state !== "leading" &&
        !(view.state === "following" && view.caughtUp)
      )
        return false
      if ((yield* connections.yielding(owner)) !== null) return false
      const id = leadOwnerId(owner)
      if (!(yield* intakeLookedThrough(database, id, revision))) {
        if (!awaitingIntake.has(taskId)) {
          awaitingIntake.add(taskId)
          yield* intakeLooksThrough(database, id, revision).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                awaitingIntake.delete(taskId)
              }),
            ),
            Effect.andThen(freeOne(taskId)),
            Effect.forkIn(watching),
          )
        }
        return false
      }
      const backfill = yield* replica
        .backfillOf(owner)
        .pipe(Effect.orElseSucceed(() => Option.none()))
      if (Option.isSome(backfill) && backfill.value.state === "running") {
        const pulledKey = `${id}\u0000${backfill.value.cutRevision}\u0000${taskId}`
        if (!pulledBeforeClaim.has(pulledKey)) {
          if (!pullingBeforeClaim.has(pulledKey)) {
            pullingBeforeClaim.add(pulledKey)
            yield* pullTaskOnDemand(database, id, taskId).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  pullingBeforeClaim.delete(pulledKey)
                }),
              ),
              Effect.flatMap((pulled) =>
                pulled.whole
                  ? Effect.sync(() => {
                      pulledBeforeClaim.add(pulledKey)
                    }).pipe(Effect.andThen(freeOne(taskId)))
                  : Effect.void,
              ),
              Effect.forkIn(watching),
            )
          }
          return false
        }
      }
      if (yield* taskRecordLeftUntaken(database, id, taskId)) return false
      const ranked = yield* rulesStore
        .current(spaceId)
        .pipe(
          Effect.andThen(rankHere({ owner })),
          Effect.provide(context),
          Effect.result,
        )
      return Result.isSuccess(ranked)
    })
  const freeWork = (owner: string) =>
    Effect.gen(function* () {
      const rows = yield* database.db
        .select({
          key: outerLeadObjects.key,
          valueJson: outerLeadObjects.valueJson,
          revision: outerLeadObjects.revision,
        })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, owner),
            keyPrefixRange(HOLDER_KEY_PREFIX),
            like(
              outerLeadObjects.key,
              `${HOLDER_KEY_PREFIX}%${HOLDER_KEY_SUFFIX}`,
            ),
            eq(outerLeadObjects.valueJson, "null"),
          ),
        )
        .all()
      const controlClock = lastWrittenAt(
        writeClock,
        FREE_RESTING_CONTROL_TABLES,
      )
      for (const row of rows) {
        if (freeSeen.get(row.key) === row.revision) continue
        const resting = freeRestingSeen.get(row.key)
        if (
          resting !== undefined &&
          resting.revision === row.revision &&
          resting.controlClock === controlClock
        )
          continue
        yield* claimFree(row.key, row.revision)
      }
    })
  const appliedBasisOf = (ownerId: string, taskId: string) =>
    Effect.gen(function* () {
      const takenThrough = yield* taskTakenThrough(database, ownerId, taskId)
      return takenThrough === null
        ? null
        : yield* taskBasisAt(database, ownerId, taskId, takenThrough)
    })
  const freeWorkSeen = (taskId: string) =>
    withSqliteReadSnapshot(
      Effect.gen(function* () {
        const task = yield* queries.getTask(taskId)
        if (Option.isNone(task)) return undefined
        const turn =
          (yield* taskHasTurnWork(task.value).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )) ||
          (yield* waitsOnCommand(taskId)) ||
          (yield* keptTurnsOf(taskId).pipe(Effect.provide(keptTurnsServices)))
            .length > 0
        const job =
          !turn && task.value.attempts.length > 0
            ? yield* pendingTaskJob(taskId)
            : undefined
        if (!turn && !job)
          return {
            work: false,
            terminal: task.value.settlement?.lifecycle === "terminal",
          } as const
        const child = automaticChild(task.value.origin) ? task.value : undefined
        if (child && child.attempts.length > 0) return undefined
        if ((yield* unnamedByRootGraph(database, taskId)) !== undefined)
          return undefined
        const place = yield* readTaskSpaceId({ taskId })
        if (place === undefined) return undefined
        const space = yield* readSpaceIdentity(database, place.spaceId)
        if (space === undefined) return undefined
        const owner = spaceOwnerPrincipalOf(space)
        const basis = yield* appliedBasisOf(leadOwnerId(owner), taskId)
        return {
          work: true,
          jobOrigin:
            job?.stopAt === null &&
            task.value.settlement?.lifecycle !== "terminal"
              ? job.origin
              : undefined,
          owner,
          spaceId: place.spaceId,
          basis,
          child,
        } as const
      }),
      database,
    )
  const pendingChildren = new Set<string>()
  const pendingJobs = new Set<string>()
  const retryFree = (taskId: string, grace?: JobGrace) =>
    Effect.gen(function* () {
      const pending = grace ? pendingJobs : pendingChildren
      if (pending.has(taskId)) return
      pending.add(taskId)
      yield* Effect.sleep(grace ? LEAD_HOLDER_GRACE_MS : 1200).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            pending.delete(taskId)
          }),
        ),
        Effect.andThen(freeOne(taskId, grace)),
        Effect.forkIn(watching),
      )
    })
  const claimFree = (key: string, revision: number, grace?: JobGrace) =>
    Effect.gen(function* () {
      const taskId = key.slice(
        HOLDER_KEY_PREFIX.length,
        -HOLDER_KEY_SUFFIX.length,
      )
      if (
        busyWith(taskId, "free", freeOne(taskId, grace)) ||
        holders.startRefused(taskId)
      )
        return
      takingOver.add(taskId)
      let handedToFork = false
      yield* evaluateFree(key, taskId, revision, grace, () => {
        handedToFork = true
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => (handedToFork ? Effect.void : doneWith(taskId))),
        ),
      )
    })
  const evaluateFree = (
    key: string,
    taskId: string,
    revision: number,
    grace: JobGrace | undefined,
    handToFork: () => void,
  ) =>
    Effect.gen(function* () {
      const seen = yield* freeWorkSeen(taskId)
      if (seen === undefined) return
      if (!seen.work) {
        if (seen.terminal) {
          children.forget(taskId)
          freeSeen.set(key, revision)
        } else
          freeRestingSeen.set(key, {
            revision,
            controlClock: lastWrittenAt(
              writeClock,
              FREE_RESTING_CONTROL_TABLES,
            ),
          })
        return
      }
      if (seen.child) yield* retryFree(taskId)
      if (
        !(yield* readyToClaim({
          owner: seen.owner,
          taskId,
          spaceId: seen.spaceId,
          revision,
        }))
      )
        return
      const decided = yield* freeWorkSeen(taskId)
      if (decided === undefined) return
      if (!decided.work) {
        if (decided.terminal) {
          children.forget(taskId)
          freeSeen.set(key, revision)
        } else
          freeRestingSeen.set(key, {
            revision,
            controlClock: lastWrittenAt(
              writeClock,
              FREE_RESTING_CONTROL_TABLES,
            ),
          })
        return
      }
      const { owner, spaceId, basis, jobOrigin } = decided
      if (
        jobOrigin !== undefined &&
        jobOrigin !== (yield* holders.computer) &&
        (grace?.origin !== jobOrigin || grace.revision !== revision)
      ) {
        yield* retryFree(taskId, { origin: jobOrigin, revision })
        return
      }
      if (basis === null) {
        const pulled = yield* pullTaskOnDemand(
          database,
          leadOwnerId(owner),
          taskId,
        )
        if (pulled.inserted) busyWith(taskId, "free", freeOne(taskId))
        return
      }
      const take = holders.claim({
        owner,
        taskId,
        basis,
        ...(decided.child ? { atOnce: true } : {}),
      })
      const attempt = decided.child
        ? children.claim(decided.child, take)
        : take.pipe(Effect.as(true))
      handToFork()
      yield* attempt.pipe(
        Effect.flatMap((acquired) =>
          Effect.gen(function* () {
            if (!acquired) return
            freeSeen.set(key, revision)
            yield* scheduler.resumeAfterAway([taskId])
            yield* holders.startHere(taskId)
            yield* answerKeptTurns({ owner, taskId, spaceId }).pipe(
              Effect.provide(keptTurnsServices),
            )
            yield* Effect.logInfo(
              "This computer claimed a Task with work that nobody held, as the claiming rule names it.",
              { code: "free_work_claimed", taskId },
            )
          }),
        ),
        Effect.catchCause(() =>
          appliedBasisOf(leadOwnerId(owner), taskId).pipe(
            Effect.flatMap((applied) =>
              Effect.sync(() => {
                if (
                  applied !== null &&
                  (applied.revision !== basis.revision ||
                    applied.chain !== basis.chain)
                )
                  busyWith(taskId, "free", freeOne(taskId))
              }),
            ),
            Effect.catchCause(() => Effect.void),
          ),
        ),
        Effect.ensuring(doneWith(taskId)),
        Effect.forkDetach,
      )
    })
  const freeOne = (
    taskId: string,
    grace?: JobGrace,
  ): Effect.Effect<void, never, SqliteGatewayDatabase> =>
    Effect.gen(function* () {
      if (holders.holdsHere(taskId)) return
      const needsLocalHolder = Effect.gen(function* () {
        const task = yield* queries.getTaskRecord(taskId)
        return (
          Option.isSome(task) &&
          (automaticChild(task.value.origin) || (yield* taskHasJobs(taskId)))
        )
      })
      if (shared.size === 0 && !(yield* needsLocalHolder)) return
      const key = leadTaskHolderKey(taskId)
      freeSeen.delete(key)
      freeRestingSeen.delete(key)
      const rows = yield* database.db
        .select({
          owner: outerLeadObjects.owner,
          valueJson: outerLeadObjects.valueJson,
          revision: outerLeadObjects.revision,
        })
        .from(outerLeadObjects)
        .where(eq(outerLeadObjects.key, key))
        .all()
      if (rows.length === 0) {
        const place = yield* readTaskSpaceId({ taskId })
        if (place === undefined) return
        const space = yield* readSpaceIdentity(database, place.spaceId)
        if (space === undefined) return
        if (
          (yield* alone(leadOwnerId(spaceOwnerPrincipalOf(space)))) &&
          !(yield* needsLocalHolder)
        )
          return
        yield* claimFree(key, 0, grace)
        return
      }
      for (const row of rows) {
        if (
          row.valueJson !== "null" ||
          ((yield* alone(row.owner)) && !(yield* needsLocalHolder))
        )
          continue
        yield* claimFree(key, row.revision, grace)
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logDebug(
          "A Task that changed could not be checked for work that nobody holds; the next change checks it again.",
          { taskId, cause },
        ),
      ),
    )
  const endedConnections = (owner: string) =>
    Effect.gen(function* () {
      const leadOwner = leadOwnerOfId(owner)
      if (
        Option.isSome(leadOwner) &&
        ((yield* connections.yielding(leadOwner.value)) !== null ||
          (yield* connections.aloneSinceStart(leadOwner.value)))
      )
        return
      const rows = yield* database.db
        .select({ valueJson: outerLeadObjects.valueJson })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, owner),
            keyPrefixRange(LEAD_CONNECTION_KEY_PREFIX),
          ),
        )
        .all()
      for (const row of rows) {
        const statement = decodeStatement(row.valueJson)
        if (
          Option.isNone(statement) ||
          statement.value.state !== "ended" ||
          statement.value.removal !== undefined
        )
          continue
        yield* heard(owner, statement.value.computer, statement.value.at)
        yield* takeOver(
          statement.value.computer,
          Date.parse(statement.value.at),
          owner,
        )
      }
    })
  const removedWork = (owner: string) =>
    Effect.gen(function* () {
      const leadOwner = leadOwnerOfId(owner)
      if (
        Option.isNone(leadOwner) ||
        !(yield* connections.isLevel(leadOwner.value))
      )
        return
      const rows = yield* database.db
        .select({ valueJson: outerLeadObjects.valueJson })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, owner),
            keyPrefixRange(LEAD_CONNECTION_KEY_PREFIX),
          ),
        )
        .all()
      for (const row of rows) {
        const statement = decodeStatement(row.valueJson)
        if (
          Option.isNone(statement) ||
          statement.value.state !== "ended" ||
          statement.value.removal === undefined
        )
          continue
        yield* heard(owner, statement.value.computer, statement.value.at)
        yield* takeOver(
          statement.value.computer,
          Date.parse(statement.value.at),
          owner,
          statement.value.removal,
        )
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The Tasks held by computers removed from the person's computers could not be read; the next change reads them again.",
          { cause },
        ),
      ),
    )
  yield* activeAgentChildren(database).pipe(
    Effect.flatMap((tasks) =>
      Effect.forEach(tasks, ({ taskId }) => freeOne(taskId), { discard: true }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning(
        "Child Tasks waiting for capacity could not be read at startup.",
        { cause },
      ),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* pendingJobKeys({}).pipe(
    Effect.flatMap((jobs) =>
      Effect.forEach(
        new Set(jobs.map((job) => job.taskId)),
        (taskId) => freeOne(taskId),
        { discard: true },
      ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning(
        "Tasks with unfinished commands could not be read at startup.",
        { cause },
      ),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* Effect.forEach(shared, (owner) => freeWork(owner), {
    discard: true,
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The Tasks with work that nobody held at start could not be read; the next change reads them again.",
        { cause },
      ),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* PubSub.take(levelled).pipe(
    Effect.flatMap((owner) =>
      Effect.gen(function* () {
        shared.add(owner)
        yield* checkReconnectedClaims(owner).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The lead could not be read to confirm the claims held through this reconnect.",
              { owner, cause },
            ),
          ),
        )
        yield* holders.awaySerially(scheduler.resumeAfterAway())
        freeSeen.clear()
        freeRestingSeen.clear()
        for (const seen of endedTaskSeen.keys())
          if (seen.startsWith(`${owner}:`)) endedTaskSeen.delete(seen)
        yield* removedWork(owner)
        if (!(yield* alone(owner))) {
          yield* endedConnections(owner)
          yield* freeWork(owner)
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The turns stopped here and the Tasks with work that nobody holds could not be taken up once this computer was level with its lead; the next change tries again.",
            { cause },
          ),
        ),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(refusalEnded).pipe(
    Effect.flatMap(freeOne),
    Effect.forever,
    Effect.forkScoped,
  )
  const rulesArrived = yield* PubSub.subscribe(rulesDerived)
  yield* PubSub.take(rulesArrived).pipe(
    Effect.flatMap(() =>
      Effect.gen(function* () {
        freeSeen.clear()
        freeRestingSeen.clear()
        yield* Effect.forEach(
          [...shared],
          (owner) =>
            Effect.gen(function* () {
              if (!(yield* alone(owner))) yield* freeWork(owner)
            }),
          { discard: true },
        )
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The Tasks with work that nobody holds could not be looked at again once a Space's rules arrived; the next change looks again.",
        { cause },
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  if (Option.isSome(committed))
    yield* committed.value.committed.pipe(
      Stream.runForEach((taskId) =>
        Effect.gen(function* () {
          if (holders.holdsHere(taskId)) {
            const current = yield* queries
              .getTaskRecord(taskId)
              .pipe(Effect.orElseSucceed(() => Option.none()))
            if (
              Option.isSome(current) &&
              current.value.settlement?.lifecycle === "terminal"
            )
              children.forget(taskId)
            return
          }
          yield* freeOne(taskId)
        }),
      ),
      Effect.forkScoped,
    )
  yield* PubSub.take(moved).pipe(
    Effect.flatMap((owner) =>
      Effect.gen(function* () {
        yield* Effect.sleep(WATCH_SETTLE_MS)
        yield* lostClaims
        yield* removedWork(owner)
        if (yield* alone(owner)) return
        yield* endedConnections(owner)
        yield* freeWork(owner)
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Who holds this computer's Tasks could not be checked against the lead; the next change checks again.",
            { cause },
          ),
        ),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
})
