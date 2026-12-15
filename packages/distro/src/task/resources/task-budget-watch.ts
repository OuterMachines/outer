import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lt,
  sql,
} from "drizzle-orm"
import { Cause, Clock, Effect, Option } from "effect"
import {
  outerTaskAncestry,
  outerTaskBudgetLinks,
  outerTaskBudgetOwners,
  outerTaskBudgetPaused,
  outerTaskBudgetSpent,
  outerTaskBudgetWatch,
} from "#outer/database/task-tree-budget-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { openDeclaredRoots } from "#outer/spaces/default-root"
import { TaskCommandService } from "#outer/task/commands/service"
import { RequestTaskService } from "#outer/task/core/request-task"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import type { AttemptSchedulerAdmissionRequirements } from "#outer/task/invocation/scheduler-contracts"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { requestRecordOf } from "#outer/task/persistence/request-task-projection"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  cardLimitCurrent,
  declinedTaskBudgetOf,
  raisedAsk,
  requestTaskBudget,
  TASK_BUDGET_CARD_FIRST,
  TASK_BUDGET_CARD_PAST,
  TASK_BUDGET_REQUEST_PAYLOAD_KEY,
  type TaskBudgetRequest,
  taskBudgetRequestOf,
} from "#outer/task/resources/task-budget-request"
import {
  agentBudgetText,
  declinedReasonText,
  taskViewNameOf,
  unstartableReasonText,
} from "#outer/task/resources/task-budget-text"
import {
  isSpaceConversationTask,
  spentFigureOf,
  type TaskBudgetFigure,
  taskBudgetFigures,
} from "#outer/task/resources/task-budgets"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"
import { taskHeldElsewhere } from "#outer/task/triggers/task-triggers"

const WATCH_EVERY_MS = 2_000

const OWNER_SILENT_MS = 30_000

const ROUND_WARNING = "round"

const CLAIM_CHUNK = 500

const RESUME_GUIDANCE =
  "The budget that paused this Task has room again; continue where you left off."

const STOPPED_STATUS = "stopped"

const ENDED_STATUSES: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "canceled",
])

const figuresUnknown = <E>(cause: Cause.Cause<E>) =>
  Cause.pretty(cause).includes("budget_figures_unknown")

export const startTaskBudgetWatch = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const requests = yield* RequestTaskService
  const queries = yield* TaskQueryService
  const kernel = yield* TaskCommandService
  const scheduler = yield* AttemptSchedulerService
  const policies = yield* Effect.serviceOption(UserBudgetPolicyService)
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  const asking = yield* Effect.context<
    TaskInteractionService | TaskQueryService
  >()
  const seatContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof taskHeldElsewhere>>
    >()
  const read = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Option.isSome(policies)
        ? Effect.provideService(UserBudgetPolicyService, policies.value)
        : (unprovided) => unprovided,
    )
  const heldHere = (taskId: string) =>
    Effect.gen(function* () {
      if ((yield* cachedTaskRow(database, taskId)) === undefined) return false
      return !(yield* taskHeldElsewhere(taskId).pipe(
        Effect.provideContext(seatContext),
        Effect.orElseSucceed(() => true),
      ))
    })
  const budgetCardIds = and(
    gte(outerRequestTaskProjection.interactionId, TASK_BUDGET_CARD_FIRST),
    lt(outerRequestTaskProjection.interactionId, TASK_BUDGET_CARD_PAST),
  )
  const budgetCardsOf = (task: TaskView) =>
    Effect.gen(function* () {
      const cards: Array<{
        readonly requestTaskId: string
        readonly interactionId: string
        readonly open: boolean
        readonly request: TaskBudgetRequest
      }> = []
      const raised = yield* database.db
        .select({ requestTaskId: outerRequestTaskProjection.requestTaskId })
        .from(outerRequestTaskProjection)
        .where(
          and(
            eq(outerRequestTaskProjection.taskId, task.taskId),
            budgetCardIds,
          ),
        )
        .all()
      for (const card of raised) {
        const found = yield* queries.getTask(card.requestTaskId)
        if (Option.isNone(found)) continue
        if (found.value.external?.kind !== "request") continue
        if (!found.value.external.requestId.startsWith("task-budget:")) continue
        const record = yield* requestRecordOf({ database, task: found.value })
        if (record === null) continue
        const request = taskBudgetRequestOf(record)
        if (Option.isNone(request)) continue
        cards.push({
          requestTaskId: found.value.taskId,
          interactionId: found.value.external.requestId,
          open: found.value.settlement === null,
          request: request.value,
        })
      }
      return cards
    })
  const sameLimit = (
    request: Pick<TaskBudgetRequest, "meter" | "period" | "limit" | "month">,
    spent: TaskBudgetFigure,
  ) =>
    request.meter === spent.meter &&
    request.period === spent.period &&
    request.limit === spent.limit &&
    request.month === spent.month
  const openCovered = (ownerTaskId: string) =>
    database.db
      .select({ taskId: outerTaskAncestry.taskId })
      .from(outerTaskAncestry)
      .innerJoin(taskRows, eq(taskRows.taskId, outerTaskAncestry.taskId))
      .where(
        and(
          eq(outerTaskAncestry.ancestorId, ownerTaskId),
          isNull(taskRows.settlementJson),
        ),
      )
      .orderBy(asc(outerTaskAncestry.taskId))
      .all()
      .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
  const releaseTree = (taskId: string) =>
    Effect.gen(function* () {
      const below = yield* database.db
        .select({ taskId: outerTaskAncestry.taskId })
        .from(outerTaskAncestry)
        .where(eq(outerTaskAncestry.ancestorId, taskId))
        .all()
      yield* scheduler
        .release({ taskIds: below.map((row) => row.taskId) })
        .pipe(Effect.provide(admission))
    })
  const releaseUnderGone = (taskId: string) =>
    Effect.gen(function* () {
      const linked = yield* database.db
        .select({ taskId: outerTaskBudgetLinks.taskId })
        .from(outerTaskBudgetLinks)
        .where(eq(outerTaskBudgetLinks.aboveId, taskId))
        .all()
      if (linked.length === 0) return
      const below = yield* database.db
        .selectDistinct({ taskId: outerTaskAncestry.taskId })
        .from(outerTaskAncestry)
        .where(
          inArray(
            outerTaskAncestry.ancestorId,
            linked.map((row) => row.taskId),
          ),
        )
        .all()
      yield* scheduler
        .release({ taskIds: below.map((row) => row.taskId) })
        .pipe(Effect.provide(admission))
    })
  const askForPausedBudget = (spent: TaskBudgetFigure, holderTaskId: string) =>
    requestTaskBudget({
      attemptId: null,
      holderTaskId,
      request: {
        taskId: spent.taskId,
        meter: spent.meter,
        period: spent.period,
        limit: spent.limit,
        asked: raisedAsk(spent),
        spent: spent.spent,
        paused: true,
        month: spent.month,
      },
    }).pipe(Effect.provideContext(asking))
  const conversationOf = (owner: TaskView) =>
    Effect.gen(function* () {
      const conversations = (yield* read(
        openDeclaredRoots(owner.identity.spaceId),
      )).filter(
        (root) =>
          isSpaceConversationTask(root) &&
          root.declaration.default === true &&
          root.identity.personId === owner.identity.personId,
      )
      const chosen =
        conversations.find(
          (root) => root.declaration.member === owner.identity.personId,
        ) ?? conversations[0]
      if (chosen === undefined) return undefined
      return Option.getOrUndefined(yield* queries.getTask(chosen.taskId))
    })
  const canHoldCards = (task: TaskView) =>
    Effect.gen(function* () {
      if (task.settlement !== null) return false
      if (task.rootRef.taskId === task.taskId) return true
      const root = yield* queries.getTask(task.rootRef.taskId)
      return Option.isSome(root) && root.value.settlement === null
    })
  const holderOf = (owner: TaskView) =>
    Effect.gen(function* () {
      if (yield* canHoldCards(owner)) return owner
      return yield* conversationOf(owner)
    })
  const spentOfOwner = (ownerTaskId: string) =>
    read(taskBudgetFigures(ownerTaskId)).pipe(
      Effect.map((figures) =>
        spentFigureOf(
          figures.filter((figure) => figure.taskId === ownerTaskId),
        ),
      ),
    )
  const holdOf = (taskId: string) =>
    Effect.gen(function* () {
      const walked = new Set<string>([taskId])
      let current = (yield* cachedTaskRow(database, taskId))?.row
      let underDetached = false
      while (current !== undefined) {
        underDetached ||= current.detached
        const parent = current.parentId
        if (parent === null || walked.has(parent)) return undefined
        walked.add(parent)
        current = (yield* cachedTaskRow(database, parent))?.row
        if (current === undefined) return undefined
        if (current.status === STOPPED_STATUS)
          return { kind: "stopped" as const, by: parent }
        if (!underDetached && ENDED_STATUSES.has(current.status))
          return { kind: "ended" as const, by: parent }
      }
      return undefined
    })
  const endTask = (input: {
    readonly taskId: string
    readonly reason: string
    readonly commandKey: string
  }) =>
    scheduler.cancelTask(input).pipe(Effect.provide(admission), Effect.asVoid)
  const isMarked = (taskId: string) =>
    database.db
      .select({ taskId: outerTaskBudgetSpent.taskId })
      .from(outerTaskBudgetSpent)
      .where(eq(outerTaskBudgetSpent.taskId, taskId))
      .get()
      .pipe(Effect.map((row) => row !== undefined))
  const mark = (taskId: string) =>
    database.db
      .insert(outerTaskBudgetSpent)
      .values({ taskId })
      .onConflictDoNothing()
      .run()
  const unmark = (taskId: string) =>
    database.db
      .delete(outerTaskBudgetSpent)
      .where(eq(outerTaskBudgetSpent.taskId, taskId))
      .run()
  const silentOwners = new Map<string, number>()
  const warned = new Set<string>()
  const warnOnce = (key: string, message: string, taskId: string) =>
    warned.has(key)
      ? Effect.void
      : Effect.logWarning(message, {
          taskId,
          code: "task_budget_watch_failed",
        }).pipe(Effect.andThen(Effect.sync(() => warned.add(key))))
  const ownerCards = (owner: TaskView) =>
    Effect.gen(function* () {
      const conversation = yield* conversationOf(owner)
      const holders = [
        owner,
        ...(conversation === undefined ? [] : [conversation]),
      ]
      const cards: Array<
        Effect.Success<ReturnType<typeof budgetCardsOf>>[number] & {
          readonly holder: TaskView
        }
      > = []
      for (const holder of holders)
        for (const card of yield* budgetCardsOf(holder))
          if (card.request.taskId === owner.taskId)
            cards.push({ ...card, holder })
      return cards
    })
  const holderMissing = (owner: TaskView, spent: TaskBudgetFigure) =>
    warnOnce(
      `no-holder:${owner.taskId}:${spent.meter}:${spent.period}:${spent.limit}:${spent.month ?? ""}`,
      `${agentBudgetText(spent)}, but no card can be shown for Task ${owner.taskId}: the Task has ended and its person has no conversation in its Space. The work stays paused until the person raises the limit.`,
      owner.taskId,
    )
  const askForSilentOwner = (spent: TaskBudgetFigure) =>
    Effect.gen(function* () {
      const owner = yield* queries.getTask(spent.taskId)
      if (Option.isNone(owner)) return yield* Effect.void
      if (declinedMatches(owner.value, spent)) return yield* Effect.void
      const holder = yield* holderOf(owner.value)
      if (holder === undefined) return yield* holderMissing(owner.value, spent)
      if (yield* heldHere(holder.taskId)) return yield* Effect.void
      const now = yield* Clock.currentTimeMillis
      if ((yield* ownerCards(owner.value)).some((card) => card.open)) {
        silentOwners.delete(spent.taskId)
        return yield* Effect.void
      }
      const since = silentOwners.get(spent.taskId) ?? now
      silentOwners.set(spent.taskId, since)
      if (now - since < OWNER_SILENT_MS) return yield* Effect.void
      return yield* askForPausedBudget(spent, holder.taskId).pipe(Effect.asVoid)
    })
  const declinedMatches = (owner: TaskView, spent: TaskBudgetFigure) =>
    Option.match(declinedTaskBudgetOf(owner.metadata), {
      onNone: () => false,
      onSome: (declined) => sameLimit(declined, spent),
    })
  const declinedStillOwed = (owner: TaskView) =>
    Effect.gen(function* () {
      const declined = declinedTaskBudgetOf(owner.metadata)
      if (Option.isNone(declined) || declined.value.limit === null)
        return undefined
      const marker = declined.value
      const figure = (yield* read(taskBudgetFigures(owner.taskId))).find(
        (one) =>
          one.taskId === owner.taskId &&
          one.meter === marker.meter &&
          one.period === marker.period &&
          one.limit === marker.limit,
      )
      if (figure === undefined) return undefined
      return {
        ...figure,
        spent: marker.spent ?? Math.max(figure.spent, figure.limit),
        ...(marker.month === undefined ? {} : { month: marker.month }),
      } satisfies TaskBudgetFigure
    })
  const endDeclined = (input: {
    readonly owner: TaskView
    readonly spent: TaskBudgetFigure
    readonly open: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const reason = declinedReasonText({
        ...input.spent,
        name: taskViewNameOf(input.owner),
      })
      for (const taskId of input.open) {
        if (!(yield* heldHere(taskId))) continue
        yield* each(
          "A Task under a declined budget was not ended; the next round tries again.",
          taskId,
          endTask({
            taskId,
            reason,
            commandKey: `task-budget-declined:${input.spent.taskId}:${taskId}`,
          }),
        )
      }
    })
  const closeCard = (card: {
    readonly requestTaskId: string
    readonly holderTaskId: string
  }) =>
    Effect.gen(function* () {
      if (!(yield* heldHere(card.requestTaskId))) return
      const holder = yield* queries.getTask(card.holderTaskId)
      if (
        Option.isSome(holder) &&
        holder.value.dependsOn.some(
          (dependency) => dependency.taskId === card.requestTaskId,
        ) &&
        (yield* heldHere(card.holderTaskId))
      )
        yield* kernel.dropDependency({
          taskId: card.holderTaskId,
          dependencyTaskId: card.requestTaskId,
        })
      yield* requests.closeRequest(card.requestTaskId)
    })
  const ownerOfCard = sql<
    string | null
  >`json_extract(${outerRequestTaskProjection.payloadJson}, ${`$.${TASK_BUDGET_REQUEST_PAYLOAD_KEY}.taskId`})`
  const closeCardsOfGone = (taskId: string) =>
    Effect.gen(function* () {
      const open = yield* database.db
        .select({
          requestTaskId: outerRequestTaskProjection.requestTaskId,
          holderTaskId: outerRequestTaskProjection.taskId,
        })
        .from(outerRequestTaskProjection)
        .where(
          and(
            budgetCardIds,
            eq(outerRequestTaskProjection.status, "pending"),
            eq(ownerOfCard, taskId),
          ),
        )
        .all()
      for (const card of open) yield* closeCard(card)
    })
  const pausedCardsOf = (owner: TaskView) =>
    ownerCards(owner).pipe(
      Effect.map((cards) =>
        cards.filter((card) => card.open && card.request.paused),
      ),
    )
  const closeAll = (
    cards: ReadonlyArray<{
      readonly requestTaskId: string
      readonly holder: TaskView
    }>,
  ) =>
    Effect.forEach(
      cards,
      (card) =>
        closeCard({
          requestTaskId: card.requestTaskId,
          holderTaskId: card.holder.taskId,
        }),
      { discard: true },
    )
  const closeOutdatedAsks = (owner: TaskView) =>
    Effect.gen(function* () {
      yield* closeAll(
        (yield* ownerCards(owner)).filter(
          (card) =>
            card.open &&
            !card.request.paused &&
            !cardLimitCurrent(card.request, owner.budgets),
        ),
      )
    })
  const watchOwner = (taskId: string, afterStart: boolean, changed: boolean) =>
    Effect.gen(function* () {
      const found = yield* queries.getTask(taskId)
      if (Option.isNone(found)) {
        yield* closeCardsOfGone(taskId)
        if (yield* isMarked(taskId)) yield* releaseUnderGone(taskId)
        yield* unmark(taskId)
        return
      }
      if (changed) yield* closeOutdatedAsks(found.value)
      const marked = yield* isMarked(taskId)
      const open = yield* openCovered(taskId)
      if (open.length === 0) {
        if (marked || afterStart)
          yield* closeAll(yield* pausedCardsOf(found.value))
        if (marked) yield* unmark(taskId)
        return
      }
      const spent = yield* spentOfOwner(taskId)
      if (spent === undefined && !marked && !afterStart) return
      const declined =
        spent !== undefined && declinedMatches(found.value, spent)
          ? spent
          : marked
            ? yield* declinedStillOwed(found.value)
            : undefined
      if (declined !== undefined) {
        if (!marked) yield* mark(taskId)
        yield* closeAll(yield* pausedCardsOf(found.value))
        yield* endDeclined({ owner: found.value, spent: declined, open })
        return
      }
      const holder = yield* holderOf(found.value)
      const paused = yield* pausedCardsOf(found.value)
      const current = paused
        .filter(
          (card) =>
            spent !== undefined &&
            sameLimit(card.request, spent) &&
            card.request.asked > spent.spent &&
            card.holder.taskId === holder?.taskId,
        )
        .map((card) => card.interactionId)
        .sort()
      const kept = current[0]
      yield* closeAll(paused.filter((card) => card.interactionId !== kept))
      if (spent === undefined) {
        if (marked) {
          yield* releaseTree(taskId)
          yield* unmark(taskId)
        }
        return
      }
      if (!marked) yield* mark(taskId)
      if (holder === undefined) yield* holderMissing(found.value, spent)
      else if (kept === undefined && (yield* heldHere(holder.taskId)))
        yield* askForPausedBudget(spent, holder.taskId)
    })
  const each = <E, R>(
    label: string,
    taskId: string,
    effect: Effect.Effect<void, E, R>,
  ) =>
    effect.pipe(
      Effect.andThen(Effect.sync(() => warned.delete(`${label}:${taskId}`))),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : figuresUnknown(cause) || warned.has(`${label}:${taskId}`)
            ? Effect.void
            : Effect.logWarning(label, {
                taskId,
                code: "task_budget_watch_failed",
                cause: Cause.pretty(cause),
              }).pipe(
                Effect.andThen(
                  Effect.sync(() => warned.add(`${label}:${taskId}`)),
                ),
              ),
      ),
    )
  const resumeOne = (paused: {
    readonly taskId: string
    readonly attemptId: string
  }) =>
    Effect.gen(function* () {
      if (!(yield* heldHere(paused.taskId))) return yield* Effect.void
      const figures = yield* read(taskBudgetFigures(paused.taskId))
      const spent = spentFigureOf(figures)
      if (spent !== undefined) return yield* askForSilentOwner(spent)
      for (const ownerTaskId of new Set(figures.map((one) => one.taskId))) {
        if (!(yield* isMarked(ownerTaskId))) continue
        const owner = yield* queries.getTask(ownerTaskId)
        if (
          Option.isSome(owner) &&
          (yield* declinedStillOwed(owner.value)) !== undefined
        )
          return yield* Effect.void
      }
      const found = yield* queries.getTask(paused.taskId)
      if (Option.isNone(found)) return yield* Effect.void
      if ((yield* budgetCardsOf(found.value)).some((card) => card.open))
        return yield* Effect.void
      const hold = yield* holdOf(paused.taskId)
      if (hold?.kind === "stopped") return yield* Effect.void
      if (hold?.kind === "ended")
        return yield* endTask({
          taskId: paused.taskId,
          reason: unstartableReasonText({
            name: taskViewNameOf(found.value),
            above: Option.match(yield* queries.getTask(hold.by), {
              onNone: () => "the Task it was under",
              onSome: taskViewNameOf,
            }),
          }),
          commandKey: `task-budget-unstartable:${paused.attemptId}`,
        })
      return yield* scheduler
        .accept({
          actorTaskId: paused.taskId,
          taskId: paused.taskId,
          guidance: RESUME_GUIDANCE,
          commandKey: `task-budget-resume:${paused.attemptId}`,
          requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        .pipe(Effect.provide(admission), Effect.asVoid)
    })
  const pausedTasks = database.db
    .select({
      taskId: outerTaskBudgetPaused.taskId,
      attemptId: outerTaskBudgetPaused.attemptId,
    })
    .from(outerTaskBudgetPaused)
    .where(
      exists(
        database.db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(
            and(
              eq(taskRows.taskId, outerTaskBudgetPaused.taskId),
              isNull(taskRows.settlementJson),
            ),
          ),
      ),
    )
  const resumePaused = Effect.gen(function* () {
    for (const paused of yield* pausedTasks.all())
      yield* each(
        "A paused Task was not checked; the next round tries again.",
        paused.taskId,
        resumeOne(paused),
      )
  })
  const dirtyOwners = database.db
    .select({ taskId: outerTaskBudgetWatch.taskId })
    .from(outerTaskBudgetWatch)
  const claim = (taskIds: ReadonlyArray<string>) =>
    Effect.forEach(
      Array.from(
        { length: Math.ceil(taskIds.length / CLAIM_CHUNK) },
        (_, index) =>
          taskIds.slice(index * CLAIM_CHUNK, (index + 1) * CLAIM_CHUNK),
      ),
      (chunk) =>
        database.db
          .delete(outerTaskBudgetWatch)
          .where(inArray(outerTaskBudgetWatch.taskId, chunk))
          .run(),
      { discard: true },
    )
  const markedOwners = database.db
    .select({ taskId: outerTaskBudgetSpent.taskId })
    .from(outerTaskBudgetSpent)
  const runningUnderTimeLimit = database.db
    .selectDistinct({ taskId: outerTaskAncestry.ancestorId })
    .from(executionAttempts)
    .crossJoin(outerTaskAncestry)
    .innerJoin(
      outerTaskBudgetOwners,
      and(
        eq(outerTaskBudgetOwners.taskId, outerTaskAncestry.ancestorId),
        eq(outerTaskBudgetOwners.timed, 1),
      ),
    )
    .where(
      and(
        isNull(executionAttempts.outcome),
        eq(outerTaskAncestry.taskId, executionAttempts.taskId),
      ),
    )
  const everyOwner = database.db
    .select({ taskId: outerTaskBudgetOwners.taskId })
    .from(outerTaskBudgetOwners)
  const roundOf = (first: boolean) =>
    Effect.gen(function* () {
      const dirty = (yield* dirtyOwners.all()).map((row) => row.taskId)
      const owners = new Set<string>([
        ...(first ? (yield* everyOwner.all()).map((row) => row.taskId) : dirty),
        ...(yield* markedOwners.all()).map((row) => row.taskId),
        ...(yield* runningUnderTimeLimit.all()).map((row) => row.taskId),
      ])
      if (dirty.length > 0) yield* claim(dirty)
      const changed = new Set(dirty)
      for (const taskId of owners)
        yield* each(
          "A Task's budget was not checked; the next round tries again.",
          taskId,
          watchOwner(taskId, first, first || changed.has(taskId)).pipe(
            Effect.tapCause(() =>
              database.db
                .insert(outerTaskBudgetWatch)
                .values({ taskId })
                .onConflictDoNothing()
                .run(),
            ),
          ),
        )
      yield* resumePaused
    })
  let firstRound = true
  const round = Effect.suspend(() => roundOf(firstRound)).pipe(
    Effect.andThen(
      Effect.sync(() => {
        firstRound = false
        warned.delete(ROUND_WARNING)
      }),
    ),
  )
  yield* round.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : warned.has(ROUND_WARNING)
          ? Effect.void
          : Effect.logWarning("Task budgets were not checked this round.", {
              code: "task_budget_watch_failed",
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.andThen(Effect.sync(() => warned.add(ROUND_WARNING))),
            ),
    ),
    Effect.andThen(Effect.sleep(WATCH_EVERY_MS)),
    Effect.forever,
    Effect.interruptible,
    Effect.forkScoped,
  )
})
