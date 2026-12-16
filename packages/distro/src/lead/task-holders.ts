import { activeOfflineBirth } from "#outer/lead/offline-task"
import {
  gatewayIsStopping,
  GATEWAY_STOPPING_MESSAGE,
} from "#outer/runtime/gateway-started"
import {
  LEAD_HOLDER_GRACE_MS,
  LEAD_WRITE_SCHEMA,
  LeadConnectionStatementSchema,
  LeadTaskHolderSchema,
  leadConnectionKey,
  type LeadClaimBasis,
  type LeadConnectionStatement,
  leadOwnerId,
  leadTaskHolderKey,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull, like, ne, sql } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Layer,
  Option,
  PubSub,
  Result,
  Schedule,
  Schema,
  Semaphore,
} from "effect"
import {
  afterSqliteTransactionCommit,
  afterSqliteTransactionRollback,
  SqliteTransactionContext,
  outsideSqliteTransactionEnded,
  withSqliteReadSnapshot,
  SqliteTransactionRetryOutside,
  sqliteTransactionFirstFailed,
  sqliteTransactionOpenOn,
} from "#outer/database/sqlite-transaction"
import { taskBasisAt } from "#outer/lead/lead-task-head"
import { explainTaskGap, taskTakenThrough } from "#outer/lead/task-heads"
import { pullTaskOnDemand } from "#outer/lead/lead-sync-signals"
import {
  LeadClients,
  LeadOutcomeUnknown,
  LeadSigner,
} from "#outer/lead/lead-client"
import { LeadMembers } from "#outer/lead/lead-members"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { outerRecords, recordIsPending } from "#outer/lead/records-schema"
import { executionAttempts } from "#outer/execution-core/schema"

const RECORDS_SENT_POLL_MS = 50
const RECORDS_FIRST_MS = 10_000
const START_REFUSED_HOLD_MS = 30_000
const START_REFUSED_HOLD_MOST_MS = 60 * 60_000
const CLAIM_TRIES = 3
const CLAIM_CATCHUP_WINDOW_MS = 30_000
const RELEASE_WRITE_WAIT_MS = 2_000
const AWAY_LONGEST_MS = 60_000
const HOLDER_KEY_PREFIX = "task/"
const HOLDER_KEY_SUFFIX = "/holder"

const decodeHolder = Schema.decodeUnknownOption(LeadTaskHolderSchema)
const decodeCopiedHolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadTaskHolderSchema),
)
const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)

export class TaskHolderError extends Data.TaggedError("TaskHolderError")<{
  readonly code: "held_elsewhere" | "unavailable"
  readonly message: string
  readonly holder?: string
  readonly unreached?: true
  readonly cause?: unknown
}> {}

export type TaskHolder = {
  readonly computer: string
  readonly version: string
}

type TaskLease = <A, E>(
  taskId: string,
  effect: Effect.Effect<A, E>,
) => Effect.Effect<A, E>
type TaskRelease = "released" | "claimed_since" | "not_held"

type TaskClaimAt = {
  readonly computer: string | null
  readonly revision: number
}

export type FreeClaim =
  | { readonly kind: "now" }
  | {
      readonly kind: "after"
      readonly ms: number
      readonly first: string | null
    }

type FreeClaimRule = (
  owner: LeadOwner,
  of: { readonly taskId: string } | { readonly spaceId: string },
) => Effect.Effect<FreeClaim>

type HeldTask = {
  readonly owner: LeadOwner
  readonly taskId: string
}

type TakenFree = (owner: LeadOwner, taskId: string) => Effect.Effect<void>

type TakenStart = (taskId: string) => Effect.Effect<void>

type StrandedCheck = (taskId: string) => Effect.Effect<void>

type LetGoHold =
  | { readonly kind: "away" }
  | { readonly kind: "start"; readonly setup: Effect.Effect<string> }

type TaskHoldersApi = {
  readonly computer: Effect.Effect<string, TaskHolderError>
  readonly claim: (
    input: HeldTask & {
      readonly takeOver?: boolean
      readonly atOnce?: boolean
      readonly basis?: LeadClaimBasis
    },
  ) => Effect.Effect<string, TaskHolderError>
  readonly heldClaims: Effect.Effect<
    ReadonlyArray<
      HeldTask & { readonly version: string; readonly revision: number }
    >
  >
  readonly holder: (
    input: HeldTask,
  ) => Effect.Effect<Option.Option<TaskHolder>, TaskHolderError>
  readonly claimAt: (
    input: HeldTask,
  ) => Effect.Effect<TaskClaimAt, TaskHolderError>
  readonly forget: (
    input: HeldTask & { readonly version: string },
  ) => Effect.Effect<boolean>
  readonly release: (
    input: HeldTask & {
      readonly quietSince: number
      readonly recordsWithinMs?: number
    },
  ) => Effect.Effect<TaskRelease, TaskHolderError>
  readonly holdsHere: (taskId: string) => boolean
  readonly ruleFreeClaims: (rule: FreeClaimRule) => Effect.Effect<void>
  readonly whenTakenFree: (taken: TakenFree) => Effect.Effect<void>
  readonly copyReached: (input: HeldTask) => Effect.Effect<boolean>
  readonly freeClaimIn: (input: {
    readonly owner: LeadOwner
    readonly spaceId: string
  }) => Effect.Effect<FreeClaim>
  readonly canActOnBirth: (input: HeldTask) => Effect.Effect<boolean>
  readonly bornHere: (taskId: string) => Effect.Effect<boolean>
  readonly bear: (
    owner: LeadOwner,
    taskId: string,
    stamp: string,
  ) => Effect.Effect<void>
  readonly birthOf: (taskId: string) => Effect.Effect<string | undefined>
  readonly whenStartable: (start: TakenStart) => Effect.Effect<void>
  readonly startHere: (taskId: string) => Effect.Effect<void>
  readonly whenStranded: (check: StrandedCheck) => Effect.Effect<void>
  readonly stranded: (taskId: string) => Effect.Effect<void>
  readonly noteStartRefused: (
    taskId: string,
    hold: LetGoHold,
  ) => Effect.Effect<void>
  readonly startTookHere: (taskId: string) => Effect.Effect<void>
  readonly leaseWith: (lease: TaskLease) => Effect.Effect<void>
  readonly startRefused: (taskId: string) => boolean
  readonly runsElsewhere: (input: HeldTask) => Effect.Effect<boolean>
  readonly inUse: (input: HeldTask) => Effect.Effect<void>
  readonly holding: (
    input: HeldTask,
  ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly lost: PubSub.PubSub<{
    readonly taskId: string
    readonly version: string
  }>
  readonly claimVersionHere: (taskId: string) => string | undefined
  readonly claimed: PubSub.PubSub<string>
  readonly startRefusalEnded: PubSub.PubSub<string>
  readonly goAway: (since: number) => Effect.Effect<boolean>
  readonly comeBack: Effect.Effect<void>
  readonly awayGeneration: Effect.Effect<number>
  readonly awaySerially: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly heldInCopy: Effect.Effect<ReadonlyArray<string>, TaskHolderError>
  readonly endedHeard: (input: {
    readonly owner: string
    readonly computer: string
    readonly at: number
  }) => Effect.Effect<number>
}

export class TaskHolders extends Context.Service<TaskHolders, TaskHoldersApi>()(
  "@outer/distro/TaskHolders",
) {}

const OUTSIDE_TRANSACTION_WAIT_MS = 10_000

const cacheKey = (owner: LeadOwner, taskId: string) =>
  `${owner.kind}:${leadOwnerId(owner)}:${taskId}`

export const taskHoldersLayer = Layer.effect(
  TaskHolders,
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const members = yield* LeadMembers
    const database = yield* SqliteGatewayDatabase
    const held = new Map<
      string,
      {
        readonly task: HeldTask
        readonly version: string
        readonly revision: number
      }
    >()
    const heldTasks = new Map<string, string>()
    const keep = (task: HeldTask, version: string, revision: number) => {
      held.set(cacheKey(task.owner, task.taskId), { task, version, revision })
      heldTasks.set(task.taskId, version)
    }
    const drop = (task: HeldTask) => {
      held.delete(cacheKey(task.owner, task.taskId))
      heldTasks.delete(task.taskId)
    }
    const dropAt = (task: HeldTask, version: string) => {
      if (held.get(cacheKey(task.owner, task.taskId))?.version !== version)
        return false
      drop(task)
      return true
    }
    const asked = new Map<
      string,
      { readonly at: number; readonly seq: number }
    >()
    let askSeq = 0
    const noteAsked = (key: string, at: number) => {
      askSeq += 1
      const entry = { at, seq: askSeq }
      asked.set(key, entry)
      return entry
    }
    const claiming = new Map<string, number>()
    let freeRule: FreeClaimRule | undefined
    let takenFree: TakenFree | undefined
    const births = new Map<
      string,
      { readonly owner: LeadOwner; readonly stamp: string }
    >()
    const handOnScope = yield* Effect.scope
    const refusedStarts = new Map<
      string,
      { readonly generation: number; readonly refusals: number }
    >()
    let startRefusalGeneration = 0
    let underLease: TaskLease = (_taskId, effect) => effect
    let startTaken: TakenStart | undefined
    let strandedCheck: StrandedCheck | undefined
    let away: Deferred.Deferred<void> | undefined
    let generation = 0
    const awaySemaphore = yield* Semaphore.make(1)
    const settleAway = Effect.suspend(() => {
      const waiting = away
      away = undefined
      return waiting === undefined
        ? Effect.void
        : Deferred.succeed(waiting, undefined).pipe(Effect.asVoid)
    })
    const comeBack = Effect.suspend(() => {
      generation += 1
      return settleAway
    })
    const goAway = (since: number) =>
      Effect.gen(function* () {
        if (generation !== since) return false
        if (away !== undefined) return true
        const waiting = yield* Deferred.make<void>()
        away = waiting
        yield* Effect.sleep(AWAY_LONGEST_MS).pipe(
          Effect.andThen(
            Effect.suspend(() => (away === waiting ? settleAway : Effect.void)),
          ),
          Effect.forkDetach,
        )
        return true
      })
    const releasing = new Map<
      string,
      { readonly done: Deferred.Deferred<void>; writing: boolean }
    >()
    const distrusted = new Set<string>()
    const heldElsewhere = (taskId: string, holding: string) =>
      new TaskHolderError({
        code: "held_elsewhere",
        holder: holding,
        message: `Task ${taskId} is held by computer ${holding}.`,
      })
    const using = new Map<string, number>()
    let uses = 0
    const claimed = yield* PubSub.unbounded<string>()
    const lost = yield* PubSub.unbounded<{
      readonly taskId: string
      readonly version: string
    }>()
    const startRefusalEnded = yield* PubSub.unbounded<string>()
    const writingHere = Effect.map(
      SqliteTransactionContext,
      (active) =>
        Option.isSome(active) &&
        active.value.database === database.db &&
        active.value.readOnly !== true,
    )
    const inUse = ({ owner, taskId }: HeldTask) =>
      Effect.gen(function* () {
        const key = cacheKey(owner, taskId)
        using.set(key, (using.get(key) ?? 0) + 1)
        const free = Effect.sync(() => {
          const left = (using.get(key) ?? 1) - 1
          if (left > 0) using.set(key, left)
          else using.delete(key)
        })
        if (!(yield* writingHere)) {
          yield* free
          return
        }
        uses += 1
        const hook = `task-claim-in-use:${key}:${uses}`
        yield* afterSqliteTransactionCommit(free, database, hook)
        yield* afterSqliteTransactionRollback(free, database, hook)
      })
    const holding =
      ({ owner, taskId }: HeldTask) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) => {
        const key = cacheKey(owner, taskId)
        return Effect.acquireUseRelease(
          Effect.sync(() => {
            using.set(key, (using.get(key) ?? 0) + 1)
          }),
          () => effect,
          () =>
            Effect.sync(() => {
              const left = (using.get(key) ?? 1) - 1
              if (left > 0) using.set(key, left)
              else using.delete(key)
            }),
        )
      }
    const unreachedMessage =
      "This computer could not reach the Task's holder at its lead."
    const unavailable = (cause: unknown) =>
      new TaskHolderError({
        code: "unavailable",
        message: unreachedMessage,
        ...(cause instanceof SqliteTransactionRetryOutside
          ? {}
          : { unreached: true as const }),
        cause,
      })
    const refused = (message: string, unreached = false) =>
      new TaskHolderError({
        code: "unavailable",
        message: unreached ? unreachedMessage : message,
        ...(unreached ? { unreached: true as const } : {}),
        cause: message,
      })
    const computer = clients.computer.pipe(Effect.mapError(unavailable))
    const holderObject = (owner: LeadOwner, taskId: string) =>
      Effect.gen(function* () {
        const answer = yield* clients
          .of(owner)
          .read({ keys: [leadTaskHolderKey(taskId)] })
          .pipe(Effect.mapError(unavailable))
        if (answer.outcome !== "read")
          return yield* Effect.fail(
            refused(answer.message, answer.reason === "not_served"),
          )
        const object = answer.objects[0]
        if (object === undefined)
          return yield* Effect.fail(refused("The lead read no object."))
        return object
      })
    const copiedObject = (owner: LeadOwner, taskId: string) =>
      database.db
        .select({
          valueJson: outerLeadObjects.valueJson,
          version: outerLeadObjects.version,
          revision: outerLeadObjects.revision,
        })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, leadOwnerId(owner)),
            eq(outerLeadObjects.key, leadTaskHolderKey(taskId)),
          ),
        )
        .get()
        .pipe(Effect.mapError(unavailable))
    const holderOf = (
      row: { readonly valueJson: string; readonly version: string } | undefined,
    ) =>
      row === undefined
        ? Option.none<TaskHolder>()
        : decodeCopiedHolder(row.valueJson).pipe(
            Option.map(
              ({ computer: holding }): TaskHolder => ({
                computer: holding,
                version: row.version,
              }),
            ),
          )
    const endedFirstHeard = new Map<
      string,
      { readonly at: number; readonly heardAt: number }
    >()
    const endedHeard = (input: {
      readonly owner: string
      readonly computer: string
      readonly at: number
    }) =>
      Effect.gen(function* () {
        const key = `${input.owner}:${input.computer}`
        const known = endedFirstHeard.get(key)
        if (known !== undefined && known.at === input.at) return known.heardAt
        const heardAt = yield* Clock.currentTimeMillis
        endedFirstHeard.set(key, { at: input.at, heardAt })
        return heardAt
      })
    const endedForGrace = (owner: LeadOwner, holding: string) =>
      Effect.gen(function* () {
        const statement = yield* database.db
          .select({ valueJson: outerLeadObjects.valueJson })
          .from(outerLeadObjects)
          .where(
            and(
              eq(outerLeadObjects.owner, leadOwnerId(owner)),
              eq(outerLeadObjects.key, leadConnectionKey(holding)),
            ),
          )
          .get()
          .pipe(Effect.mapError(unavailable))
        const said =
          statement === undefined
            ? Option.none<LeadConnectionStatement>()
            : decodeStatement(statement.valueJson)
        if (Option.isNone(said) || said.value.state !== "ended") return false
        if (said.value.removal === "told") return true
        const heardAt = yield* endedHeard({
          owner: leadOwnerId(owner),
          computer: holding,
          at: Date.parse(said.value.at),
        })
        return (
          heardAt + LEAD_HOLDER_GRACE_MS <= (yield* Clock.currentTimeMillis)
        )
      })
    const copiedHolder = (owner: LeadOwner, taskId: string) =>
      copiedObject(owner, taskId).pipe(Effect.map(holderOf))
    const removedHolder = (owner: LeadOwner, holding: string) =>
      members
        .removed({ owner, computer: holding })
        .pipe(
          Effect.flatMap((removed) =>
            removed
              ? endedForGrace(owner, holding).pipe(
                  Effect.orElseSucceed(() => false),
                )
              : Effect.succeed(false),
          ),
        )
    const standingHolder = (owner: LeadOwner, holding: Option.Option<string>) =>
      Option.isNone(holding)
        ? Effect.succeed(holding)
        : removedHolder(owner, holding.value).pipe(
            Effect.map((removed) =>
              removed ? Option.none<string>() : holding,
            ),
          )
    const unclaimedBirth = (taskId: string) =>
      Effect.gen(function* () {
        const birth = births.get(taskId)
        if (birth === undefined) return undefined
        const stamp = birth.stamp
        const claimedOnce = yield* copiedObject(birth.owner, taskId).pipe(
          Effect.map((row) => row !== undefined),
          Effect.orElseSucceed(() => false),
        )
        const admissionAnswered =
          claimedOnce ||
          (yield* database.db
            .select({ recordId: outerRecords.recordId })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.recordRef, taskId),
                eq(outerRecords.stream, "task"),
                eq(outerRecords.claim, stamp),
                ne(outerRecords.state, "pending"),
              ),
            )
            .limit(1)
            .get()
            .pipe(
              Effect.map((row) => row !== undefined),
              Effect.orElseSucceed(() => false),
            ))
        if (!admissionAnswered) return stamp
        births.delete(taskId)
        return undefined
      })
    const appliedBasis = (owner: string, taskId: string) =>
      withSqliteReadSnapshot(
        Effect.gen(function* () {
          const revision = yield* taskTakenThrough(database, owner, taskId)
          return revision === null
            ? null
            : yield* taskBasisAt(database, owner, taskId, revision)
        }),
        database,
      ).pipe(Effect.mapError(unavailable))
    const writeHolder = (input: {
      readonly owner: LeadOwner
      readonly taskId: string
      readonly author: string
      readonly expected: string | null
      readonly value: { readonly computer: string } | null
      readonly basis?: LeadClaimBasis
    }) =>
      Effect.gen(function* () {
        const write = yield* signer
          .write({
            schema: LEAD_WRITE_SCHEMA,
            author: input.author,
            owner: input.owner,
            key: leadTaskHolderKey(input.taskId),
            expected: input.expected,
            ...(input.basis === undefined ? {} : { basis: input.basis }),
            value: input.value,
            content: [],
            writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          .pipe(Effect.mapError(unavailable))
        return yield* clients
          .of(input.owner)
          .write({ write })
          .pipe(
            Effect.retry({
              times: 1,
              while: (error) => !(error instanceof LeadOutcomeUnknown),
            }),
            Effect.mapError(unavailable),
          )
      })
    const holder = ({ owner, taskId }: HeldTask) =>
      Effect.gen(function* () {
        const claimed = held.get(cacheKey(owner, taskId))
        if (claimed !== undefined)
          return Option.some({
            computer: yield* computer,
            version: claimed.version,
          })
        return yield* copiedHolder(owner, taskId)
      })
    const claim = (
      input: HeldTask & {
        readonly takeOver?: boolean
        readonly atOnce?: boolean
        readonly basis?: LeadClaimBasis
      },
    ): Effect.Effect<string, TaskHolderError> =>
      Effect.suspend(() => {
        const key = cacheKey(input.owner, input.taskId)
        claiming.set(key, (claiming.get(key) ?? 0) + 1)
        return Effect.gen(function* () {
          const { owner, taskId, takeOver, atOnce, basis: decidedOn } = input
          noteAsked(key, yield* Clock.currentTimeMillis)
          const claimOutside = Effect.gen(function* () {
            const failedOutside = yield* sqliteTransactionFirstFailed
            if (
              Option.isSome(failedOutside) &&
              failedOutside.value.subject === key
            )
              return yield* Effect.fail(
                failedOutside.value.failure instanceof TaskHolderError
                  ? failedOutside.value.failure
                  : unavailable(failedOutside.value.failure),
              )
            return yield* Effect.fail(
              unavailable(
                new SqliteTransactionRetryOutside({
                  message: `Task ${taskId} is claimed outside the store transaction that writes for it, so that transaction runs again once it is.`,
                  first: Effect.asVoid(claim(input)),
                  subject: key,
                }),
              ),
            )
          })
          if (Option.isNone(yield* SqliteTransactionContext))
            yield* outsideSqliteTransactionEnded.pipe(
              Effect.timeoutOption(OUTSIDE_TRANSACTION_WAIT_MS),
            )
          const transactionOpen = yield* sqliteTransactionOpenOn(database)
          const waiting = away
          if (waiting !== undefined && !held.has(key)) {
            if (yield* gatewayIsStopping)
              return yield* Effect.fail(refused(GATEWAY_STOPPING_MESSAGE))
            if (transactionOpen) return yield* claimOutside
            yield* Deferred.await(waiting)
            noteAsked(key, yield* Clock.currentTimeMillis)
          }
          const pending = releasing.get(key)
          let racesRelease = false
          if (pending !== undefined && pending.writing) {
            if (transactionOpen) return yield* claimOutside
            racesRelease = Option.isNone(
              yield* Deferred.await(pending.done).pipe(
                Effect.timeoutOption(RELEASE_WRITE_WAIT_MS),
              ),
            )
            noteAsked(key, yield* Clock.currentTimeMillis)
          }
          const row = yield* copiedObject(owner, taskId)
          const known = held.get(key)
          if (known !== undefined && !racesRelease) {
            if (
              row === undefined ||
              row.revision < known.revision ||
              row.version === known.version
            )
              return known.version
            return yield* Effect.fail(
              refused(
                "The lead replaced this Task's claim; the previous holder is stopping.",
              ),
            )
          }
          const here = yield* computer
          const copyTrusted = !distrusted.has(key) && !racesRelease
          if (
            copyTrusted &&
            row === undefined &&
            !takeOver &&
            owner.kind === "context_identity"
          ) {
            const birth = yield* activeOfflineBirth(
              database,
              leadOwnerId(owner),
              taskId,
              here,
            ).pipe(Effect.mapError(unavailable))
            if (birth !== undefined) return birth.stamp
          }
          const copiedHolding = copyTrusted
            ? holderOf(row)
            : Option.none<TaskHolder>()
          if (
            Option.isSome(copiedHolding) &&
            copiedHolding.value.computer === here
          ) {
            keep(
              { owner, taskId },
              copiedHolding.value.version,
              row?.revision ?? 0,
            )
            yield* PubSub.publish(claimed, taskId)
            return copiedHolding.value.version
          }
          const copied =
            Option.isSome(copiedHolding) &&
            (yield* removedHolder(owner, copiedHolding.value.computer))
              ? Option.none<TaskHolder>()
              : copiedHolding
          if (Option.isSome(copied) && takeOver !== true)
            return yield* Effect.fail(
              heldElsewhere(taskId, copied.value.computer),
            )
          const inTransaction = yield* writingHere
          if (transactionOpen && (!inTransaction || row !== undefined))
            return yield* claimOutside
          if (inTransaction && !(yield* clients.of(owner).inProcess))
            return yield* claimOutside
          const fromLead = holderObject(owner, taskId).pipe(
            Effect.flatMap((object) =>
              standingHolder(
                owner,
                Option.map(
                  decodeHolder(object.value),
                  ({ computer: holding }) => holding,
                ),
              ).pipe(
                Effect.map((holder) => ({
                  holder,
                  version: object.version,
                  revision: object.revision ?? 0,
                })),
              ),
            ),
          )
          let current = inTransaction
            ? { holder: Option.none<string>(), version: null, revision: 0 }
            : copyTrusted
              ? {
                  holder: Option.map(
                    copied,
                    ({ computer: holding }) => holding,
                  ),
                  version: row?.version ?? null,
                  revision: row?.revision ?? 0,
                }
              : yield* fromLead
          if (
            !inTransaction &&
            takeOver !== true &&
            atOnce !== true &&
            Option.isNone(current.holder) &&
            freeRule !== undefined
          ) {
            const free = yield* freeRule(owner, { taskId })
            if (free.kind === "after") {
              const until = (yield* Clock.currentTimeMillis) + RECORDS_FIRST_MS
              while (
                (yield* recordsWaitingFor(owner, taskId)) &&
                (yield* Clock.currentTimeMillis) < until
              )
                yield* Effect.sleep(RECORDS_SENT_POLL_MS)
              yield* Effect.sleep(free.ms)
              current = yield* fromLead
            }
          }
          let holderMoves = 0
          let catchUpUntil: number | undefined
          while (holderMoves < CLAIM_TRIES) {
            const releaseInFlight = racesRelease && holderMoves === 0
            if (
              Option.isSome(current.holder) &&
              current.version !== null &&
              !(releaseInFlight && current.holder.value === here)
            ) {
              if (current.holder.value === here) {
                keep({ owner, taskId }, current.version, current.revision)
                distrusted.delete(key)
                yield* PubSub.publish(claimed, taskId)
                return current.version
              }
              if (
                takeOver !== true ||
                !(yield* endedForGrace(owner, current.holder.value))
              )
                return yield* Effect.fail(
                  heldElsewhere(taskId, current.holder.value),
                )
            }
            if (yield* gatewayIsStopping)
              return yield* Effect.fail(refused(GATEWAY_STOPPING_MESSAGE))
            const ownerId = leadOwnerId(owner)
            let basis = decidedOn ?? (yield* appliedBasis(ownerId, taskId))
            if (basis === null) {
              if (inTransaction) return yield* claimOutside
              yield* pullTaskOnDemand(database, ownerId, taskId)
              basis = yield* appliedBasis(ownerId, taskId)
              if (basis === null)
                return yield* Effect.fail(
                  refused("Task history has not reached this computer yet."),
                )
            }
            const sent = yield* writeHolder({
              basis,
              owner,
              taskId,
              author: here,
              expected: current.version,
              value: { computer: here },
            }).pipe(Effect.result)
            if (Result.isFailure(sent)) {
              if (sent.failure.cause instanceof LeadOutcomeUnknown) {
                if (inTransaction) return yield* claimOutside
                holderMoves += 1
                current = yield* fromLead
                continue
              }
              return yield* Effect.fail(sent.failure)
            }
            const answer = sent.success
            if (answer.outcome === "written") {
              keep({ owner, taskId }, answer.version, answer.revision)
              distrusted.delete(key)
              births.delete(taskId)
              if (
                !inTransaction &&
                takeOver !== true &&
                Option.isNone(current.holder) &&
                takenFree !== undefined
              )
                yield* takenFree(owner, taskId)
              yield* PubSub.publish(claimed, taskId)
              if (inTransaction)
                yield* afterSqliteTransactionRollback(
                  Effect.sync(() => {
                    drop({ owner, taskId })
                    distrusted.add(key)
                  }),
                  database,
                  `task-holder:${key}`,
                )
              return answer.version
            }
            if (answer.reason === "stale_basis") {
              if (inTransaction) return yield* claimOutside
              if (decidedOn !== undefined) {
                yield* pullTaskOnDemand(database, ownerId, taskId)
                return yield* Effect.fail(
                  refused(
                    `Task ${taskId} moved on from the history this computer decided to claim it on.`,
                  ),
                )
              }
              const now = yield* Clock.currentTimeMillis
              catchUpUntil ??= now + CLAIM_CATCHUP_WINDOW_MS
              if (now >= catchUpUntil)
                return yield* Effect.fail(
                  refused(
                    `Task ${taskId} kept receiving new records while this computer was catching up to claim it.`,
                  ),
                )
              yield* pullTaskOnDemand(database, ownerId, taskId)
              const reached = yield* appliedBasis(ownerId, taskId).pipe(
                Effect.repeat({
                  until: (applied) =>
                    applied !== null &&
                    applied.chain !== basis.chain &&
                    (applied.revision > answer.head.revision ||
                      (applied.revision === answer.head.revision &&
                        applied.chain === answer.head.chain)),
                  schedule: Schedule.spaced("500 millis"),
                }),
                Effect.timeoutOption(
                  Math.min(RECORDS_FIRST_MS, catchUpUntil - now),
                ),
              )
              if (Option.isNone(reached)) {
                const gap = yield* explainTaskGap(
                  database,
                  ownerId,
                  taskId,
                ).pipe(Effect.orElseSucceed(() => undefined))
                yield* Effect.logWarning(
                  "This computer is waiting for the Task history its claim needs.",
                  {
                    code: "claim_history_missing",
                    taskId,
                    basis,
                    head: answer.head,
                    gap,
                  },
                )
                return yield* Effect.fail(
                  refused(
                    `This computer is still applying Task ${taskId} through revision ${answer.head.revision}.`,
                  ),
                )
              }
              continue
            }
            if (inTransaction && answer.reason === "not_lead")
              return yield* claimOutside
            const refusedFor =
              answer.reason === "not_permitted"
                ? Option.orElse(current.holder, () =>
                    Option.map(
                      Option.flatMap(
                        Option.fromNullishOr(answer.current),
                        (object) => decodeHolder(object.value),
                      ),
                      ({ computer: holding }) => holding,
                    ),
                  )
                : Option.none<string>()
            if (Option.isSome(refusedFor))
              return yield* Effect.fail(heldElsewhere(taskId, refusedFor.value))
            if (answer.reason !== "version_moved")
              return yield* Effect.fail(
                refused(answer.message, answer.reason === "not_lead"),
              )
            if (inTransaction) return yield* claimOutside
            holderMoves += 1
            current = yield* fromLead
          }
          return yield* Effect.fail(
            refused(
              `Task ${taskId}'s holder kept moving while this computer claimed it.`,
            ),
          )
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const left = (claiming.get(key) ?? 1) - 1
              if (left > 0) claiming.set(key, left)
              else claiming.delete(key)
            }),
          ),
        )
      })
    const attemptLiveHere = (taskId: string, here: string) =>
      database.db
        .select({ attemptId: executionAttempts.attemptId })
        .from(executionAttempts)
        .where(
          and(
            eq(executionAttempts.taskId, taskId),
            eq(executionAttempts.computerId, here),
            isNull(executionAttempts.outcome),
          ),
        )
        .limit(1)
        .all()
        .pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orElseSucceed(() => true),
        )
    const recordsWaitingFor = (owner: LeadOwner, taskId: string) =>
      database.db
        .select({ recordId: outerRecords.recordId })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.owner, leadOwnerId(owner)),
            eq(outerRecords.recordRef, taskId),
            eq(outerRecords.stream, "task"),
            recordIsPending,
          ),
        )
        .limit(1)
        .all()
        .pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orElseSucceed(() => true),
        )
    const copyReached = ({ owner, taskId }: HeldTask) =>
      Effect.gen(function* () {
        const claim = held.get(cacheKey(owner, taskId))
        if (claim === undefined) return true
        const row = yield* copiedObject(owner, taskId).pipe(
          Effect.orElseSucceed(() => undefined),
        )
        if ((row?.revision ?? 0) >= claim.revision) return true
        yield* Effect.logWarning(
          "This computer's copy of the feed does not hold the claim it took yet; it acts on the copy it has.",
          { code: "copy_behind_claim", taskId, revision: claim.revision },
        )
        return false
      })
    const release = ({
      owner,
      taskId,
      quietSince,
      recordsWithinMs,
    }: HeldTask & {
      readonly quietSince: number
      readonly recordsWithinMs?: number
    }) =>
      Effect.gen(function* () {
        const key = cacheKey(owner, taskId)
        const waitsForRecords = (recordsWithinMs ?? 0) > 0
        if ((yield* recordsWaitingFor(owner, taskId)) && !waitsForRecords)
          return "claimed_since" as const
        const here = yield* computer
        const begun = yield* underLease(
          taskId,
          Effect.gen(function* () {
            const askedNow = asked.get(key)
            if (
              (askedNow?.at ?? Number.NEGATIVE_INFINITY) > quietSince ||
              (claiming.get(key) ?? 0) > 0 ||
              (using.get(key) ?? 0) > 0 ||
              releasing.has(key)
            )
              return undefined
            if (yield* attemptLiveHere(taskId, here)) return undefined
            const startedSeq = askedNow?.seq ?? 0
            const entry = { done: Deferred.makeUnsafe<void>(), writing: false }
            releasing.set(key, entry)
            return { entry, startedSeq }
          }),
        )
        if (begun === undefined) return "claimed_since" as const
        const { entry, startedSeq } = begun
        let clearedAsk = false
        const askedSince = () =>
          (asked.get(key)?.seq ?? 0) !== startedSeq ||
          (claiming.get(key) ?? 0) > 0 ||
          (using.get(key) ?? 0) > 0
        return yield* Effect.gen(function* () {
          const object = yield* holderObject(owner, taskId)
          const value = decodeHolder(object.value)
          if (
            Option.isNone(value) ||
            object.version === null ||
            value.value.computer !== here
          ) {
            if (askedSince()) return "claimed_since" as const
            drop({ owner, taskId })
            distrusted.add(key)
            clearedAsk = true
            return "not_held" as const
          }
          const until =
            (yield* Clock.currentTimeMillis) + (recordsWithinMs ?? 0)
          while (yield* recordsWaitingFor(owner, taskId)) {
            if (
              !waitsForRecords ||
              askedSince() ||
              (yield* Clock.currentTimeMillis) >= until
            )
              return "claimed_since" as const
            yield* Effect.sleep(RECORDS_SENT_POLL_MS)
          }
          const goes = yield* Effect.sync(() => {
            if (askedSince()) return false
            entry.writing = true
            return true
          })
          if (!goes) return "claimed_since" as const
          const sent = yield* writeHolder({
            owner,
            taskId,
            author: here,
            expected: object.version,
            value: null,
          }).pipe(Effect.result)
          if (Result.isFailure(sent)) {
            const again = yield* holderObject(owner, taskId).pipe(Effect.option)
            const holding = Option.flatMap(again, (found) =>
              decodeHolder(found.value),
            )
            if (Option.isSome(again) && Option.isNone(holding)) {
              dropAt({ owner, taskId }, object.version)
              distrusted.add(key)
              clearedAsk = true
              return "released" as const
            }
            if (Option.isSome(holding) && holding.value.computer !== here) {
              dropAt({ owner, taskId }, object.version)
              distrusted.add(key)
              clearedAsk = true
              return "not_held" as const
            }
            return yield* Effect.fail(sent.failure)
          }
          const answer = sent.success
          if (answer.outcome === "written") {
            dropAt({ owner, taskId }, object.version)
            distrusted.add(key)
            clearedAsk = true
            return "released" as const
          }
          if (answer.reason === "version_moved") {
            dropAt({ owner, taskId }, object.version)
            distrusted.add(key)
            return "claimed_since" as const
          }
          return yield* Effect.fail(
            refused(answer.message, answer.reason === "not_lead"),
          )
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              releasing.delete(key)
              if (clearedAsk && asked.get(key)?.seq === startedSeq)
                asked.delete(key)
              return Deferred.succeed(entry.done, undefined)
            }),
          ),
        )
      })
    const heldInCopy = Effect.gen(function* () {
      const here = yield* computer
      const rows = yield* database.db
        .select({ key: outerLeadObjects.key })
        .from(outerLeadObjects)
        .where(
          and(
            like(
              outerLeadObjects.key,
              `${HOLDER_KEY_PREFIX}%${HOLDER_KEY_SUFFIX}`,
            ),
            eq(
              sql<string>`json_extract(${outerLeadObjects.valueJson}, '$.computer')`,
              here,
            ),
          ),
        )
        .all()
        .pipe(Effect.mapError(unavailable))
      return rows.map(({ key }) =>
        key.slice(HOLDER_KEY_PREFIX.length, -HOLDER_KEY_SUFFIX.length),
      )
    })
    const claimAt = ({ owner, taskId }: HeldTask) =>
      copiedObject(owner, taskId).pipe(
        Effect.map(
          (row): TaskClaimAt => ({
            computer: Option.getOrNull(
              Option.map(holderOf(row), ({ computer: holding }) => holding),
            ),
            revision: row?.revision ?? 0,
          }),
        ),
      )
    return TaskHolders.of({
      endedHeard,
      goAway,
      comeBack,
      awayGeneration: Effect.sync(() => generation),
      awaySerially: (effect) => awaySemaphore.withPermits(1)(effect),
      claimAt,
      computer,
      claim,
      holder,
      release,
      heldInCopy,
      holdsHere: (taskId) => heldTasks.has(taskId),
      inUse,
      holding,
      ruleFreeClaims: (rule) =>
        Effect.sync(() => {
          freeRule = rule
        }),
      copyReached,
      whenTakenFree: (taken) =>
        Effect.sync(() => {
          takenFree = taken
        }),
      freeClaimIn: ({ owner, spaceId }) =>
        freeRule === undefined
          ? Effect.succeed<FreeClaim>({ kind: "now" })
          : freeRule(owner, { spaceId }),
      canActOnBirth: ({ owner, taskId }) =>
        Effect.gen(function* () {
          if (
            owner.kind !== "context_identity" ||
            distrusted.has(cacheKey(owner, taskId))
          )
            return false
          return (
            (yield* activeOfflineBirth(
              database,
              leadOwnerId(owner),
              taskId,
              yield* computer,
            )) !== undefined
          )
        }).pipe(Effect.orElseSucceed(() => false)),
      bornHere: (taskId) =>
        heldTasks.has(taskId)
          ? Effect.succeed(false)
          : unclaimedBirth(taskId).pipe(
              Effect.flatMap((stamp) =>
                Effect.gen(function* () {
                  if (stamp === undefined) return false
                  const birth = births.get(taskId)
                  if (!birth) return true
                  return (
                    (yield* activeOfflineBirth(
                      database,
                      leadOwnerId(birth.owner),
                      taskId,
                      yield* computer,
                    )) === undefined
                  )
                }).pipe(Effect.orElseSucceed(() => true)),
              ),
            ),
      bear: (owner, taskId, stamp) =>
        Effect.sync(() => {
          births.set(taskId, { owner, stamp })
        }),
      birthOf: unclaimedBirth,
      whenStartable: (start) =>
        Effect.sync(() => {
          startTaken = start
        }),
      noteStartRefused: (taskId, hold) =>
        Effect.gen(function* () {
          startRefusalGeneration += 1
          const generation = startRefusalGeneration
          const refusals =
            (refusedStarts.get(taskId)?.refusals ?? 0) +
            (hold.kind === "start" ? 1 : 0)
          refusedStarts.set(taskId, { generation, refusals })
          const current = () =>
            refusedStarts.get(taskId)?.generation === generation
          const before = hold.kind === "start" ? yield* hold.setup : ""
          const holdMs =
            hold.kind === "start"
              ? Math.min(
                  START_REFUSED_HOLD_MS * 2 ** Math.min(refusals - 1, 10),
                  START_REFUSED_HOLD_MOST_MS,
                )
              : START_REFUSED_HOLD_MS
          yield* Effect.gen(function* () {
            for (let held = 0; held < holdMs; held += START_REFUSED_HOLD_MS) {
              yield* Effect.sleep(
                Math.min(START_REFUSED_HOLD_MS, holdMs - held),
              )
              if (!current()) return
              if (hold.kind === "start" && (yield* hold.setup) !== before) break
            }
            if (!current()) return
            refusedStarts.set(taskId, {
              generation: Number.NEGATIVE_INFINITY,
              refusals,
            })
            yield* PubSub.publish(startRefusalEnded, taskId)
          }).pipe(Effect.forkIn(handOnScope))
        }),
      startTookHere: (taskId) =>
        Effect.sync(() => {
          refusedStarts.delete(taskId)
        }),
      startRefused: (taskId) =>
        (refusedStarts.get(taskId)?.generation ?? Number.NEGATIVE_INFINITY) >
        Number.NEGATIVE_INFINITY,
      leaseWith: (lease) =>
        Effect.sync(() => {
          underLease = lease
        }),
      startHere: (taskId) =>
        Effect.suspend(() =>
          startTaken === undefined ? Effect.void : startTaken(taskId),
        ),
      whenStranded: (check) =>
        Effect.sync(() => {
          strandedCheck = check
        }),
      stranded: (taskId) =>
        Effect.suspend(() =>
          strandedCheck === undefined ? Effect.void : strandedCheck(taskId),
        ),
      runsElsewhere: ({ owner, taskId }) =>
        Effect.gen(function* () {
          const here = yield* computer.pipe(Effect.orElseSucceed(() => ""))
          const row = yield* copiedObject(owner, taskId).pipe(
            Effect.orElseSucceed(() => undefined),
          )
          const holding = holderOf(row)
          return (
            Option.isSome(holding) &&
            holding.value.computer !== here &&
            !(yield* removedHolder(owner, holding.value.computer))
          )
        }),
      claimed,
      lost,
      claimVersionHere: (taskId) => heldTasks.get(taskId),
      startRefusalEnded,
      forget: (task) =>
        Effect.gen(function* () {
          if (!dropAt(task, task.version)) return false
          distrusted.add(cacheKey(task.owner, task.taskId))
          yield* PubSub.publish(lost, {
            taskId: task.taskId,
            version: task.version,
          })
          return true
        }),
      heldClaims: Effect.sync(() =>
        [...held.entries()]
          .filter(([key]) => !releasing.has(key))
          .map(([, { task, version, revision }]) => ({
            ...task,
            version,
            revision,
          })),
      ),
    })
  }),
)
