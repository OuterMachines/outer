import { RAISE_TURN_SOURCE, type TaskView } from "@outer/gate/contracts/task"
import type { TaskWhenBusy } from "@outer/gate/contracts/task-intake"
import {
  reviewerApproval,
  reviewerRefusal,
} from "#outer/task/core/reviewer-approval"
import {
  RequestPassedOnSchema,
  type RequestPassedOn,
} from "@outer/gate/contracts/task-external"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { publishPersonalInteractionWake } from "#outer/runtime/personal-attention"
import { toInteractionRecord } from "#outer/runtime/interaction-repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, asc, eq, inArray, isNotNull, lte, notInArray } from "drizzle-orm"
import {
  Cause,
  Clock,
  Effect,
  Option,
  PubSub,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { TaskHolders } from "#outer/lead/task-holders"
import {
  ComputerAvailability,
  MEMBERSHIP_CHECK_AFTER_START_MILLIS,
} from "#outer/fleet/computer-availability"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  type DueTaskFailure,
  RequestTaskService,
} from "#outer/task/core/request-task"
import {
  judgeReviewVerdict,
  openReviewedRequests,
  reviewFailureMessage,
  reviewerMayAnswer,
  reviewerOf,
  reviewRejectionMessage,
} from "#outer/task/core/request-review"
import { attemptResultText, latestOwnAttempt } from "#outer/task/core/progress"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import type { AttemptSchedulerAdmissionRequirements } from "#outer/task/invocation/scheduler-contracts"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  requestRecordOf,
  taskScheduleDueAt,
} from "#outer/task/persistence/request-task-projection"
import { TaskQueryService } from "#outer/task/queries/service"
import { survivingARound } from "#outer/effect/surviving-round"
import { forgetJournalSubjectReads } from "#outer/journal/journal-read-cache"
import {
  fireDueTaskSchedules,
  taskHeldElsewhere,
  taskSeatedHere,
} from "#outer/task/triggers/task-triggers"
import { makeSchedulePacing } from "#outer/task/triggers/schedule-pacing"
import { liftUsageLimitWaits } from "#outer/task/triggers/usage-limit-lift"
import { AuthorizedModelEgressService } from "#outer/model-egress/service"
import { personRef } from "@outer/gate/contracts/context-identity"
import { TASK_VERB_COMMAND_SCHEMA_VERSION } from "@outer/gate/contracts/task-commands"
import { taskSeatRoute } from "#outer/journal/person-command"
import { relayTaskCommand } from "#outer/roots/task-command-relay"
import {
  QUESTION_PAYLOAD_KEY,
  questionChoiceOptions,
} from "@outer/gate/contracts/question"
import { RAISE_PAYLOAD_KEY } from "@outer/gate/contracts/raise"
import { defaultRootFor, openDeclaredRoots } from "#outer/spaces/default-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { ReviewerSessions, reviewEnded } from "#outer/task/core/reviewer-tools"
import {
  type HeldAskRoutingPorts,
  routeHeldAsks,
} from "#outer/task/core/held-ask-routing"
import { questionCommandKey } from "#outer/task/core/question-rise"
import { questionMessageOf } from "#outer/task/composition/task-questions"
import type { RaiseRecord } from "@outer/gate/contracts/raise"
import {
  type RaiseRoutingPorts,
  raisePayloadOf,
  routeRaises,
} from "#outer/task/core/raise-routing"
import {
  raiseConversationText,
  raiseCardQuestion,
  raiseTurnText,
} from "#outer/task/core/raise-text"
import { raiseForPerson } from "#outer/task/core/program-words"
import * as Crypto from "@outer/utils/crypto"

const FAILED_ROUND_RETRY_FIRST_MS = 1_000
const FAILED_ROUND_RETRY_LAST_MS = 60_000
const RAISE_LATE_MARGIN_MS = 1

const lifecycleError = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause))
const APPLY_FAILURES_BEFORE_REFUSAL = 10
const CONSECUTIVE_REVIEW_DENIALS = 3
const RECENT_REVIEW_DENIALS = 10
const REVIEW_DENIAL_WINDOW = 50
const REVIEW_DENIAL_TURNS_KEPT = 1_000

type ReviewDenials = {
  readonly consecutive: number
  readonly recent: ReadonlyArray<boolean>
  readonly interrupted: boolean
}

export const startRequestTaskLifecycle = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const requests = yield* RequestTaskService
  const taskInteractions = yield* TaskInteractionService
  const tasks = yield* OuterTaskRepository
  const queries = yield* TaskQueryService
  const scheduler = yield* AttemptSchedulerService
  const bus = yield* GatewayEventBus
  const scope = yield* Effect.scope
  const crypto = yield* Crypto.Crypto
  const seatContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof taskHeldElsewhere>>
    >()
  const conversation = yield* ConversationJournal
  const conversations = yield* ConversationReader
  const changed = yield* Queue.sliding<void>(1)
  const reviews = yield* Semaphore.make(1)
  const rulesStore = yield* SpaceRulesStore
  const reviewerSessions = yield* ReviewerSessions
  const raisesChanged = yield* Queue.sliding<void>(1)
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  const relayContext = yield* Effect.context<
    | Effect.Services<ReturnType<typeof taskSeatRoute>>
    | Effect.Services<ReturnType<typeof relayTaskCommand>>
  >()
  const turnWhereSeated = <E>(input: {
    readonly task: TaskView
    readonly commandKey: string
    readonly guidance: string
    readonly whenBusy?: TaskWhenBusy
    readonly here: Effect.Effect<unknown, E>
  }) =>
    Effect.gen(function* () {
      const route = yield* taskSeatRoute({
        taskId: input.task.taskId,
        spaceId: input.task.spaceRef.spaceId,
      })
      if (route.kind === "local") return yield* Effect.as(input.here, true)
      const relayed = yield* relayTaskCommand({
        person: personRef(input.task.identity.personId),
        rootId: input.task.rootRef.taskId,
        taskId: input.task.taskId,
        spaceId: input.task.spaceRef.spaceId,
        sentBy: "runtime",
        command: {
          schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
          commandId: input.commandKey,
          taskId: input.task.taskId,
          kind: "task.turn",
          text: input.guidance,
          ...(input.whenBusy === undefined ? {} : { whenBusy: input.whenBusy }),
        },
        holderComputerId: route.computer.computerId,
      })
      if (relayed.kind !== "decided" || relayed.result.kind !== "refused")
        return true
      yield* Effect.logWarning(
        `The computer that holds Task ${input.task.taskId} refused the turn: ${relayed.result.message}`,
        { taskId: input.task.taskId, commandKey: input.commandKey },
      )
      return false
    }).pipe(Effect.provideContext(relayContext))
  const seen = new Map<string, string>()
  const reviewDenials = new Map<string, ReviewDenials>()
  const recordReview = (turn: string, denied: boolean) =>
    Effect.sync(() => {
      const before = reviewDenials.get(turn)
      const recent = [...(before?.recent ?? []), denied].slice(
        -REVIEW_DENIAL_WINDOW,
      )
      const consecutive = denied ? (before?.consecutive ?? 0) + 1 : 0
      const recentDenials = recent.filter((each) => each).length
      const interrupts =
        denied &&
        before?.interrupted !== true &&
        (consecutive >= CONSECUTIVE_REVIEW_DENIALS ||
          recentDenials >= RECENT_REVIEW_DENIALS)
      reviewDenials.delete(turn)
      reviewDenials.set(turn, {
        consecutive,
        recent,
        interrupted: before?.interrupted === true || interrupts,
      })
      for (const oldest of reviewDenials.keys()) {
        if (reviewDenials.size <= REVIEW_DENIAL_TURNS_KEPT) break
        reviewDenials.delete(oldest)
      }
      return interrupts
        ? `The reviewer rejected too many requests in this turn (${consecutive} in a row, ${recentDenials} of the last ${recent.length}), so the Task was stopped.`
        : undefined
    })
  const applyHeldAnswer = (requestTaskId: string) =>
    taskInteractions
      .applyAnswer(requestTaskId)
      .pipe(
        Effect.catch((cause) =>
          Effect.logError(
            "The answered request's domain will apply it when the clock recovers it.",
            { requestTaskId, cause },
          ),
        ),
      )
  const passOn = (held: TaskView, passedOn: RequestPassedOn) =>
    requests.passOn({ requestTaskId: held.taskId, passedOn })
  const tellOutcome = (input: {
    readonly held: TaskView
    readonly review: TaskView
    readonly text: string
  }) =>
    Effect.gen(function* () {
      const attempt = latestOwnAttempt(input.review)
      if (attempt === undefined) return
      yield* conversation.commitMessageSent({
        value: {
          taskId: input.held.taskId,
          attemptId: attempt.attemptId,
          toolCallId: `request-review-outcome:${input.held.taskId}`,
          destination: { kind: "conversation", taskId: input.held.taskId },
          replyTo: null,
          request: null,
          files: [],
        },
        content: { text: input.text },
        attached: [],
        author: {
          kind: "runtime",
          personId: input.held.identity.personId,
        },
      })
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The reviewer's outcome could not be posted in the request's thread.",
          { requestTaskId: input.held.taskId, cause },
        ),
      ),
    )
  const passOnTold = (
    held: TaskView,
    review: TaskView,
    passedOn: RequestPassedOn,
  ) =>
    passOn(held, passedOn).pipe(
      Effect.tap(() =>
        tellOutcome({
          held,
          review,
          text: `Passed to you: ${passedOn.reason}`,
        }),
      ),
    )
  const relay = (held: TaskView) =>
    Effect.gen(function* () {
      for (const dependency of held.dependsOn) {
        const found = yield* queries.getTask(dependency.taskId)
        if (Option.isNone(found)) continue
        const passed = found.value
        const result = passed.settlement?.externalResult
        const settlementRef = passed.settlement?.entryRef
        if (result?.kind !== "request" || settlementRef === undefined) continue
        const record = yield* requestRecordOf({ database, task: passed })
        if (
          record === null ||
          Option.isNone(
            Schema.decodeUnknownOption(RequestPassedOnSchema)(
              record.payload.review,
            ),
          )
        )
          continue
        const answered =
          result.outcome === "answered" || result.outcome === "skipped"
        yield* requests.settleReviewed({
          requestTaskId: held.taskId,
          outcome: result.outcome,
          response: answered ? record.response : null,
          answeredBy: {
            kind: "person",
            taskId: passed.taskId,
            settlementRef,
          },
        })
        yield* applyHeldAnswer(held.taskId)
        return
      }
    })
  const endReview = (review: TaskView, reason: string) =>
    scheduler
      .cancelTask({
        taskId: review.taskId,
        reason,
        commandKey: `request-review-settled:${review.taskId}`,
      })
      .pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.asVoid,
        Effect.catch((cause) =>
          Effect.logWarning(
            "The settled request's review could not be stopped.",
            { taskId: review.taskId, cause },
          ),
        ),
      )
  const heldHere = (taskId: string) =>
    Effect.gen(function* () {
      const row = yield* cachedTaskRow(database, taskId)
      if (row === undefined) return false
      return !(yield* taskHeldElsewhere(taskId).pipe(
        Effect.provideContext(seatContext),
        Effect.orElseSucceed(() => false),
      ))
    })
  const decideReview = (held: TaskView) =>
    reviews.withPermit(
      Effect.gen(function* () {
        const reviewer = reviewerOf(held)
        const request = held.external
        if (Option.isNone(reviewer) || request?.kind !== "request")
          return yield* Effect.void
        const dependencies = (yield* Effect.forEach(
          held.dependsOn,
          (dependency) => queries.getTask(dependency.taskId),
        )).flatMap(Option.toArray)
        const review = dependencies.find(
          (dependency) => dependency.external === undefined,
        )
        if (!(yield* heldHere(held.taskId))) {
          const closed =
            review === undefined || review.settlement !== null
              ? Option.none<string>()
              : yield* reviewerSessions.closedReason(review.taskId)
          if (review !== undefined && Option.isSome(closed))
            yield* endReview(review, closed.value)
          return yield* Effect.void
        }
        if (held.settlement !== null) {
          if (review !== undefined && review.settlement === null)
            yield* endReview(
              review,
              "The reviewed request already has its result.",
            )
          return yield* Effect.void
        }
        if (
          dependencies.some((dependency) => dependency.external !== undefined)
        )
          return yield* relay(held)
        if (review === undefined)
          return yield* requests.startReview(held.taskId).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "The request goes to its person without a review.",
                { requestTaskId: held.taskId, cause },
              ).pipe(
                Effect.andThen(
                  passOn(held, {
                    reviewerTaskId: null,
                    code: "reviewer_unavailable",
                    reason:
                      "The request's reviewer could not be asked, so the request came straight to you.",
                  }),
                ),
              ),
            ),
          )
        const closed = yield* reviewerSessions.closedReason(review.taskId)
        if (
          review.settlement?.lifecycle !== "terminal" &&
          Option.isNone(closed)
        ) {
          const reviewed = {
            askingTaskId: request.askingTaskId,
            askingAttemptId: request.askingAttemptId,
            endsWithTurn: false,
          }
          return yield* reviewerSessions.watch({
            reviewTaskId: review.taskId,
            ended: reviewEnded(queries.getTask, review.taskId, reviewed),
          })
        }
        if (review.settlement === null)
          yield* endReview(
            review,
            Option.isSome(closed)
              ? closed.value
              : "The reviewed request already has its result.",
          )
        const attempt = latestOwnAttempt(review)
        if (attempt === undefined)
          return yield* passOnTold(held, review, {
            reviewerTaskId: review.taskId,
            code: "reviewer_failed",
            reason: Option.isSome(closed)
              ? closed.value
              : (review.settlement?.terminalOutcome?.summary ??
                "The reviewer could not finish its review."),
          })
        const judgement = Option.isSome(closed)
          ? { kind: "failed" as const, message: closed.value }
          : review.settlement?.terminalOutcome?.kind === "succeeded"
            ? judgeReviewVerdict(
                attemptResultText({ task: review, attempt }),
                held.external?.reviewer?.answers,
              )
            : {
                kind: "failed" as const,
                message:
                  review.settlement?.terminalOutcome?.summary ??
                  "the reviewer could not finish its review",
              }
        const record = yield* requestRecordOf({ database, task: held })
        const answeredBy = {
          kind: "reviewer" as const,
          taskId: review.taskId,
          attemptId: attempt.attemptId,
        }
        if (judgement.kind === "allow") {
          if (record === null || !(yield* reviewerMayAnswer(record.payload)))
            return yield* passOnTold(held, review, {
              reviewerTaskId: review.taskId,
              code: "declined",
              reason:
                "The reviewer answers only approvals it can give in full, so this request is yours to answer.",
            })
          yield* requests.settleReviewed({
            requestTaskId: held.taskId,
            outcome: "answered",
            response: reviewerApproval,
            answeredBy,
          })
          yield* recordReview(
            request.askingAttemptId ?? request.askingTaskId,
            false,
          )
          yield* tellOutcome({
            held,
            review,
            text: `Approved (risk: ${judgement.risk}, authorization: ${judgement.authorization}): ${judgement.rationale}`,
          })
          yield* applyHeldAnswer(held.taskId)
          return yield* Effect.void
        }
        const reason =
          judgement.kind === "deny"
            ? judgement.rationale
            : `The review failed: ${judgement.message}`
        if (record?.kind !== "permission")
          return yield* passOnTold(held, review, {
            reviewerTaskId: review.taskId,
            code: judgement.kind === "deny" ? "declined" : "reviewer_failed",
            reason,
          })
        yield* requests.settleReviewed({
          requestTaskId: held.taskId,
          outcome: "answered",
          response: reviewerRefusal(
            judgement.kind === "deny"
              ? reviewRejectionMessage(judgement.rationale)
              : reviewFailureMessage(judgement.message),
          ),
          answeredBy,
        })
        yield* tellOutcome({
          held,
          review,
          text:
            judgement.kind === "deny"
              ? `Denied (risk: ${judgement.risk}, authorization: ${judgement.authorization}): ${judgement.rationale}`
              : `Denied because the review failed: ${judgement.message}`,
        })
        yield* applyHeldAnswer(held.taskId)
        if (judgement.kind !== "deny") return yield* Effect.void
        const interruption = yield* recordReview(
          request.askingAttemptId ?? request.askingTaskId,
          true,
        )
        if (interruption === undefined) return yield* Effect.void
        yield* scheduler
          .interruptTask({
            taskId: request.askingTaskId,
            reason: interruption,
            commandKey: `review-denials:${held.taskId}`,
            requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          .pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.catch((cause) =>
              Effect.logWarning(
                "The Task the reviewer kept rejecting could not be stopped.",
                { taskId: request.askingTaskId, cause },
              ),
            ),
          )
        yield* tellOutcome({ held, review, text: interruption })
        return yield* Effect.void
      }),
    )
  const wakeForPeerRequest = (requestTaskId: string) =>
    Effect.gen(function* () {
      const replica = yield* database.db
        .select()
        .from(outerRequestTaskProjection)
        .where(eq(outerRequestTaskProjection.requestTaskId, requestTaskId))
        .get()
      if (replica === undefined || replica.status !== "pending") return
      yield* publishPersonalInteractionWake(
        toInteractionRecord(replica),
        bus,
      ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    })
  const observe = (taskId: string) =>
    Effect.gen(function* () {
      if (!(yield* heldHere(taskId))) {
        seen.delete(taskId)
        yield* wakeForPeerRequest(taskId)
        const replica = yield* tasks.getTask(taskId)
        if (
          Option.isSome(replica) &&
          replica.value.settlement?.lifecycle === "terminal"
        )
          for (const held of yield* queries.listTaskDependingOn(taskId))
            if (Option.isSome(reviewerOf(held))) yield* decideReview(held)
        if (
          Option.isSome(replica) &&
          replica.value.external === undefined &&
          replica.value.settlement?.lifecycle === "terminal"
        )
          yield* requests.closeRequestsForTask(taskId)
        if (
          Option.isSome(replica) &&
          replica.value.external === undefined &&
          taskScheduleDueAt(replica.value) !== null
        )
          yield* Queue.offer(changed, undefined)
        return
      }
      const recorded = yield* tasks.getTask(taskId)
      if (Option.isNone(recorded)) {
        seen.delete(taskId)
        return
      }
      const record = recorded.value
      if (
        record.external === undefined &&
        (record.dependsOn.some(
          (dependency) => dependency.deadline !== undefined,
        ) ||
          taskScheduleDueAt(record) !== null)
      )
        yield* Queue.offer(changed, undefined)
      if (record.external === undefined) {
        seen.delete(taskId)
        if (record.settlement?.lifecycle !== "terminal") return
        for (const held of yield* queries.listTaskDependingOn(taskId))
          if (Option.isSome(reviewerOf(held))) yield* decideReview(held)
        yield* requests.closeRequestsForTask(taskId)
        yield* forgetJournalSubjectReads(database, taskId)
        return
      }
      const found = yield* queries.getTask(taskId)
      if (Option.isNone(found)) {
        seen.delete(taskId)
        return
      }
      const task = found.value
      const terminal = task.settlement?.lifecycle === "terminal"
      const interaction =
        task.external?.kind === "request"
          ? yield* requestRecordOf({ database, task })
          : null
      const key = canonicalJson({
        interaction:
          interaction === null
            ? null
            : [interaction.status, interaction.updatedAt],
        settlement: task.settlement,
        blockedReason: task.blockedReason ?? null,
        currentOutputId: task.currentOutputId,
        dependencies: task.dependsOn,
        attempts: task.attempts.map((attempt) => ({
          id: attempt.attemptId,
          status: attempt.status,
          settlement: attempt.settlement,
        })),
      })
      if (seen.get(taskId) === key) return
      seen.set(taskId, key)
      if (terminal)
        for (const held of yield* queries.listTaskDependingOn(taskId))
          if (Option.isSome(reviewerOf(held))) yield* decideReview(held)
      if (task.external !== undefined) {
        yield* Queue.offer(changed, undefined)
        if (Option.isSome(reviewerOf(task))) yield* decideReview(task)
        else if (interaction !== null && task.external.kind === "request")
          yield* publishPersonalInteractionWake(interaction, bus).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )
        if (terminal) seen.delete(taskId)
        return
      }
      if (terminal) {
        yield* requests.closeRequestsForTask(taskId)
        seen.delete(taskId)
      }
    })
  const retrying = new Set<string>()
  const recover = (
    taskId: string,
    delay: number,
  ): Effect.Effect<void, never, AttemptSchedulerAdmissionRequirements> =>
    Effect.sleep(delay).pipe(
      Effect.andThen(() => observe(taskId)),
      Effect.catch((cause) => {
        seen.delete(taskId)
        return Effect.logError("Request Task progress will retry.", {
          taskId,
          cause,
        }).pipe(
          Effect.andThen(() => recover(taskId, Math.min(delay * 2, 30_000))),
        )
      }),
      survivingARound(
        "request_task_progress_died",
        "Observing a committed request Task died.",
        { taskId },
      ),
    )
  yield* tasks.committed.pipe(
    Stream.runForEach((taskId) =>
      observe(taskId).pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            seen.delete(taskId)
            yield* Effect.logError("Request Task progress failed.", {
              taskId,
              cause,
            })
            if (retrying.has(taskId)) return
            retrying.add(taskId)
            yield* recover(taskId, 100).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  retrying.delete(taskId)
                }),
              ),
              Effect.interruptible,
              Effect.forkIn(scope),
            )
          }),
        ),
        survivingARound(
          "request_task_progress_died",
          "Observing a committed request Task died.",
          { taskId },
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* reviewerSessions.nextClosed.pipe(
    Effect.flatMap((reviewTaskId) =>
      Effect.gen(function* () {
        const reviewed = (yield* queries.listTaskDependingOn(
          reviewTaskId,
        )).filter((held) => Option.isSome(reviewerOf(held)))
        if (reviewed.length > 0)
          return yield* Effect.forEach(reviewed, decideReview, {
            discard: true,
          })
        const review = yield* queries.getTask(reviewTaskId)
        const reason = yield* reviewerSessions.closedReason(reviewTaskId)
        if (
          Option.isSome(review) &&
          review.value.settlement === null &&
          Option.isSome(reason)
        )
          return yield* endReview(review.value, reason.value)
        return yield* Effect.void
      }).pipe(
        Effect.catch((cause) =>
          Effect.logError(
            "A review that could not reach its Task was not ended.",
            {
              reviewTaskId,
              cause,
            },
          ),
        ),
      ),
    ),
    Effect.forever,
    Effect.interruptible,
    Effect.forkScoped,
  )
  const pending = yield* database.db
    .selectDistinct({ taskId: outerRequestTaskProjection.requestTaskId })
    .from(outerRequestTaskProjection)
    .where(eq(outerRequestTaskProjection.status, "pending"))
    .all()
  const recoverAtBoot = (taskId: string) =>
    observe(taskId).pipe(
      Effect.catch((cause) => {
        seen.delete(taskId)
        return Effect.logError("Request Task recovery will retry.", {
          taskId,
          cause,
        }).pipe(
          Effect.andThen(
            recover(taskId, 100).pipe(
              Effect.interruptible,
              Effect.forkIn(scope),
            ),
          ),
          Effect.asVoid,
        )
      }),
    )
  const taskOf = (taskId: string) =>
    queries.getTask(taskId).pipe(Effect.map(Option.getOrUndefined))
  const raiserName = (raiser: TaskView | undefined, taskId: string) =>
    raiser?.title?.trim() || `Task ${raiser?.shortId ?? taskId}`
  const catcherNames = (raise: RaiseRecord) =>
    Effect.forEach(raise.route, (step) =>
      taskOf(step.catcherTaskId).pipe(
        Effect.map(
          (catcher) =>
            [
              step.catcherTaskId,
              raiserName(catcher, step.catcherTaskId),
            ] as const,
        ),
      ),
    ).pipe(Effect.map((entries) => new Map(entries)))
  const giveRaiseTurn = (input: {
    readonly task: TaskView
    readonly raise: RaiseRecord
    readonly step: number
    readonly guidance: string
  }) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const commandKey = `raise:${input.raise.raiseId}:${input.step}`
      return yield* turnWhereSeated({
        task: input.task,
        commandKey,
        guidance: input.guidance,
        whenBusy: "followUp",
        here: scheduler
          .accept({
            actorTaskId: input.task.taskId,
            taskId: input.task.taskId,
            guidance: input.guidance,
            origin: {
              kind: "system",
              personId: input.task.identity.personId,
              source: RAISE_TURN_SOURCE,
              occurredAt: at,
              metadata: {
                raise: { raiseId: input.raise.raiseId, step: input.step },
              },
            },
            whenBusy: "followUp",
            commandKey,
            requestedAt: at,
          })
          .pipe(Effect.provide(admission)),
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            `Task ${input.task.taskId} could not be given raise ${input.raise.raiseId}, so it goes on.`,
            { cause },
          ).pipe(Effect.as(false)),
        ),
      )
    })
  const raisePorts: RaiseRoutingPorts<Error, never> = {
    taskOf: (taskId) => taskOf(taskId).pipe(Effect.mapError(lifecycleError)),
    catchersOf: (spaceId, personId) =>
      openDeclaredRoots(spaceId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.map((roots) =>
          roots
            .filter(
              (root) =>
                root.declaration.catches?.includes("problem") === true &&
                root.declaration.member === undefined,
            )
            .toSorted((left, right) =>
              `${left.declaration.plugin ?? ""}:${left.declaration.key}`.localeCompare(
                `${right.declaration.plugin ?? ""}:${right.declaration.key}`,
              ),
            ),
        ),
        Effect.flatMap((roots) =>
          Effect.forEach(roots, (root) => taskOf(root.taskId)),
        ),
        Effect.map((found) =>
          found.filter(
            (task): task is TaskView =>
              task !== undefined &&
              (personId === undefined || task.identity.personId === personId),
          ),
        ),
        Effect.mapError(lifecycleError),
      ),
    conversationOf: ({ spaceId, personId }) =>
      defaultRootFor({ spaceId, viewer: personId }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(SpaceRulesStore, rulesStore),
        Effect.flatMap((root) =>
          Option.isNone(root)
            ? Effect.succeed(undefined)
            : taskOf(root.value.taskId),
        ),
        Effect.mapError(lifecycleError),
      ),
    tell: ({ catcher, raise, raiser, step }) =>
      Effect.gen(function* () {
        const guidance = raiseTurnText({
          raise,
          raiserName: raiserName(raiser, raise.raiser.taskId),
          names: yield* catcherNames(raise).pipe(
            Effect.orElseSucceed(() => new Map<string, string>()),
          ),
        })
        return yield* giveRaiseTurn({ task: catcher, raise, step, guidance })
      }),
    tellConversation: ({ conversation, raise, raiser, recipient, step }) =>
      Effect.gen(function* () {
        const guidance = raiseConversationText({
          raise,
          raiserName: raiserName(raiser, raise.raiser.taskId),
          recipientIsYourPerson: conversation.identity.personId === recipient,
          names: yield* catcherNames(raise).pipe(
            Effect.orElseSucceed(() => new Map<string, string>()),
          ),
        })
        return yield* giveRaiseTurn({
          task: conversation,
          raise,
          step,
          guidance,
        })
      }),
    toPerson: ({ raise, raiser, holder, recipient }) =>
      Effect.gen(function* () {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const question = raiseCardQuestion({
          raise: raiseForPerson(raise, raiser) ?? raise,
          raiserName: raiserName(raiser, raise.raiser.taskId),
        })
        const registered = yield* taskInteractions.request({
          requester: "raise",
          review: false,
          forTask: holder.taskId,
          forTaskWaits: false,
          interaction: {
            personId: holder.identity.personId,
            id: `${raise.raiseId}:card`,
            kind: "problem",
            status: "pending",
            response: null,
            createdAt: at,
            updatedAt: at,
            payload: {
              addressee: {
                kind: "person",
                principals: [personRef(recipient)],
              },
              presentation: {
                title: question.title ?? raise.summary,
                message: question.prompt,
                options: questionChoiceOptions(question).map((option) => ({
                  id: option.id,
                  label: option.label,
                })),
              },
              [QUESTION_PAYLOAD_KEY]: question,
              [RAISE_PAYLOAD_KEY]: raisePayloadOf(raise),
            },
          },
        })
        return registered.requestTaskId
      }).pipe(Effect.mapError(lifecycleError)),
    requestOpen: (requestTaskId) =>
      taskOf(requestTaskId).pipe(
        Effect.map((task) => task !== undefined && task.settlement === null),
        Effect.mapError(lifecycleError),
      ),
    closeRequest: (requestTaskId) =>
      requests
        .closeRequest(requestTaskId)
        .pipe(Effect.mapError(lifecycleError)),
    seatedHere: (taskId) =>
      taskSeatedHere(taskId).pipe(
        Effect.provideContext(seatContext),
        Effect.mapError(lifecycleError),
      ),
  }
  yield* tasks.committed.pipe(
    Stream.runForEach(() => Queue.offer(raisesChanged, undefined)),
    Effect.interruptible,
    Effect.forkScoped,
  )
  let raiseRoutingRetryMs = FAILED_ROUND_RETRY_FIRST_MS
  yield* Effect.gen(function* () {
    const routed = yield* routeRaises({
      ports: raisePorts,
      now: yield* Clock.currentTimeMillis,
    }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    raiseRoutingRetryMs = FAILED_ROUND_RETRY_FIRST_MS
    yield* routed.dueAt === undefined
      ? Queue.take(raisesChanged)
      : Effect.raceFirst(
          Effect.sleep(
            Math.max(
              0,
              routed.dueAt +
                RAISE_LATE_MARGIN_MS -
                (yield* Clock.currentTimeMillis),
            ),
          ),
          Queue.take(raisesChanged),
        )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError("Routing raised problems failed.", {
            code: "raise_routing_failed",
            retryMs: raiseRoutingRetryMs,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.andThen(Effect.sleep(raiseRoutingRetryMs)),
            Effect.andThen(
              Effect.sync(() => {
                raiseRoutingRetryMs = Math.min(
                  raiseRoutingRetryMs * 2,
                  FAILED_ROUND_RETRY_LAST_MS,
                )
              }),
            ),
          ),
    ),
    Effect.forever,
    Effect.interruptible,
    Effect.forkScoped,
  )
  const heldAsksChanged = yield* Queue.sliding<void>(1)
  const heldAskPorts: HeldAskRoutingPorts<Error, never> = {
    taskOf: (taskId) => taskOf(taskId).pipe(Effect.mapError(lifecycleError)),
    seatedHere: (taskId) =>
      taskSeatedHere(taskId).pipe(
        Effect.provideContext(seatContext),
        Effect.mapError(lifecycleError),
      ),
    tellQuestion: ({ taker, askingTaskId, requestTaskId, guidance }) =>
      Effect.gen(function* () {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const commandKey = questionCommandKey(requestTaskId)
        return yield* turnWhereSeated({
          task: taker,
          commandKey,
          guidance,
          here: scheduler
            .accept({
              actorTaskId: askingTaskId,
              asks: "question",
              taskId: taker.taskId,
              guidance,
              commandKey,
              requestedAt: at,
            })
            .pipe(Effect.provide(admission)),
        })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            `Task ${taker.taskId} could not be given question ${requestTaskId}, so it goes to whoever is above it.`,
            { cause },
          ).pipe(Effect.as(false)),
        ),
      ),
    move: (input) =>
      requests.moveAsk(input).pipe(Effect.mapError(lifecycleError)),
    show: (input) =>
      requests.showAsk(input).pipe(Effect.mapError(lifecycleError)),
    contactOf: (taskId) =>
      requests.pointOfContactOf(taskId).pipe(Effect.mapError(lifecycleError)),
    questionMessage: (input) =>
      questionMessageOf({ conversations, ...input }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
      ),
  }
  yield* tasks.committed.pipe(
    Stream.runForEach(() => Queue.offer(heldAsksChanged, undefined)),
    Effect.interruptible,
    Effect.forkScoped,
  )
  let heldAskRoutingRetryMs = FAILED_ROUND_RETRY_FIRST_MS
  yield* Effect.gen(function* () {
    const routed = yield* routeHeldAsks({
      ports: heldAskPorts,
      now: yield* Clock.currentTimeMillis,
    }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
    heldAskRoutingRetryMs = FAILED_ROUND_RETRY_FIRST_MS
    yield* routed.dueAt === undefined
      ? Queue.take(heldAsksChanged)
      : Effect.raceFirst(
          Effect.sleep(
            Math.max(
              0,
              routed.dueAt +
                RAISE_LATE_MARGIN_MS -
                (yield* Clock.currentTimeMillis),
            ),
          ),
          Queue.take(heldAsksChanged),
        )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError("Passing on asks their holders left failed.", {
            code: "held_ask_routing_failed",
            retryMs: heldAskRoutingRetryMs,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.andThen(Effect.sleep(heldAskRoutingRetryMs)),
            Effect.andThen(
              Effect.sync(() => {
                heldAskRoutingRetryMs = Math.min(
                  heldAskRoutingRetryMs * 2,
                  FAILED_ROUND_RETRY_LAST_MS,
                )
              }),
            ),
          ),
    ),
    Effect.forever,
    Effect.interruptible,
    Effect.forkScoped,
  )
  for (const { taskId } of pending) yield* recoverAtBoot(taskId)
  for (const taskId of yield* openReviewedRequests().pipe(
    Effect.provideService(TaskQueryService, queries),
  ))
    yield* recoverAtBoot(taskId)
  const failing = new Map<
    string,
    { readonly failures: number; readonly retryAt: number }
  >()
  const seatedElsewhere = new Map<string, number>()
  const availability = yield* Effect.serviceOption(ComputerAvailability)
  const membershipKnownAt = Option.isSome(availability)
    ? (yield* availability.value.startedAt) +
      MEMBERSHIP_CHECK_AFTER_START_MILLIS
    : 0
  const modelCallsAnswered = yield* PubSub.subscribe(
    (yield* AuthorizedModelEgressService).modelCallsAnswered,
  )
  yield* Effect.gen(function* () {
    const first = yield* PubSub.take(modelCallsAnswered)
    const rest = yield* PubSub.takeUpTo(
      modelCallsAnswered,
      yield* PubSub.remaining(modelCallsAnswered),
    )
    const distinct = new Map(
      [first, ...rest].map((answered) => [
        [
          answered.taskId,
          answered.attemptId,
          answered.connectionPersonId,
          answered.accessProviderId,
          answered.routeId,
          answered.modelId,
        ].join("\n"),
        answered,
      ]),
    )
    for (const answered of distinct.values())
      yield* liftUsageLimitWaits(answered)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "Usage-limit waits were not checked after a model call got through.",
            { code: "usage_limit_lift_failed", cause: Cause.pretty(cause) },
          ),
    ),
    Effect.forever,
    Effect.interruptible,
    Effect.forkScoped,
  )
  let clockRetryMs = FAILED_ROUND_RETRY_FIRST_MS
  const pacing = makeSchedulePacing()
  const holders = yield* Effect.serviceOption(TaskHolders)
  if (Option.isSome(holders)) {
    const claims = yield* PubSub.subscribe(holders.value.claimed)
    yield* PubSub.take(claims).pipe(
      Effect.flatMap((taskId) =>
        seatedElsewhere.delete(taskId)
          ? Queue.offer(changed, undefined).pipe(Effect.asVoid)
          : Effect.void,
      ),
      Effect.forever,
      Effect.interruptible,
      Effect.forkScoped,
    )
  }
  yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    for (const [taskId, retryAt] of seatedElsewhere)
      if (retryAt <= now) seatedElsewhere.delete(taskId)
    const resting = new Set([
      ...[...failing].flatMap(([taskId, state]) =>
        state.retryAt > now ? [taskId] : [],
      ),
      ...seatedElsewhere.keys(),
    ])
    const nowAt = new Date(now).toISOString()
    const dueRows = yield* database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(lte(taskRows.dueAt, nowAt))
      .all()
    yield* pacing.round(new Set(dueRows.map((row) => row.taskId)))
    for (const taskId of yield* pacing.held) resting.add(taskId)
    for (const { taskId } of dueRows)
      if (!resting.has(taskId) && !(yield* taskSeatedHere(taskId))) {
        seatedElsewhere.set(taskId, Number.POSITIVE_INFINITY)
        resting.add(taskId)
      }
    const due = yield* requests.expireDue(nowAt, resting)
    yield* pacing.due(new Set(due.schedulesDue).size)
    const applied = yield* Effect.forEach(due.awaitingDomain, (taskId) =>
      taskInteractions.applyAnswer(taskId).pipe(
        Effect.as(Option.none<DueTaskFailure>()),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.succeed(
                Option.some({ taskId, cause: Cause.pretty(cause) }),
              ),
        ),
      ),
    )
    const fired = yield* Effect.forEach(
      [...new Set(due.schedulesDue)],
      (taskId) =>
        fireDueTaskSchedules({ taskId, now, pacing }).pipe(
          Effect.tap((fired) =>
            Effect.sync(() => {
              if (fired === "seat_elsewhere")
                seatedElsewhere.set(taskId, Number.POSITIVE_INFINITY)
              if (fired === "membership_checking")
                seatedElsewhere.set(taskId, membershipKnownAt)
            }),
          ),
          Effect.as(Option.none<DueTaskFailure>()),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.succeed(
                  Option.some({ taskId, cause: Cause.pretty(cause) }),
                ),
          ),
        ),
    )
    const failed = [
      ...due.failed,
      ...applied.flatMap(Option.toArray),
      ...fired.flatMap(Option.toArray),
    ]
    for (const taskId of [
      ...due.settled,
      ...due.awaitingDomain,
      ...due.schedulesDue,
    ])
      if (!failed.some((failure) => failure.taskId === taskId))
        failing.delete(taskId)
    for (const { taskId, cause } of failed) {
      const failures = (failing.get(taskId)?.failures ?? 0) + 1
      const refused =
        failures >= APPLY_FAILURES_BEFORE_REFUSAL &&
        due.awaitingDomain.includes(taskId) &&
        (yield* requests
          .recordApplied({
            requestTaskId: taskId,
            applied: {
              refusal: {
                code: "failed",
                message: `The answer was given, but applying it failed ${failures} times, so nothing it allowed was done. Ask again or try another way.`,
              },
            },
          })
          .pipe(
            Effect.as(true),
            Effect.catch((recordCause) =>
              Effect.logError(
                "The answer its domain could not apply could not be recorded as refused either.",
                { taskId, cause: recordCause },
              ).pipe(Effect.as(false)),
            ),
          ))
      if (refused) {
        yield* Effect.logError(
          "An answer its domain could not apply is recorded as refused, so the asking Task hears it.",
          { taskId, failures, cause },
        )
        failing.delete(taskId)
        continue
      }
      const backoff = Math.min(100 * 2 ** (failures - 1), 300_000)
      failing.set(taskId, { failures, retryAt: now + backoff })
      yield* Effect.logError(
        "A due request or event Task, or an answer its domain applies, could not settle yet and will retry.",
        {
          taskId,
          failures,
          retryInMs: backoff,
          cause,
        },
      )
    }
    if (failing.size > 0) {
      const stillDue = new Set(
        (yield* database.db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(
            and(
              inArray(taskRows.taskId, [...failing.keys()]),
              isNotNull(taskRows.dueAt),
            ),
          )
          .all()).map((row) => row.taskId),
      )
      for (const taskId of failing.keys())
        if (!stillDue.has(taskId)) failing.delete(taskId)
    }
    const next = yield* database.db
      .select({ at: taskRows.dueAt })
      .from(taskRows)
      .where(
        and(
          isNotNull(taskRows.dueAt),
          notInArray(taskRows.taskId, [
            ...failing.keys(),
            ...seatedElsewhere.keys(),
            ...(yield* pacing.held),
          ]),
        ),
      )
      .orderBy(asc(taskRows.dueAt))
      .limit(1)
      .get()
    const wakes = [
      ...(next?.at === null || next === undefined ? [] : [Date.parse(next.at)]),
      ...Option.toArray(yield* pacing.recheckInMs).map((inMs) => now + inMs),
      ...[...failing.values()].map((state) => state.retryAt),
      ...[...seatedElsewhere.values()].filter(Number.isFinite),
    ]
    clockRetryMs = FAILED_ROUND_RETRY_FIRST_MS
    if (wakes.length === 0) {
      yield* Queue.take(changed)
    } else {
      const delay = Math.max(
        0,
        Math.min(...wakes) - (yield* Clock.currentTimeMillis),
      )
      yield* Effect.raceFirst(Effect.sleep(delay), Queue.take(changed))
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError("Request Task clock failed.", {
            code: "request_task_clock_failed",
            retryMs: clockRetryMs,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.andThen(Effect.sleep(clockRetryMs)),
            Effect.andThen(
              Effect.sync(() => {
                clockRetryMs = Math.min(
                  clockRetryMs * 2,
                  FAILED_ROUND_RETRY_LAST_MS,
                )
              }),
            ),
          ),
    ),
    Effect.forever,
    Effect.interruptible,
    Effect.forkScoped,
  )
})
