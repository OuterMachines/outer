import { liveAttemptOf } from "#outer/execution-core/rows"
import { notePersonStart } from "#outer/task/triggers/schedule-pacing"
import {
  RAISE_PAYLOAD_KEY,
  type RaisePayload,
  raiseOfPayload,
} from "@outer/gate/contracts/raise"
import { personRef } from "@outer/gate/contracts/context-identity"
import { acceptAnswer } from "#outer/execution-core/accept"
import { completeTaskDatabaseTool } from "#outer/execution-core/tool-result"
import { questionAskOfPayload } from "@outer/gate/contracts/question"
import {
  parentTaskIdOf,
  questionAnsweredText,
  questionCommandKey,
  questionTakerAbove,
  takesQuestionTurn,
  taskIsAbove,
} from "#outer/task/core/question-rise"
import {
  ASK_SHOWN_REASON,
  HELD_BY_METADATA_KEY,
  heldByOf,
  metadataHeldBy,
  metadataShownBy,
  PERSON_ONLY_ASK_KEY,
  shownByOf,
} from "#outer/task/core/held-asks"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import {
  askingTaskName,
  cardAsks,
  cardCommandKey,
  cardHolderOf,
  cardSettledText,
  raisedCard,
  type RaisedCard,
} from "#outer/task/core/card-wake"
import { askedInRootId } from "#outer/task/core/started-from"
import { pointOfContactOf } from "#outer/task/core/point-of-contact"
import { defaultRootFor } from "#outer/spaces/default-root"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import type {
  GatewayJsonObject,
  GatewayRecord,
} from "@outer/gate/contracts/common"
import { reviewerAnswerBound } from "#outer/task/core/reviewer-approval"
import { REVIEWER_TASK_TOOLS } from "@outer/gate/contracts/task-tools"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { PersonAddressedInteractionRecordSchema } from "@outer/gate/contracts/person-addressed-interaction"
import {
  CARD_SETTLED_SOURCE,
  QUESTION_SETTLED_SOURCE,
  TASK_SCHEMA_VERSION,
  TaskSettlementSchema,
  type TaskRecord,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  type ExternalTaskResult,
  type RequestApplied,
  type RequestPassedOn,
  type RequestRefusal,
  type RequestReviewer,
  type RequestTaskResult,
} from "@outer/gate/contracts/task-external"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, asc, eq, isNotNull, like, lte } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  type RuntimeInteractionRecord,
  RuntimeInteractionContractError,
  RuntimeInteractionNotFoundError,
  RuntimeInteractionOwnershipError,
  RuntimeInteractionRequestCollisionError,
  RuntimeInteractionTerminalCollisionError,
  SettleInteractionInputSchema,
  toInteractionRecord,
  type RuntimeInteractionRegistration,
  type RuntimeInteractionRepositoryError,
  type SettleRuntimeInteractionInput,
} from "#outer/runtime/interaction-repository"
import { Journal } from "#outer/journal/journal"
import {
  admitInteractionAddressees,
  authorizeInteractionAddressee,
} from "#outer/runtime/person-addressed-interaction-authority"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { requireTaskSpace } from "#outer/roots/root-space"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  answerMatchesStored,
  questionAnswerResponse,
  validateRequestAnswer,
} from "#outer/task/core/request-answer"
import { secretAnswerIssue } from "#outer/task/core/question-secrets"
import { claimAnsweredFiles } from "#outer/task/core/question-files"
import { PairedUploadService } from "#outer/apps/paired-upload-service"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { answeredFilesOf } from "#outer/conversation/task-answered-files"
import { taskMessageFiles } from "#outer/conversation/task-message-files"
import { storedTask } from "#outer/task/composition/task-delivery"
import { taskTitleLineOf } from "#outer/task/composition/task-node-plan"
import { questionOfPayload } from "@outer/gate/contracts/question"
import {
  activeRequestReviewer,
  namedReviewer,
  reviewerMayAnswer,
  findRequestTask,
  openRequestsOf,
  RequestReviewUnavailable,
  actionReviewPrompt,
  requestReviewPrompt,
  type ReviewJudgement,
  settledReviewJudgement,
  reviewablePayload,
  reviewedActionText,
  reviewerOf,
  reviewerSelection,
  standingReviewerOf,
} from "#outer/task/core/request-review"
import { ReviewerSessions, reviewEnded } from "#outer/task/core/reviewer-tools"
import { taskReadRestriction } from "#outer/task/core/read-restriction"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import {
  RelatedTaskAdmission,
  RelatedTaskAdmissionError,
} from "#outer/task/core/related-task-admission"
import {
  AnsweredAsks,
  AskHeldElsewhere,
  askHeldElsewhereIn,
  AskRefused,
} from "#outer/task/core/task-ask-error"
import { relayTaskAsk } from "#outer/task/core/task-ask-relay"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  nothingGathered,
  type OfferedPlacesHeld,
} from "#outer/execution-host/space-place-attachments"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { taskRowsChanged } from "#outer/task/persistence/task-row-generations"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import {
  requestAnswerAwaitsDomain,
  requestExpiresAt,
  requestRecordOf,
  REQUEST_RECOVERY_PAGE,
  SETTLED_REQUEST_RECOVERY_MILLIS,
  settledRequestsBelowRoots,
  taskBaseDueAt,
  taskClockDueAt,
  taskScheduleDueAt,
  waitingCardsBelowRoots,
  taskApprovalKey,
} from "#outer/task/persistence/request-task-projection"
import {
  commitTaskEntry,
  commitTaskUpdated,
  WITHHELD_REFUSAL_MESSAGE,
  taskRequestAppliedKind,
  taskRequestedKind,
  taskSettledKind,
} from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

type RequestEffect<A> = Effect.Effect<A, RuntimeInteractionRepositoryError>

const AUTO_APPROVE_TITLE_NUMBER = /^Auto Approve #(\d+)$/u

const RequestTitleSchema = Schema.Struct({
  presentation: Schema.Struct({ title: Schema.String }),
})

function requestTitle(payload: RuntimeInteractionRecord["payload"]) {
  const shown = Schema.decodeUnknownOption(RequestTitleSchema)(payload)
  const question = questionOfPayload(payload)
  const title = (
    question?.title ??
    (Option.isSome(shown) ? shown.value.presentation.title : "")
  ).trim()
  if (title !== "") return { title }
  const prompt = taskTitleLineOf(requestGoal(payload).details ?? "")
  return prompt === "" ? {} : { title: prompt }
}

const RequestMessageSchema = Schema.Struct({
  presentation: Schema.Struct({ message: Schema.String }),
})

function requestGoal(payload: RuntimeInteractionRecord["payload"]) {
  const shown = Schema.decodeUnknownOption(RequestMessageSchema)(payload)
  const message = (
    questionOfPayload(payload)?.prompt ??
    (Option.isSome(shown) ? shown.value.presentation.message : "")
  ).trim()
  return {
    statement: "Respond to a request",
    details: message === "" ? null : message,
  }
}

function requestOnTheWire(
  input: (RuntimeInteractionRecord | RuntimeInteractionRegistration) & {
    readonly review?: boolean | undefined
    readonly waits?: boolean
  },
  addressing: RuntimeInteractionRecord["addressing"],
) {
  const { review: _review, waits: _waits, ...interaction } = input
  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))(
    JSON.stringify({ ...interaction, addressing }),
  )
}

export class RequestDomainRefusal extends Data.TaggedError(
  "RequestDomainRefusal",
)<RequestRefusal> {}

export class RequestAnswerWaitError extends Data.TaggedError(
  "RequestAnswerWaitError",
)<{
  readonly requestTaskId: string
  readonly message: string
  readonly expired: boolean
}> {}

export type DueTaskFailure = {
  readonly taskId: string
  readonly cause: string
}

export type RegisteredRequest = RuntimeInteractionRecord & {
  readonly requestTaskId: string
  readonly reviewed: boolean
}

export type RequestAnswer = {
  readonly response: RuntimeInteractionRecord["response"]
  readonly answeredBy: "person" | "reviewer"
  readonly reviewTaskId: string | null
}

type AnsweredBy = NonNullable<RequestTaskResult["answeredBy"]>

type ReviewerWithModel = {
  readonly pluginId: string
  readonly reviewer: RequestReviewer
  readonly selection: ExecutionSelectionTuple
}

export type RequestTaskServiceApi = {
  readonly beforeRegistering: (input: {
    readonly taskId: string
    readonly attemptId: string | null
  }) => RequestEffect<OfferedPlacesHeld>
  readonly registerInteraction: (
    interaction: (RuntimeInteractionRecord | RuntimeInteractionRegistration) & {
      readonly review?: boolean | undefined
      readonly waits?: boolean
    },
    appliedByDomain?: boolean,
  ) => RequestEffect<RegisteredRequest>
  readonly recordApplied: (input: {
    readonly requestTaskId: string
    readonly applied: RequestApplied
  }) => RequestEffect<boolean>
  readonly settleInteraction: (
    input: SettleRuntimeInteractionInput,
  ) => RequestEffect<RuntimeInteractionRecord>
  readonly settleReviewed: (input: {
    readonly requestTaskId: string
    readonly outcome: RequestTaskResult["outcome"]
    readonly response: RuntimeInteractionRecord["response"]
    readonly answeredBy: AnsweredBy
  }) => RequestEffect<void>
  readonly settleByTask: (input: {
    readonly requestTaskId: string
    readonly answererTaskId: string
    readonly answererAttemptId: string
    readonly response: NonNullable<RuntimeInteractionRecord["response"]>
  }) => RequestEffect<void>
  readonly startReview: (requestTaskId: string) => RequestEffect<void>
  readonly scoreAction: (input: {
    readonly askingTaskId: string
    readonly askingAttemptId: string
    readonly kind: string
    readonly payload: GatewayRecord
    readonly timeoutMs: number
  }) => RequestEffect<ReviewJudgement>
  readonly passOn: (input: {
    readonly requestTaskId: string
    readonly passedOn: RequestPassedOn
  }) => RequestEffect<RegisteredRequest>
  readonly moveAsk: (input: {
    readonly requestTaskId: string
    readonly fromTaskId: string
    readonly toTaskId: string
    readonly at: string
  }) => RequestEffect<boolean>
  readonly pointOfContactOf: (
    taskId: string,
  ) => RequestEffect<string | undefined>
  readonly showAsk: (input: {
    readonly requestTaskId: string
    readonly byTaskId: string
    readonly holderTaskId?: string | undefined
    readonly at: string
  }) => RequestEffect<boolean>
  readonly awaitAnswer: (input: {
    readonly requestTaskId: string
    readonly timeoutMs?: number
  }) => Effect.Effect<RequestAnswer, RequestAnswerWaitError>
  readonly reviewJudgement: (input: {
    readonly reviewTaskId: string
    readonly timeoutMs: number
  }) => Effect.Effect<ReviewJudgement>
  readonly waitForRequest: (input: {
    readonly taskId: string
    readonly requestId: string
  }) => RequestEffect<void>
  readonly waitOnApprovalsAskedBy: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly rootId: string
  }) => RequestEffect<void>
  readonly takeHeldApproval: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly placeId: string
    readonly computerId?: string | undefined
    readonly spaceId?: string | undefined
    readonly rootId?: string | undefined
    readonly personId?: string | undefined
    readonly parentTaskId?: string | undefined
    readonly declarationKey?: string | undefined
    readonly permission: string
    readonly patterns: ReadonlyArray<string>
    readonly onTaken?:
      | ((held: {
          readonly requestTaskId: string
          readonly optionId: "approve" | "approve_task" | "approve_remember"
        }) => void)
      | undefined
  }) => RequestEffect<boolean>
  readonly reserveCommandChildApproval: (input: {
    readonly requestTaskId: string
    readonly parentTaskId: string
    readonly childKey: string
    readonly spaceId: string
    readonly rootId: string
    readonly personId: string
    readonly placeId: string
    readonly computerId: string
    readonly command: string
  }) => RequestEffect<string>
  readonly bindCommandChildApproval: (input: {
    readonly reservationToken: string
    readonly requestTaskId: string
    readonly childTaskId: string
  }) => RequestEffect<void>
  readonly releaseCommandChildReservation: (
    reservationToken: string,
  ) => RequestEffect<void>
  readonly expireDue: (
    now: string,
    skip?: ReadonlySet<string>,
  ) => RequestEffect<{
    readonly settled: ReadonlyArray<string>
    readonly failed: ReadonlyArray<DueTaskFailure>
    readonly awaitingDomain: ReadonlyArray<string>
    readonly schedulesDue: ReadonlyArray<string>
  }>
  readonly closeRequestsForTask: (taskId: string) => RequestEffect<void>
  readonly closeRequest: (requestTaskId: string) => RequestEffect<void>
  readonly raisedCards: Stream.Stream<RaisedCard>
  readonly tellRecentlySettled: Effect.Effect<void>
  readonly relayingAsks: <A, E, R>(
    attempt: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | RuntimeInteractionRepositoryError, R>
}

export class RequestTaskService extends Context.Service<
  RequestTaskService,
  RequestTaskServiceApi
>()("@outer/distro/RequestTaskService") {}

const AskedPermissionSchema = Schema.Struct({
  permission: Schema.String,
  patterns: Schema.Array(Schema.String),
  metadata: Schema.optional(
    Schema.Struct({
      placeId: Schema.optional(Schema.String),
      placeComputer: Schema.optional(Schema.String),
    }),
  ),
})
const ApprovedPermissionSchema = Schema.Struct({
  kind: Schema.Literal("permission"),
  payload: AskedPermissionSchema,
  response: Schema.Struct({
    optionId: Schema.Literals(["approve", "approve_task", "approve_remember"]),
  }),
})

const stateContract = (cause: unknown) =>
  cause instanceof RuntimeInteractionContractError ||
  cause instanceof RuntimeInteractionNotFoundError ||
  cause instanceof RuntimeInteractionOwnershipError ||
  cause instanceof RuntimeInteractionRequestCollisionError ||
  cause instanceof RuntimeInteractionTerminalCollisionError

const carriesOwnSentence = (
  cause: unknown,
): cause is AskRefused | AskHeldElsewhere | RelatedTaskAdmissionError =>
  cause instanceof AskRefused ||
  cause instanceof AskHeldElsewhere ||
  cause instanceof RelatedTaskAdmissionError

const contractFailure = (cause: unknown) =>
  stateContract(cause)
    ? cause
    : new RuntimeInteractionContractError({
        message: carriesOwnSentence(cause)
          ? cause.message
          : "The request or event Task operation failed.",
        cause,
      })

const failsAsContract = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((cause) =>
      stateContract(cause) || carriesOwnSentence(cause)
        ? Effect.void
        : Effect.logWarning("The request or event Task operation failed.", {
            cause: Cause.pretty(Cause.fail(cause)),
          }),
    ),
    Effect.mapError(contractFailure),
  )

function immutableRequest(record: RuntimeInteractionRecord) {
  const { review: _review, ...payload } = record.payload
  return {
    id: record.id,
    personId: record.personId,
    spaceId: record.spaceId,
    rootId: record.rootId,
    taskId: record.taskId,
    attemptId: record.attemptId,
    kind: record.kind,
    addressing: record.addressing,
    payload,
    createdAt: record.createdAt,
  }
}

export const requestTaskServiceLayer = Layer.effect(
  RequestTaskService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const database = yield* SqliteGatewayDatabase
    const journal = yield* Journal
    const related = yield* RelatedTaskAdmission
    const tasks = yield* OuterTaskRepository
    const queries = yield* TaskQueryService
    const commands = yield* TaskCommandService
    const conversations = yield* ConversationReader
    const identities = yield* ContextIdentityPersistenceRepository
    const spaces = yield* OuterSpacesRepository
    const rulesStore = yield* SpaceRulesStore
    const uploads = yield* Effect.serviceOption(PairedUploadService)
    const fileStore = yield* Effect.serviceOption(MessageFileStore)
    const seatSources = yield* Effect.context<LocalComputerIdentity>()
    const reviewerSources =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof activeRequestReviewer>>
      >()

    const bind = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(OuterSpacesRepository, spaces),
        Effect.provideService(ConversationReader, conversations),
        Effect.provideService(TaskQueryService, queries),
        Effect.provideService(RelatedTaskAdmission, related),
        Effect.provideService(SqliteGatewayDatabase, database),
        failsAsContract,
      )
    const frontOf = (task: TaskView) =>
      askedInRootId({ task, taskOf: queries.getTask })
    const contactOf = (task: TaskView) =>
      pointOfContactOf({
        task,
        ports: {
          taskOf: queries.getTask,
          conversationOf: ({ spaceId, personId }) =>
            defaultRootFor({ spaceId, viewer: personId }).pipe(
              Effect.provideService(SpaceRulesStore, rulesStore),
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.map((root) =>
                Option.isSome(root) ? root.value.taskId : undefined,
              ),
              Effect.orElseSucceed(() => undefined),
            ),
        },
      })
    const firstHolderOf = (input: {
      readonly asking: TaskView
      readonly payload: GatewayRecord
      readonly addressedTo: string
    }) =>
      Effect.gen(function* () {
        if (input.addressedTo !== input.asking.identity.personId)
          return undefined
        if (input.payload[PERSON_ONLY_ASK_KEY] === true) return undefined
        if (questionAskOfPayload(input.payload)?.to === "parent") {
          const taker = yield* questionTakerAbove({
            task: input.asking,
            taskOf: (taskId) =>
              queries.getTask(taskId).pipe(Effect.map(Option.getOrUndefined)),
          })
          if (taker !== undefined) return taker.taskId
        }
        const contact = yield* contactOf(input.asking)
        if (contact === undefined || contact === input.asking.taskId)
          return undefined
        const found = Option.getOrUndefined(yield* queries.getTask(contact))
        return found !== undefined && takesQuestionTurn(found)
          ? contact
          : undefined
      })
    const changeHold = (input: {
      readonly requestTaskId: string
      readonly fromTaskId: string
      readonly metadata: (task: TaskView) => NonNullable<TaskView["metadata"]>
      readonly key: ReadonlyArray<string>
      readonly reason: string
    }) =>
      bind(
        commands.withTaskTransaction(
          input.requestTaskId,
          Effect.gen(function* () {
            const task = yield* requiredTask(input.requestTaskId)
            if (
              task.settlement?.lifecycle === "terminal" ||
              heldByOf(task.metadata)?.taskId !== input.fromTaskId
            )
              return false
            yield* tasks.writePendingTask(task.taskId)
            yield* commitTaskUpdated({
              journal,
              place: yield* conversations.placeOfTask(task.taskId),
              taskId: task.taskId,
              updated: {
                changed: { metadata: input.metadata(task) },
                removed: [],
                reason: input.reason,
              },
              key: input.key,
              author: { kind: "runtime", personId: task.identity.personId },
            })
            return true
          }),
        ),
      )
    const moveAsk: RequestTaskServiceApi["moveAsk"] = (input) =>
      changeHold({
        requestTaskId: input.requestTaskId,
        fromTaskId: input.fromTaskId,
        metadata: (task) =>
          metadataHeldBy(task.metadata, {
            taskId: input.toTaskId,
            toldAt: input.at,
          }),
        key: [HELD_BY_METADATA_KEY, input.toTaskId, input.at],
        reason: "The Task holding this ask passed it on to the Task above it.",
      })
    const showAsk: RequestTaskServiceApi["showAsk"] = (input) =>
      changeHold({
        requestTaskId: input.requestTaskId,
        fromTaskId: input.holderTaskId ?? input.byTaskId,
        metadata: (task) =>
          metadataShownBy(task.metadata, {
            taskId: input.byTaskId,
            at: input.at,
          }),
        key: [HELD_BY_METADATA_KEY, "shown", input.byTaskId],
        reason: ASK_SHOWN_REASON,
      }).pipe(
        Effect.tap((shown) =>
          shown
            ? Effect.logInfo(
                `Request Task ${input.requestTaskId} is shown to its person by Task ${input.byTaskId}.`,
                { code: "held_ask_shown" },
              )
            : Effect.void,
        ),
      )
    const requiredTask = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.flatMap((task) =>
          Option.isSome(task)
            ? Effect.succeed(task.value)
            : Effect.fail(
                new RuntimeInteractionNotFoundError({
                  requestId: taskId,
                  message: `Task ${taskId} was not found.`,
                }),
              ),
        ),
      )
    const autoApproveTitle = (taskId: string, spaceId: string) =>
      Effect.gen(function* () {
        const earlier = yield* database.db
          .select({ title: taskRows.title })
          .from(taskRows)
          .where(
            and(
              eq(taskRows.spaceId, spaceId),
              like(taskRows.title, "Auto Approve #%"),
            ),
          )
          .all()
        const placed = Math.max(
          0,
          ...earlier.flatMap(({ title }) => {
            const number = AUTO_APPROVE_TITLE_NUMBER.exec(title ?? "")?.[1]
            return number === undefined ? [] : [Number(number)]
          }),
        )
        return `Auto Approve #${placed + 1}`
      }).pipe(
        Effect.mapError(
          (cause) =>
            new RelatedTaskAdmissionError({
              taskId,
              message: "The Auto Approve title could not be numbered.",
              disposition: "retry",
              cause,
            }),
        ),
      )

    const requestRow = (requestId: string) =>
      database.db
        .select()
        .from(outerRequestTaskProjection)
        .where(eq(outerRequestTaskProjection.interactionId, requestId))
        .get()
    const requestTask = (requestId: string) =>
      Effect.gen(function* () {
        const row = yield* requestRow(requestId)
        if (row === undefined)
          return yield* new RuntimeInteractionNotFoundError({
            requestId,
            message: `Request Task ${requestId} was not found.`,
          })
        return { row, task: yield* requiredTask(row.requestTaskId) }
      })
    const recordOf = (task: TaskRecord) =>
      requestRecordOf({ database, task }).pipe(
        Effect.flatMap((record) =>
          record === null
            ? Effect.fail(
                new RuntimeInteractionContractError({
                  message: "The request Task's body is unavailable.",
                }),
              )
            : Effect.succeed(record),
        ),
      )
    const attemptOf = (task: TaskView, attemptId: string) => {
      const attempt = task.attempts.find(
        (candidate) => candidate.execution.attemptRef.attemptId === attemptId,
      )
      return attempt === undefined
        ? Effect.fail(
            new RuntimeInteractionOwnershipError({
              requestId: task.taskId,
              message:
                "A request or event Task must be created by an admitted Attempt of its asking Task.",
            }),
          )
        : Effect.succeed(attempt)
    }
    const settledRequests = yield* Queue.unbounded<string>()
    const raisedCards = yield* Queue.unbounded<RaisedCard>()
    const contentOf = (value: unknown) =>
      Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(value).pipe(
        Effect.flatMap(journal.content),
      )
    const refuseAnswer = (requestId: string) =>
      Effect.mapError(
        (cause: unknown) =>
          new RuntimeInteractionOwnershipError({
            requestId,
            message:
              cause instanceof Error && cause.message.length > 0
                ? cause.message
                : "The answer is not a valid answer to this request.",
            cause,
          }),
      )

    const settle = (input: {
      readonly task: TaskRecord
      readonly result: ExternalTaskResult
      readonly response: RuntimeInteractionRecord["response"]
      readonly author: JournalAuthorInput
      readonly at: string
      readonly outcome?: "succeeded" | "failed" | "canceled"
    }) =>
      Effect.gen(function* () {
        const body =
          input.response === null ? null : yield* contentOf(input.response)
        const result = { ...input.result, bodyRef: body?.digest ?? null }
        const summary =
          result.kind === "request"
            ? `Request ${result.outcome}.`
            : `Event ${result.outcome}.`
        const outcome = input.outcome ?? "succeeded"
        const settlementInput = {
          lifecycle: "terminal",
          terminalOutcome: {
            kind: outcome,
            summary,
            recordedAt: input.at,
            evidenceRefs: [],
          },
          continuation: null,
          resourceUsage: { measurements: [], debitRefs: [], evidenceRefs: [] },
          evidenceRefs: [],
          sequence: 1,
          recordedAt: input.at,
          externalResult: result,
        }
        const settlement =
          yield* Schema.decodeUnknownEffect(TaskSettlementSchema)(
            settlementInput,
          )
        const answeredBy =
          input.result.kind === "request" ? input.result.answeredBy : undefined
        const resultAttempt = latestOwnAttempt(input.task)
        yield* tasks.writePendingTask(input.task.taskId)
        yield* commitTaskEntry({
          journal,
          place: yield* conversations.placeOfTask(input.task.taskId),
          taskId: input.task.taskId,
          kind: taskSettledKind,
          value: {
            status: outcome,
            resultRef:
              resultAttempt?.settlement?.lifecycle === "terminal" &&
              resultAttempt.condition !== "crashed" &&
              resultAttempt.condition !== "interrupted"
                ? resultAttempt.attemptId
                : input.task.taskId,
            resultRecordedAt: settlement.recordedAt,
            resultOutcome: outcome,
            awaitingApplication: requestAnswerAwaitsDomain({
              ...input.task,
              settlement,
            }),
            outcome,
            sequence: settlement.sequence,
          },
          content: [
            yield* Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(
              settlement,
            ),
          ],
          contentObjects: body === null ? [] : [body],
          idempotencyKey: ["task.settled"],
          author: input.author,
          causes:
            answeredBy?.kind === "person"
              ? [
                  {
                    factId: answeredBy.settlementRef,
                    payloadDigest: answeredBy.settlementRef,
                  },
                ]
              : [],
        })
        yield* completeTaskDatabaseTool(input.task.taskId)
        if (input.result.kind === "request")
          yield* afterSqliteTransactionCommit(
            Queue.offer(settledRequests, input.task.taskId).pipe(Effect.asVoid),
            database,
            `question-settled:${input.task.taskId}`,
          )
        yield* commands.releaseWithin([input.task.taskId])
      })

    const tellHolder = (input: {
      readonly holder: TaskRecord
      readonly turnId: string
      readonly toldKey: string
      readonly source: string
      readonly text: string
      readonly metadata: GatewayJsonObject
      readonly at: string
      readonly byPerson: boolean
    }) =>
      Effect.gen(function* () {
        const holderId = input.holder.taskId
        if (
          (yield* conversations.turn({
            taskId: holderId,
            turnId: input.turnId,
          })) !== undefined ||
          (yield* conversations.turn({
            taskId: holderId,
            turnId: yield* taskSteeringTurnId({
              taskId: holderId,
              commandKey: input.toldKey,
            }),
          })) === undefined
        )
          return
        const told = commands.appendTurn({
          schemaVersion: TASK_SCHEMA_VERSION,
          taskId: holderId,
          turnId: input.turnId,
          from: { kind: "outer", reason: input.source },
          origin: {
            kind: "system",
            personId: input.holder.identity.personId,
            source: input.source,
            occurredAt: input.at,
          },
          submission: {
            kind: "prompt",
            parts: [{ kind: "text", text: input.text }],
          },
          evidenceRefs: [],
          metadata: input.metadata,
        })
        yield* commands.withTaskTransaction(
          holderId,
          acceptAnswer({
            taskId: holderId,
            turnId: input.turnId,
            record: told,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, database)),
        )
        if (
          input.byPerson &&
          (yield* liveAttemptOf(holderId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.orElseSucceed(() => null),
          )) === undefined
        )
          yield* notePersonStart([holderId])
      })

    const tellWhoWasAsked = (requestTaskId: string) =>
      Effect.gen(function* () {
        const task = Option.getOrUndefined(
          yield* queries.getTask(requestTaskId),
        )
        const request = task?.external
        const result = task?.settlement?.externalResult
        if (
          task === undefined ||
          request?.kind !== "request" ||
          result?.kind !== "request"
        )
          return
        const record = yield* requestRecordOf({ database, task })
        if (record === null) return
        const at = task.settlement?.recordedAt ?? task.updatedAt
        const asking = Option.getOrUndefined(
          yield* queries.getTask(request.askingTaskId),
        )
        if (
          asking !== undefined &&
          result.answeredBy?.kind === "person" &&
          asking.settlement?.lifecycle !== "terminal"
        )
          yield* notePersonStart([asking.taskId])
        if (questionAskOfPayload(record.payload)?.to !== "parent") {
          if (asking === undefined) return
          const frontTaskId =
            shownByOf(task.metadata)?.taskId ??
            heldByOf(task.metadata)?.taskId ??
            (yield* frontOf(asking))
          if (
            frontTaskId === asking.taskId ||
            (result.answeredBy?.kind === "task" &&
              result.answeredBy.taskId === frontTaskId)
          )
            return
          const front = Option.getOrUndefined(
            yield* queries.getTask(frontTaskId),
          )
          if (front === undefined || front.settlement?.lifecycle === "terminal")
            return
          const frontSeat = yield* taskSeatRoute({
            taskId: frontTaskId,
            spaceId: front.spaceRef.spaceId,
          }).pipe(Effect.provide(seatSources))
          if (frontSeat.kind !== "local") return
          yield* tellHolder({
            holder: front,
            turnId: `turn:card-settled:${requestTaskId}`,
            toldKey: cardCommandKey(requestTaskId),
            source: CARD_SETTLED_SOURCE,
            text: cardSettledText({
              asking: askingTaskName(asking),
              asks: cardAsks(record.payload),
              outcome: result.outcome,
            }),
            metadata: { card: { requestTaskId, outcome: result.outcome } },
            at,
            byPerson: result.answeredBy?.kind === "person",
          })
          return
        }
        const seen = new Set<string>()
        let current = asking
        while (current !== undefined) {
          const holderId = parentTaskIdOf(current)
          if (holderId === undefined || seen.has(holderId)) return
          seen.add(holderId)
          const holder = Option.getOrUndefined(yield* queries.getTask(holderId))
          if (holder === undefined) return
          current = holder
          if (
            (result.answeredBy?.kind === "task" &&
              result.answeredBy.taskId === holderId) ||
            holder.settlement?.lifecycle === "terminal"
          )
            continue
          yield* tellHolder({
            holder,
            turnId: `turn:question-settled:${requestTaskId}:${holderId}`,
            toldKey: questionCommandKey(requestTaskId),
            source: QUESTION_SETTLED_SOURCE,
            text: questionAnsweredText({
              question: questionOfPayload(record.payload),
              outcome: result.outcome,
            }),
            metadata: {
              question: { requestTaskId, outcome: result.outcome },
            },
            at,
            byPerson: result.answeredBy?.kind === "person",
          })
        }
      }).pipe(
        bind,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "A Task told of a question or card could not be told it was settled.",
                { requestTaskId, cause: Cause.pretty(cause) },
              ),
        ),
      )

    const requestPages = <E>(
      page: (after: string) => Effect.Effect<ReadonlyArray<string>, E>,
    ) =>
      Stream.paginate("", (after) =>
        page(after).pipe(
          Effect.map(
            (requestTaskIds) =>
              [
                requestTaskIds,
                requestTaskIds.length === REQUEST_RECOVERY_PAGE
                  ? Option.fromUndefinedOr(requestTaskIds.at(-1))
                  : Option.none<string>(),
              ] as const,
          ),
        ),
      )
    const tellSettledWithin = (millis: number) =>
      Effect.gen(function* () {
        const through = yield* Clock.currentTimeMillis
        yield* requestPages((after) =>
          settledRequestsBelowRoots(database, {
            after,
            since: new Date(through - millis).toISOString(),
            through: new Date(through).toISOString(),
          }),
        ).pipe(Stream.runForEach(tellWhoWasAsked))
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The recently settled requests whose holders may not have been told could not be listed.",
            { cause },
          ),
        ),
      )
    const untoldCard = (requestTaskId: string) =>
      Effect.gen(function* () {
        const task = Option.getOrUndefined(
          yield* queries.getTask(requestTaskId),
        )
        const request = task?.external
        if (
          task === undefined ||
          request?.kind !== "request" ||
          task.settlement?.lifecycle === "terminal" ||
          task.executor?.kind !== "person"
        )
          return undefined
        const asking = Option.getOrUndefined(
          yield* queries.getTask(request.askingTaskId),
        )
        const record = yield* requestRecordOf({ database, task })
        if (asking === undefined || record === null) return undefined
        const frontTaskId = cardHolderOf({
          request: task,
          reviewed: Option.isSome(reviewerOf(task)),
          payload: record.payload,
        })
        if (frontTaskId === undefined) return undefined
        const told = yield* conversations.turn({
          taskId: frontTaskId,
          turnId: yield* taskSteeringTurnId({
            taskId: frontTaskId,
            commandKey: cardCommandKey(requestTaskId),
          }),
        })
        return told === undefined
          ? raisedCard({
              requestTaskId,
              asking,
              frontTaskId,
              payload: record.payload,
              raisedAt: record.createdAt,
            })
          : undefined
      }).pipe(
        bind,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "A card still waiting on its person could not be read, so its front is not told of it.",
                { requestTaskId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(undefined)),
        ),
      )
    const untoldCards = requestPages((after) =>
      waitingCardsBelowRoots(database, after),
    ).pipe(
      Stream.mapEffect(untoldCard),
      Stream.filter(Predicate.isNotUndefined),
      Stream.catch((cause) =>
        Stream.fromEffect(
          Effect.logWarning(
            "The cards still waiting on their person could not be listed, so their fronts are not told of them.",
            { cause },
          ),
        ).pipe(Stream.drain),
      ),
    )
    yield* Queue.take(settledRequests).pipe(
      Effect.flatMap(tellWhoWasAsked),
      Effect.forever,
      Effect.forkScoped,
    )

    const heldFilesOf = (taskId: string) =>
      Effect.gen(function* () {
        const asker = yield* storedTask(database, taskId)
        return [
          ...(Option.isNone(asker)
            ? []
            : yield* taskMessageFiles({ conversations, task: asker.value })),
          ...(yield* answeredFilesOf(database, taskId)),
        ]
      }).pipe(Effect.orElseSucceed(() => []))

    const settleRequest = (settling: {
      readonly task: TaskView
      readonly record: RuntimeInteractionRecord
      readonly outcome: RequestTaskResult["outcome"]
      readonly response: RuntimeInteractionRecord["response"]
      readonly author: JournalAuthorInput
      readonly answeredBy?: AnsweredBy
      readonly at: string
    }) =>
      Effect.gen(function* () {
        const request = settling.task.external
        if (request?.kind !== "request")
          return yield* new RuntimeInteractionContractError({
            message: "Only a request Task takes a request result.",
          })
        const isAnswer =
          settling.outcome === "answered" || settling.outcome === "skipped"
        if (settling.task.settlement?.lifecycle === "terminal") {
          if (
            settling.task.settlement.externalResult?.outcome ===
              settling.outcome &&
            settling.record.response !== null &&
            answerMatchesStored({
              payload: settling.record.payload,
              stored: settling.record.response,
              sent: settling.response ?? { outcome: settling.outcome },
            })
          )
            return false
          return yield* new RuntimeInteractionTerminalCollisionError({
            requestId: settling.record.id,
            message: "This request Task already has its first result.",
          })
        }
        const answerPersonId =
          settling.author.kind === "person"
            ? "person" in settling.author
              ? settling.author.person.contextIdentityId
              : settling.author.personId
            : settling.record.personId
        const fileQuestion = questionOfPayload(settling.record.payload)
        const claimed =
          !isAnswer || settling.response === null || fileQuestion === undefined
            ? ({ kind: "claimed", response: settling.response } as const)
            : yield* claimAnsweredFiles({
                question: fileQuestion,
                response: settling.response,
                personId: answerPersonId,
                spaceId: settling.record.spaceId,
                held: yield* heldFilesOf(settling.record.taskId),
                uploads,
                store: fileStore,
              })
        if (claimed.kind === "refused")
          return yield* new RuntimeInteractionOwnershipError({
            requestId: settling.record.id,
            message: claimed.message,
          })
        const input = {
          ...settling,
          response:
            !isAnswer || claimed.response === null
              ? claimed.response
              : questionAnswerResponse({
                  payload: settling.record.payload,
                  response: claimed.response,
                }),
        }
        const timestamp = Date.parse(input.at)
        if (
          !Number.isFinite(timestamp) ||
          new Date(timestamp).toISOString() !== input.at ||
          input.at < input.record.createdAt
        )
          return yield* new RuntimeInteractionContractError({
            message:
              "A request result must have a canonical time at or after its request.",
          })
        if (isAnswer && input.at >= request.expiresAt)
          return yield* new RuntimeInteractionTerminalCollisionError({
            requestId: input.record.id,
            message: "This request Task has expired.",
          })
        if (isAnswer && input.response === null)
          return yield* new RuntimeInteractionOwnershipError({
            requestId: input.record.id,
            message: "An answer carries its response.",
          })
        if (isAnswer && input.response !== null)
          yield* validateRequestAnswer({
            payload: input.record.payload,
            response: input.response,
          }).pipe(refuseAnswer(input.record.id))
        const asked = questionOfPayload(input.record.payload)
        if (isAnswer && input.response !== null && asked !== undefined) {
          const custody = yield* secretAnswerIssue({
            question: asked,
            values: input.response.values,
            personId: answerPersonId,
            spaces,
          })
          if (custody !== undefined)
            return yield* new RuntimeInteractionOwnershipError({
              requestId: input.record.id,
              message: custody,
            })
        }
        yield* settle({
          task: input.task,
          result: {
            kind: "request",
            outcome: input.outcome,
            bodyRef: null,
            ...(input.answeredBy === undefined
              ? {}
              : { answeredBy: input.answeredBy }),
          },
          response: input.response,
          author: input.author,
          at: input.at,
        })
        return true
      })

    const settleInteraction: RequestTaskServiceApi["settleInteraction"] = (
      input,
    ) =>
      bind(
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(
            SettleInteractionInputSchema,
          )(input)
          const found = yield* requestTask(decoded.requestId)
          return yield* commands.withTaskTransaction(
            found.task.taskId,
            Effect.gen(function* () {
              const { row, task } = yield* requestTask(decoded.requestId)
              const current = toInteractionRecord(row)
              for (const key of [
                "personId",
                "spaceId",
                "rootId",
                "taskId",
                "attemptId",
              ] as const)
                if (current[key] !== decoded[key])
                  return yield* new RuntimeInteractionOwnershipError({
                    requestId: decoded.requestId,
                    message:
                      "The answer does not name the exact requesting root Task, Task and Attempt.",
                  })
              const request = task.external
              const addressed = task.executor
              if (request?.kind !== "request" || addressed?.kind !== "person")
                return yield* new RuntimeInteractionContractError({
                  message: "The interaction view does not name a request Task.",
                })
              const outcome =
                decoded.outcome ??
                (decoded.status === "expired"
                  ? "expired"
                  : decoded.response?.outcome === "skipped"
                    ? "skipped"
                    : "answered")
              const isAnswer = outcome === "answered" || outcome === "skipped"
              let author: JournalAuthorInput = {
                kind: "runtime",
                personId: task.identity.personId,
              }
              if (isAnswer) {
                if (
                  decoded.replyViewer === undefined ||
                  decoded.response === null
                )
                  return yield* new RuntimeInteractionOwnershipError({
                    requestId: decoded.requestId,
                    message:
                      "An answer requires the addressed person's authenticated identity and response.",
                  })
                const binding =
                  yield* identities.getActiveLocalAuthBindingForContext(
                    decoded.replyViewer,
                  )
                const answeredHere =
                  binding?.identity.contextIdentityId ===
                  decoded.replyViewer.contextIdentityId
                if (
                  (!answeredHere && decoded.relayedFrom === undefined) ||
                  decoded.replyViewer.contextIdentityId !==
                    addressed.person.contextIdentityId
                )
                  return yield* new RuntimeInteractionOwnershipError({
                    requestId: decoded.requestId,
                    message: "Only the addressed person can author the answer.",
                  })
                yield* authorizeInteractionAddressee({
                  addressing: current.addressing,
                  payload: current.payload,
                  taskId: current.taskId,
                  viewer: decoded.replyViewer,
                })
                author = { kind: "person", person: decoded.replyViewer }
              }
              yield* settleRequest({
                task,
                record: current,
                outcome,
                response: decoded.response,
                author,
                at: decoded.settledAt,
              })
              return toInteractionRecord(
                (yield* requestTask(decoded.requestId)).row,
              )
            }),
          )
        }),
      )

    const beforeRegistering = (input: {
      readonly taskId: string
      readonly attemptId: string | null
    }) =>
      input.attemptId === null
        ? Effect.succeed(nothingGathered)
        : queries.getTask(input.taskId).pipe(
            Effect.flatMap((task) =>
              Option.isNone(task)
                ? Effect.succeed(nothingGathered)
                : related.beforeTransaction({
                    parent: task.value,
                    attempt: true,
                  }),
            ),
          )

    const register = (
      input: Parameters<RequestTaskServiceApi["registerInteraction"]>[0],
      appliedByDomain = false,
    ) =>
      commands.withTaskTransaction(
        input.taskId,
        Effect.gen(function* () {
          const task = yield* requiredTask(input.taskId)
          const attempt =
            input.attemptId === null
              ? null
              : yield* attemptOf(task, input.attemptId)
          if (
            input.rootId !== task.rootRef.taskId ||
            input.personId !== task.identity.personId ||
            input.spaceId !== task.identity.spaceId
          )
            return yield* new RuntimeInteractionOwnershipError({
              requestId: input.id,
              message:
                "A request Task must remain in the asking Task's exact root Task and owner scope.",
            })
          const addressing = yield* admitInteractionAddressees({
            payload: input.payload,
            proposal:
              "addressing" in input
                ? {
                    kind: "person",
                    principals: input.addressing.addressees.map(
                      (addressee) => addressee.principal,
                    ),
                  }
                : input.addressee,
            space: yield* requireTaskSpace(task.taskId),
            admittedAt: input.createdAt,
          })
          const addressee = addressing.addressees[0]
          if (addressing.addressees.length !== 1 || addressee === undefined)
            return yield* new RuntimeInteractionContractError({
              message: "Each request Task is addressed to exactly one person.",
            })
          const { review: _review, waits: _waits, ...proposed } = input
          const raise: RaisePayload = raiseOfPayload(proposed.payload) ?? {
            kind:
              questionOfPayload(proposed.payload) === undefined
                ? "approval"
                : "question",
            origin: "task",
            raiser: {
              taskId: task.taskId,
              attemptId: input.attemptId,
              personId: task.identity.personId,
              spaceId: task.identity.spaceId,
            },
          }
          const record = yield* Schema.decodeUnknownEffect(
            PersonAddressedInteractionRecordSchema,
          )({
            ...proposed,
            addressing,
            payload: { ...proposed.payload, [RAISE_PAYLOAD_KEY]: raise },
          })
          if (
            record.status !== "pending" ||
            record.response !== null ||
            record.createdAt !== record.updatedAt
          )
            return yield* new RuntimeInteractionContractError({
              message: "A request Task starts pending with no answer.",
            })
          const existing = yield* findRequestTask({
            rootId: task.rootRef.taskId,
            requestId: record.id,
          })
          if (Option.isSome(existing)) {
            const current = yield* recordOf(existing.value)
            if (
              (yield* AnsweredAsks).has(record.id) ||
              canonicalJson(immutableRequest(current)) ===
                canonicalJson(immutableRequest(record))
            )
              return {
                ...current,
                requestTaskId: existing.value.taskId,
                reviewed: Option.isSome(reviewerOf(existing.value)),
              }
            return yield* new RuntimeInteractionRequestCollisionError({
              requestId: record.id,
              message:
                "The request id is already bound to another immutable request.",
            })
          }
          if (task.settlement?.lifecycle === "terminal")
            return yield* new RuntimeInteractionOwnershipError({
              requestId: input.id,
              message: "A settled Task cannot create a new request.",
            })
          const declaredReviewer =
            input.review !== false &&
            task.identity.personId === addressee.principal.contextIdentityId &&
            (yield* reviewerMayAnswer(record.payload))
              ? yield* activeRequestReviewer({
                  ...task.identity,
                  named: yield* namedReviewer(task).pipe(
                    Effect.provideService(SpaceRulesStore, rulesStore),
                    Effect.orElseSucceed(() => undefined),
                  ),
                }).pipe(Effect.provide(reviewerSources))
              : Option.none()
          const standing = Option.isNone(declaredReviewer)
            ? Option.none()
            : yield* standingReviewerOf({
                spaceId: task.identity.spaceId,
                personId: task.identity.personId,
                pluginId: declaredReviewer.value.pluginId,
                reviewerId: declaredReviewer.value.reviewer.id,
              })
          const reviewerWithModel =
            Option.isNone(declaredReviewer) || Option.isNone(standing)
              ? Effect.succeed(Option.none<ReviewerWithModel>())
              : reviewerSelection(task, {
                  approveForMe: input.review === true,
                }).pipe(
                  Effect.provideService(SpaceRulesStore, rulesStore),
                  Effect.mapError(
                    (cause) =>
                      new RequestReviewUnavailable({
                        message: "The reviewer's model setting is unreadable.",
                        cause,
                      }),
                  ),
                  Effect.map(
                    Option.map(
                      (selection): ReviewerWithModel => ({
                        ...declaredReviewer.value,
                        selection,
                      }),
                    ),
                  ),
                )
          const firstHolder = yield* firstHolderOf({
            asking: task,
            payload: record.payload,
            addressedTo: addressee.principal.contextIdentityId,
          })
          const heldSince = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          const admitRequest = (
            stored: RuntimeInteractionRecord,
            reviewed: Option.Option<ReviewerWithModel>,
            key: string,
          ) =>
            Effect.gen(function* () {
              const selection = Option.isSome(reviewed)
                ? reviewed.value.selection
                : task.executionSelection.selection
              const body = yield* contentOf(stored)
              const opening = Option.isSome(reviewed)
                ? {
                    opening: reviewedActionText({
                      kind: stored.kind,
                      payload: stored.payload,
                      askedBy: task.title ?? task.goalContent.statement,
                    }),
                  }
                : {}
              const admitted = yield* related.admit({
                parent: task,
                attempt,
                key,
                label: "request",
                ...opening,
                selection,
                wait: input.waits === true,
                returnResult: false,
                ...(Option.isSome(reviewed)
                  ? {
                      numberedTitle: autoApproveTitle(
                        task.taskId,
                        task.spaceRef.spaceId,
                      ),
                    }
                  : {}),
                plan: {
                  ...(Option.isSome(reviewed)
                    ? {}
                    : requestTitle(stored.payload)),
                  metadata:
                    Option.isNone(reviewed) && firstHolder !== undefined
                      ? metadataHeldBy(undefined, {
                          taskId: firstHolder,
                          toldAt: heldSince,
                        })
                      : undefined,
                  goal: Option.isSome(reviewed)
                    ? reviewed.value.reviewer.goal
                    : requestGoal(stored.payload),
                  executor: { kind: "person", person: addressee.principal },
                  external: {
                    kind: "request",
                    requestId: stored.id,
                    askingTaskId: task.taskId,
                    askingAttemptId: stored.attemptId,
                    author: personRef(task.identity.personId),
                    bodyRef: body.digest,
                    expiresAt: requestExpiresAt(stored),
                    appliedByDomain,
                    ...(Option.isSome(reviewed)
                      ? {
                          reviewer: {
                            pluginId: reviewed.value.pluginId,
                            id: reviewed.value.reviewer.id,
                            answers: reviewed.value.reviewer.answers,
                            person: addressee.principal,
                          },
                        }
                      : {}),
                  },
                },
              })
              return { taskId: admitted.taskId, body }
            })
          const straightToPerson = (cause: unknown, reason: string) =>
            Effect.logWarning(
              "The request goes to its person without a review.",
              { requestId: record.id, reason, cause },
            ).pipe(
              Effect.andThen(
                admitRequest(
                  {
                    ...record,
                    payload: {
                      ...record.payload,
                      review: {
                        reviewerTaskId: null,
                        code: "reviewer_unavailable",
                        reason,
                      } satisfies RequestPassedOn,
                    },
                  },
                  Option.none(),
                  `request-direct:${record.id}`,
                ),
              ),
            )
          const admitted = yield* reviewerWithModel.pipe(
            Effect.flatMap((reviewer) =>
              Effect.gen(function* () {
                if (Option.isSome(reviewer))
                  yield* reviewablePayload(record.payload)
                return yield* admitRequest(
                  record,
                  reviewer,
                  `request:${record.id}`,
                )
              }),
            ),
            Effect.catchTags({
              RequestReviewUnavailable: (cause) =>
                straightToPerson(
                  cause,
                  "The request's reviewer could not be asked, so the request came straight to you.",
                ),
              RequestChangeUnreviewable: (cause) =>
                straightToPerson(cause, cause.reason),
              ReviewedActionTooLarge: (cause) =>
                record.kind === "permission"
                  ? Effect.fail(
                      new RuntimeInteractionContractError({
                        message: cause.message,
                        cause,
                      }),
                    )
                  : straightToPerson(
                      cause,
                      "This request is larger than its reviewer can read whole, so it came straight to you without a review.",
                    ),
            }),
            Effect.mapError((cause) =>
              cause instanceof AskHeldElsewhere
                ? new AskHeldElsewhere({
                    rootId: cause.rootId,
                    spaceId: cause.spaceId,
                    person: cause.person,
                    askingTaskId: cause.askingTaskId,
                    attemptId: cause.attemptId,
                    anchorTurnId: cause.anchorTurnId,
                    message:
                      "The computer that holds this Task's tree has to admit its request.",
                    ask: {
                      kind: "request",
                      key: input.id,
                      interaction: requestOnTheWire(input, addressing),
                      review: input.review,
                      appliedByDomain,
                      wait:
                        input.payload.wait === true ||
                        input.payload.emission !== undefined,
                    },
                  })
                : cause,
            ),
          )
          yield* commitTaskEntry({
            journal,
            place: yield* conversations.placeOfTask(admitted.taskId),
            taskId: admitted.taskId,
            kind: taskRequestedKind,
            value: { requestId: record.id },
            content: [],
            contentObjects: [admitted.body],
            idempotencyKey: ["task.requested"],
            author: { kind: "runtime", personId: task.identity.personId },
          })
          const admittedTask = yield* requiredTask(admitted.taskId)
          const reviewed = Option.isSome(reviewerOf(admittedTask))
          const frontTaskId = cardHolderOf({
            request: admittedTask,
            reviewed,
            payload: record.payload,
          })
          if (frontTaskId !== undefined)
            yield* afterSqliteTransactionCommit(
              Queue.offer(
                raisedCards,
                raisedCard({
                  requestTaskId: admitted.taskId,
                  asking: task,
                  frontTaskId,
                  payload: record.payload,
                  raisedAt: record.createdAt,
                }),
              ).pipe(Effect.asVoid),
              database,
              `card-raised:${admitted.taskId}`,
            )
          return {
            ...(yield* recordOf(admittedTask)),
            requestTaskId: admitted.taskId,
            reviewed,
          }
        }),
      )

    const relayingAsks = <A, E, R>(
      attempt: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | RuntimeInteractionRepositoryError, R> =>
      attempt.pipe(
        Effect.catch(
          (cause): Effect.Effect<A, E | RuntimeInteractionRepositoryError, R> =>
            Effect.gen(function* () {
              const ask = askHeldElsewhereIn(cause)
              if (
                Option.isNone(ask) ||
                Option.isSome(yield* SqliteTransactionContext)
              )
                return yield* Effect.fail(cause)
              const answer = yield* relayTaskAsk(ask.value).pipe(
                Effect.provideContext(seatSources),
                Effect.provideService(Crypto.Crypto, crypto),
                Effect.provideService(Journal, journal),
                Effect.provideService(OuterTaskRepository, tasks),
                Effect.provideService(TaskQueryService, queries),
                Effect.provideService(SqliteGatewayDatabase, database),
                failsAsContract,
              )
              const answered = yield* AnsweredAsks
              return yield* relayingAsks(attempt).pipe(
                Effect.provideService(
                  AnsweredAsks,
                  new Map([...answered, [ask.value.ask.key, answer]]),
                ),
              )
            }),
        ),
      )

    const settleReviewed: RequestTaskServiceApi["settleReviewed"] = (input) =>
      bind(
        commands.withTaskTransaction(
          input.requestTaskId,
          Effect.gen(function* () {
            const task = yield* requiredTask(input.requestTaskId)
            const request = task.external
            if (request?.kind !== "request" || Option.isNone(reviewerOf(task)))
              return yield* new RuntimeInteractionOwnershipError({
                requestId: task.taskId,
                message:
                  "Only a reviewed request takes its reviewer's or relayed answer.",
              })
            if (task.settlement?.lifecycle === "terminal")
              return yield* Effect.void
            const record = yield* recordOf(task)
            const answeredBy = input.answeredBy
            let at: string
            if (answeredBy.kind === "task")
              return yield* new RuntimeInteractionOwnershipError({
                requestId: task.taskId,
                message: "A reviewed request is not answered by a Task above.",
              })
            if (answeredBy.kind === "reviewer") {
              const review = yield* requiredTask(answeredBy.taskId)
              const attempt = review.attempts.find(
                (candidate) => candidate.attemptId === answeredBy.attemptId,
              )
              const finished = attempt?.settlement?.terminalOutcome
              if (
                review.external !== undefined ||
                !task.dependsOn.some(
                  (dependency) => dependency.taskId === review.taskId,
                ) ||
                finished === undefined ||
                finished === null ||
                !reviewerAnswerBound({
                  task: review,
                  attemptId: answeredBy.attemptId,
                  outcome: input.outcome,
                  response: input.response,
                })
              )
                return yield* new RuntimeInteractionOwnershipError({
                  requestId: task.taskId,
                  message:
                    "A reviewer answers only from a finished Attempt of the review its request waits on, by approving from a successful one or by rejecting with its reason.",
                })
              at = new Date(
                Math.max(
                  Date.parse(finished.recordedAt),
                  Date.parse(record.createdAt),
                ),
              ).toISOString()
            } else {
              const source = yield* requiredTask(answeredBy.taskId)
              const relayed =
                input.outcome === "answered" || input.outcome === "skipped"
                  ? (yield* recordOf(source)).response
                  : null
              if (
                source.external?.kind !== "request" ||
                source.external.askingTaskId !== request.askingTaskId ||
                !task.dependsOn.some(
                  (dependency) => dependency.taskId === source.taskId,
                ) ||
                source.settlement?.lifecycle !== "terminal" ||
                source.settlement.entryRef !== answeredBy.settlementRef ||
                source.settlement.externalResult?.outcome !== input.outcome ||
                canonicalJson(input.response) !== canonicalJson(relayed)
              )
                return yield* new RuntimeInteractionOwnershipError({
                  requestId: task.taskId,
                  message:
                    "A relayed answer must cite the settled person request this request depends on and carry its exact result.",
                })
              at = source.settlement.recordedAt
            }
            const answering =
              input.outcome === "answered" || input.outcome === "skipped"
            const expired = answering && at >= request.expiresAt
            yield* settleRequest({
              task,
              record,
              outcome: expired ? "expired" : input.outcome,
              response: expired ? null : input.response,
              author: { kind: "runtime", personId: task.identity.personId },
              ...(expired ? {} : { answeredBy }),
              at: expired
                ? new Date(
                    Math.max(
                      yield* Clock.currentTimeMillis,
                      Date.parse(request.expiresAt),
                    ),
                  ).toISOString()
                : at,
            })
            return yield* Effect.void
          }),
        ),
      )

    const settleByTask: RequestTaskServiceApi["settleByTask"] = (input) =>
      bind(
        commands.withTaskTransaction(
          input.requestTaskId,
          Effect.gen(function* () {
            const task = yield* requiredTask(input.requestTaskId)
            const request = task.external
            const refuse = (message: string) =>
              new RuntimeInteractionOwnershipError({
                requestId: task.taskId,
                message,
              })
            if (request?.kind !== "request" || Option.isSome(reviewerOf(task)))
              return yield* refuse(
                "Only a question a Task asked is answered by a Task that waits on it.",
              )
            const record = yield* recordOf(task)
            const upward = questionAskOfPayload(record.payload)?.to === "parent"
            if (questionOfPayload(record.payload) === undefined)
              return yield* refuse(
                "Only a question is answered by a Task; an approval or any other request is answered by the person.",
              )
            if (
              questionOfPayload(record.payload)?.fields.some(
                (field) =>
                  field.kind === "secret" ||
                  field.kind === "file" ||
                  field.kind === "location" ||
                  field.kind === "config",
              ) === true
            )
              return yield* refuse(
                "A question with a secret, file, location or drafted-change field is answered only by the person: pass it on unchanged.",
              )
            const answerer = yield* requiredTask(input.answererTaskId)
            const asking = yield* requiredTask(request.askingTaskId)
            if (
              !(
                (!upward && asking.returnTo?.taskId === answerer.taskId) ||
                (yield* taskIsAbove({
                  above: answerer.taskId,
                  task: asking,
                  parentOf: (taskId) =>
                    queries
                      .getTask(taskId)
                      .pipe(Effect.map(Option.getOrUndefined)),
                }))
              )
            )
              return yield* refuse(
                "Only a Task above the asking Task, or the Task it was handed by, answers its question.",
              )
            if (
              !answerer.attempts.some(
                (attempt) =>
                  attempt.execution.attemptRef.attemptId ===
                  input.answererAttemptId,
              )
            )
              return yield* refuse(
                "A Task answers a question from one of its own Attempts.",
              )
            yield* settleRequest({
              task,
              record,
              outcome:
                input.response.outcome === "skipped" ? "skipped" : "answered",
              response: input.response,
              author: { kind: "runtime", personId: task.identity.personId },
              answeredBy: {
                kind: "task",
                taskId: answerer.taskId,
                attemptId: input.answererAttemptId,
              },
              at: new Date(yield* Clock.currentTimeMillis).toISOString(),
            })
            return yield* Effect.void
          }),
        ),
      )

    const startReview: RequestTaskServiceApi["startReview"] = (requestTaskId) =>
      relayingAsks(
        Effect.gen(function* () {
          const held = yield* requiredTask(requestTaskId)
          const reviewer = reviewerOf(held)
          if (Option.isNone(reviewer) || held.settlement !== null)
            return yield* Effect.void
          const standing = yield* standingReviewerOf({
            spaceId: held.identity.spaceId,
            personId: held.identity.personId,
            pluginId: reviewer.value.pluginId,
            reviewerId: reviewer.value.id,
          })
          if (Option.isNone(standing))
            return yield* new RequestReviewUnavailable({
              message: "The Space has no standing reviewer for this request.",
            })
          const reviewing = yield* requiredTask(standing.value.taskId)
          const prompt = yield* requestReviewPrompt(held)
          const review = yield* related.admit({
            parent: reviewing,
            attempt: null,
            key: `review:${held.taskId}`,
            numberedTitle:
              held.title === undefined || held.title === null
                ? autoApproveTitle(reviewing.taskId, reviewing.spaceRef.spaceId)
                : Effect.succeed(held.title),
            label: "review",
            opening: prompt.opening,
            selection: held.executionSelection.selection,
            wait: false,
            returnResult: false,
            plan: {
              goal: {
                statement: held.goalContent.statement,
                details: prompt.details,
              },
              executor: { kind: "agent" },
              tools: [...REVIEWER_TASK_TOOLS],
            },
          })
          yield* commands.withTaskTransaction(
            held.taskId,
            commands.addDependencies({
              taskId: held.taskId,
              dependsOn: [{ taskId: review.taskId }],
              reason: "The request waits on its review.",
            }),
          )
          return yield* Effect.void
        }).pipe(bind),
      )

    const scoreAction: RequestTaskServiceApi["scoreAction"] = (input) =>
      bind(crypto.randomUUIDv4).pipe(
        Effect.flatMap((scoreId) =>
          relayingAsks(
            bind(
              Effect.scoped(
                Effect.gen(function* () {
                  const asking = yield* requiredTask(input.askingTaskId)
                  const declared = yield* activeRequestReviewer({
                    ...asking.identity,
                    named: yield* namedReviewer(asking).pipe(
                      Effect.provideService(SpaceRulesStore, rulesStore),
                      Effect.orElseSucceed(() => undefined),
                    ),
                  }).pipe(Effect.provide(reviewerSources))
                  if (Option.isNone(declared))
                    return yield* new RequestReviewUnavailable({
                      message:
                        "The Space has no reviewer to score this action.",
                    })
                  const standing = yield* standingReviewerOf({
                    spaceId: asking.identity.spaceId,
                    personId: asking.identity.personId,
                    pluginId: declared.value.pluginId,
                    reviewerId: declared.value.reviewer.id,
                  })
                  if (Option.isNone(standing))
                    return yield* new RequestReviewUnavailable({
                      message:
                        "The Space has no standing reviewer to score this action.",
                    })
                  const selection = yield* reviewerSelection(asking, {
                    approveForMe: true,
                  }).pipe(Effect.provideService(SpaceRulesStore, rulesStore))
                  if (Option.isNone(selection))
                    return yield* new RequestReviewUnavailable({
                      message:
                        "The reviewer has no model to score this action with.",
                    })
                  const sessions = yield* Effect.serviceOption(ReviewerSessions)
                  if (Option.isNone(sessions))
                    return yield* new RequestReviewUnavailable({
                      message:
                        "The reviewer cannot reach the Task's place to score this action.",
                    })
                  const reviewing = yield* requiredTask(standing.value.taskId)
                  const goal = declared.value.reviewer.goal
                  const prompt = yield* actionReviewPrompt({
                    kind: input.kind,
                    payload: input.payload,
                    asking,
                    goalDetails: goal.details ?? null,
                    excludedTaskId: null,
                  })
                  const changed = yield* Queue.sliding<void>(1)
                  const admitted = yield* related.admit({
                    parent: reviewing,
                    attempt: null,
                    key: `score:${asking.taskId}:${scoreId}`,
                    numberedTitle: autoApproveTitle(
                      reviewing.taskId,
                      reviewing.spaceRef.spaceId,
                    ),
                    label: "review",
                    opening: prompt.opening,
                    selection: selection.value,
                    wait: false,
                    returnResult: false,
                    plan: {
                      goal: {
                        statement: goal.statement,
                        details: prompt.details,
                      },
                      executor: { kind: "agent" },
                      tools: [...REVIEWER_TASK_TOOLS],
                    },
                  })
                  yield* tasks.committed.pipe(
                    Stream.filter((taskId) => taskId === admitted.taskId),
                    Stream.runForEach(() => Queue.offer(changed, undefined)),
                    Effect.forkScoped({ startImmediately: true }),
                  )
                  const reviewed = {
                    askingTaskId: asking.taskId,
                    askingAttemptId: input.askingAttemptId,
                    endsWithTurn: true,
                  }
                  yield* sessions.value.scoring({
                    reviewTaskId: admitted.taskId,
                    reviewed,
                  })
                  yield* sessions.value.watch({
                    reviewTaskId: admitted.taskId,
                    ended: reviewEnded(
                      queries.getTask,
                      admitted.taskId,
                      reviewed,
                    ),
                  })
                  const settled = Effect.gen(function* () {
                    while (true) {
                      const closed = yield* sessions.value.closedReason(
                        admitted.taskId,
                      )
                      if (Option.isSome(closed))
                        return {
                          kind: "failed",
                          message: closed.value,
                        } satisfies ReviewJudgement
                      const judged = settledReviewJudgement(
                        yield* requiredTask(admitted.taskId),
                        "the reviewer could not finish its score",
                      )
                      if (Option.isSome(judged)) return judged.value
                      yield* Queue.take(changed)
                    }
                  })
                  return yield* settled.pipe(
                    Effect.timeoutOrElse({
                      duration: input.timeoutMs,
                      orElse: () =>
                        sessions.value
                          .close({
                            reviewTaskId: admitted.taskId,
                            reason: "The score took too long.",
                          })
                          .pipe(
                            Effect.as<ReviewJudgement>({
                              kind: "failed",
                              message: "the score took too long",
                            }),
                          ),
                    }),
                  )
                }),
              ),
            ),
          ),
        ),
      )

    const passOn: RequestTaskServiceApi["passOn"] = (input) =>
      bind(
        Effect.gen(function* () {
          const held = yield* requiredTask(input.requestTaskId)
          const request = held.external
          if (request?.kind !== "request" || Option.isNone(reviewerOf(held)))
            return yield* new RuntimeInteractionOwnershipError({
              requestId: held.taskId,
              message: "Only a reviewed request is passed on.",
            })
          const record = yield* recordOf(held)
          const offered = yield* beforeRegistering({
            taskId: request.askingTaskId,
            attemptId: record.attemptId,
          })
          return yield* commands.withTaskTransactions(
            [request.askingTaskId, held.taskId],
            offered(
              Effect.gen(function* () {
                const passed = yield* register(
                  {
                    ...record,
                    id: `${record.id}:person`,
                    status: "pending",
                    response: null,
                    updatedAt: record.createdAt,
                    payload: {
                      ...record.payload,
                      expiresAt: request.expiresAt,
                      review: input.passedOn,
                    },
                    review: false,
                  },
                  false,
                )
                yield* commands.addDependencies({
                  taskId: held.taskId,
                  dependsOn: [{ taskId: passed.requestTaskId }],
                  reason: "The reviewer passed this request on to its person.",
                })
                return passed
              }),
            ),
          )
        }),
      )

    const awaitAnswer: RequestTaskServiceApi["awaitAnswer"] = (input) =>
      Effect.scoped(
        Effect.gen(function* () {
          const changed = yield* Queue.sliding<void>(1)
          yield* tasks.committed.pipe(
            Stream.filter((taskId) => taskId === input.requestTaskId),
            Stream.runForEach(() => Queue.offer(changed, undefined)),
            Effect.forkScoped({ startImmediately: true }),
          )
          const fail = (message: string, expired = false) =>
            new RequestAnswerWaitError({
              requestTaskId: input.requestTaskId,
              message,
              expired,
            })
          const wait = Effect.gen(function* () {
            while (true) {
              const found = yield* queries.getTask(input.requestTaskId)
              if (Option.isNone(found))
                return yield* fail("The request Task was not found.")
              const result = found.value.settlement?.externalResult
              if (result?.kind === "request") {
                if (result.outcome !== "answered")
                  return yield* fail(
                    `The request ended ${result.outcome}.`,
                    result.outcome === "expired",
                  )
                const record = yield* recordOf(found.value)
                return {
                  response: record.response,
                  answeredBy:
                    result.answeredBy?.kind === "reviewer"
                      ? ("reviewer" as const)
                      : ("person" as const),
                  reviewTaskId:
                    result.answeredBy?.kind === "reviewer"
                      ? result.answeredBy.taskId
                      : null,
                }
              }
              yield* Queue.take(changed)
            }
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RequestAnswerWaitError
                ? cause
                : fail("The request's answer could not be read."),
            ),
          )
          if (input.timeoutMs === undefined) return yield* wait
          return yield* wait.pipe(
            Effect.timeoutOrElse({
              duration: input.timeoutMs,
              orElse: () =>
                Effect.fail(
                  fail("The request expired without an answer.", true),
                ),
            }),
          )
        }),
      )

    const reviewJudgement: RequestTaskServiceApi["reviewJudgement"] = (input) =>
      Effect.scoped(
        Effect.gen(function* () {
          const changed = yield* Queue.sliding<void>(1)
          yield* tasks.committed.pipe(
            Stream.filter((taskId) => taskId === input.reviewTaskId),
            Stream.runForEach(() => Queue.offer(changed, undefined)),
            Effect.forkScoped({ startImmediately: true }),
          )
          while (true) {
            const judged = Option.flatMap(
              yield* queries.getTask(input.reviewTaskId),
              (review) =>
                settledReviewJudgement(
                  review,
                  "the reviewer could not finish its review",
                ),
            )
            if (Option.isSome(judged)) return judged.value
            yield* Queue.take(changed)
          }
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: input.timeoutMs,
          orElse: () =>
            Effect.succeed<ReviewJudgement>({
              kind: "failed",
              message: "the review's verdict did not reach this computer",
            }),
        }),
        Effect.catch(() =>
          Effect.succeed<ReviewJudgement>({
            kind: "failed",
            message: "the review's verdict could not be read",
          }),
        ),
      )

    const expireRequest = (
      task: TaskView,
      outcome: "expired" | "no_longer_needed",
      at: string,
    ) =>
      Effect.gen(function* () {
        const external = task.external
        if (external?.kind !== "request") return
        if (external.reviewer !== undefined) {
          yield* settleRequest({
            task,
            record: yield* recordOf(task),
            outcome,
            response: null,
            author: { kind: "runtime", personId: task.identity.personId },
            at,
          })
          return
        }
        const current = (yield* requestTask(external.requestId)).row
        yield* settleInteraction({
          ...toInteractionRecord(current),
          requestId: external.requestId,
          status: "expired",
          outcome,
          response: null,
          settledAt: at,
        })
      })

    const SPENT_APPROVAL_METADATA_KEY =
      "outer.permission.approvalSpentByAttempt"
    const APPROVED_COMMAND_CHILD_TASK_KEY =
      "outer.permission.approvedCommandChildTaskId"
    const SPENT_COMMAND_CHILD_METADATA_KEY =
      "outer.permission.commandChildSpentByAttempt"
    const spentApprovals = new Set<string>()
    const spentCommandApprovals = new Set<string>()
    const boundCommandChildApprovals = new Map<string, string>()
    const reservedCommandApprovals = new Map<
      string,
      {
        readonly requestTaskId: string
        readonly parentTaskId: string
        readonly childKey: string
        readonly spaceId: string
        readonly rootId: string
        readonly personId: string
        readonly placeId: string
        readonly computerId: string
        readonly command: string
      }
    >()
    const askedPermission = (task: TaskView) =>
      Effect.gen(function* () {
        if (task.external?.kind !== "request") return Option.none()
        const record = yield* recordOf(task)
        if (record.kind !== "permission") return Option.none()
        return Schema.decodeUnknownOption(AskedPermissionSchema)(record.payload)
      })
    const waitOnApprovalsAskedBy: RequestTaskServiceApi["waitOnApprovalsAskedBy"] =
      (input) =>
        bind(
          Effect.gen(function* () {
            const open = yield* openRequestsOf({
              rootId: input.rootId,
              askingTaskId: input.taskId,
            })
            if (open.length === 0) return
            const asking = yield* requiredTask(input.taskId)
            const waited = new Set(
              asking.dependsOn.map((dependency) => dependency.taskId),
            )
            const unanswered: Array<{ readonly taskId: string }> = []
            for (const requestTaskId of open) {
              if (waited.has(requestTaskId)) continue
              const held = yield* requiredTask(requestTaskId)
              if (
                held.external?.kind === "request" &&
                held.external.askingAttemptId === input.attemptId &&
                Option.isSome(yield* askedPermission(held))
              )
                unanswered.push({ taskId: held.taskId })
            }
            if (unanswered.length === 0) return
            yield* commands.withTaskTransaction(
              asking.taskId,
              commands.addDependencies({
                taskId: asking.taskId,
                dependsOn: unanswered,
                reason:
                  "The person answers what this Attempt asked after it ended, and the answer wakes the Task.",
              }),
            )
          }),
        )
    const takeHeldApproval: RequestTaskServiceApi["takeHeldApproval"] = (
      input,
    ) =>
      bind(
        Effect.gen(function* () {
          const asking = yield* requiredTask(input.taskId)
          const attempt = asking.attempts.find(
            (candidate) => candidate.attemptId === input.attemptId,
          )
          const wanted = canonicalJson([...input.patterns])
          for (const consumed of attempt?.dependencyResults ?? []) {
            if (spentApprovals.has(consumed.taskId)) continue
            const held = Option.getOrUndefined(
              yield* queries.getTask(consumed.taskId),
            )
            if (
              held?.external?.kind !== "request" ||
              held.external.askingTaskId !== asking.taskId ||
              held.external.askingAttemptId === input.attemptId ||
              held.settlement?.externalResult?.kind !== "request" ||
              held.settlement.externalResult.outcome !== "answered" ||
              held.metadata?.[SPENT_APPROVAL_METADATA_KEY] !== undefined
            )
              continue
            const approved = Schema.decodeUnknownOption(
              ApprovedPermissionSchema,
            )(yield* recordOf(held))
            if (
              Option.isNone(approved) ||
              approved.value.payload.permission !== input.permission ||
              (approved.value.payload.metadata?.placeId ?? input.placeId) !==
                input.placeId ||
              canonicalJson(approved.value.payload.patterns) !== wanted
            )
              continue
            const taken = yield* commands.withTaskTransaction(
              held.taskId,
              Effect.gen(function* () {
                if (spentApprovals.has(held.taskId)) return false
                const fresh = Option.getOrUndefined(
                  yield* queries.getTask(held.taskId),
                )
                if (
                  fresh === undefined ||
                  fresh.metadata?.[SPENT_APPROVAL_METADATA_KEY] !== undefined
                ) {
                  spentApprovals.add(held.taskId)
                  return false
                }
                yield* tasks.writePendingTask(fresh.taskId)
                yield* commitTaskUpdated({
                  journal,
                  place: yield* conversations.placeOfTask(fresh.taskId),
                  taskId: fresh.taskId,
                  updated: {
                    changed: {
                      metadata: {
                        ...fresh.metadata,
                        [SPENT_APPROVAL_METADATA_KEY]: input.attemptId,
                      },
                    },
                    removed: [],
                    reason:
                      "One-time permission approval was spent by the waiting Attempt.",
                  },
                  key: [SPENT_APPROVAL_METADATA_KEY, fresh.taskId],
                  author: {
                    kind: "runtime",
                    personId: fresh.identity.personId,
                  },
                })
                spentApprovals.add(held.taskId)
                return true
              }),
            )
            if (taken) {
              input.onTaken?.({
                requestTaskId: held.taskId,
                optionId: approved.value.response.optionId,
              })
              return true
            }
          }
          if (
            input.permission === "bash" &&
            input.patterns.length === 1 &&
            input.parentTaskId !== undefined &&
            input.spaceId !== undefined &&
            input.rootId !== undefined &&
            input.personId !== undefined
          ) {
            const wantedPattern = input.patterns[0]
            if (wantedPattern === undefined) return false
            const commandKey = taskApprovalKey("bash", wantedPattern)
            const claimCommandChild = (
              requestTaskId: string,
              expectedBoundChildId: string | undefined,
            ) =>
              commands.withTaskTransaction(
                requestTaskId,
                Effect.gen(function* () {
                  if (spentCommandApprovals.has(requestTaskId)) return false
                  const fresh = Option.getOrUndefined(
                    yield* queries.getTask(requestTaskId),
                  )
                  if (
                    fresh === undefined ||
                    fresh.metadata?.[SPENT_COMMAND_CHILD_METADATA_KEY] !==
                      undefined
                  ) {
                    spentCommandApprovals.add(requestTaskId)
                    return false
                  }
                  if (
                    expectedBoundChildId !== undefined &&
                    fresh.metadata?.[APPROVED_COMMAND_CHILD_TASK_KEY] !==
                      expectedBoundChildId
                  )
                    return false
                  const approved = Schema.decodeUnknownOption(
                    ApprovedPermissionSchema,
                  )(yield* recordOf(fresh))
                  const grantedPattern = Option.isSome(approved)
                    ? approved.value.payload.patterns[0]
                    : undefined
                  if (
                    Option.isNone(approved) ||
                    grantedPattern === undefined ||
                    approved.value.response.optionId !== "approve" ||
                    approved.value.payload.permission !== "bash" ||
                    approved.value.payload.metadata?.placeId !==
                      input.placeId ||
                    (input.computerId !== undefined &&
                      approved.value.payload.metadata?.placeComputer !==
                        input.computerId) ||
                    approved.value.payload.patterns.length !== 1 ||
                    taskApprovalKey("bash", grantedPattern) !== commandKey
                  )
                    return false
                  yield* tasks.writePendingTask(fresh.taskId)
                  yield* commitTaskUpdated({
                    journal,
                    place: yield* conversations.placeOfTask(fresh.taskId),
                    taskId: fresh.taskId,
                    updated: {
                      changed: {
                        metadata: {
                          ...fresh.metadata,
                          [APPROVED_COMMAND_CHILD_TASK_KEY]:
                            fresh.metadata?.[APPROVED_COMMAND_CHILD_TASK_KEY] ??
                            input.taskId,
                          [SPENT_COMMAND_CHILD_METADATA_KEY]: input.attemptId,
                          [SPENT_APPROVAL_METADATA_KEY]:
                            fresh.metadata?.[SPENT_APPROVAL_METADATA_KEY] ??
                            input.attemptId,
                        },
                      },
                      removed: [],
                      reason:
                        "One-time parent command approval was spent by its command child Task.",
                    },
                    key: [SPENT_COMMAND_CHILD_METADATA_KEY, fresh.taskId],
                    author: {
                      kind: "runtime",
                      personId: fresh.identity.personId,
                    },
                  })
                  spentCommandApprovals.add(fresh.taskId)
                  spentApprovals.add(fresh.taskId)
                  return true
                }),
              )
            if (input.declarationKey !== undefined)
              for (const [token, reservation] of reservedCommandApprovals) {
                if (
                  reservation.parentTaskId !== input.parentTaskId ||
                  reservation.childKey !== input.declarationKey ||
                  reservation.spaceId !== input.spaceId ||
                  reservation.rootId !== input.rootId ||
                  reservation.personId !== input.personId ||
                  reservation.placeId !== input.placeId ||
                  (input.computerId !== undefined &&
                    reservation.computerId !== input.computerId) ||
                  taskApprovalKey("bash", reservation.command) !== commandKey
                )
                  continue
                reservedCommandApprovals.delete(token)
                if (
                  yield* claimCommandChild(reservation.requestTaskId, undefined)
                ) {
                  boundCommandChildApprovals.delete(input.taskId)
                  input.onTaken?.({
                    requestTaskId: reservation.requestTaskId,
                    optionId: "approve",
                  })
                  return true
                }
              }
            const boundRequestId = boundCommandChildApprovals.get(input.taskId)
            if (
              boundRequestId !== undefined &&
              !spentCommandApprovals.has(boundRequestId)
            ) {
              if (yield* claimCommandChild(boundRequestId, input.taskId)) {
                boundCommandChildApprovals.delete(input.taskId)
                input.onTaken?.({
                  requestTaskId: boundRequestId,
                  optionId: "approve",
                })
                return true
              }
            }
            const parentResolved = yield* database.db
              .select({
                requestTaskId: taskRows.taskId,
              })
              .from(taskRows)
              .where(
                and(
                  eq(taskRows.parentId, input.parentTaskId),
                  eq(taskRows.spaceId, input.spaceId),
                  eq(taskRows.rootId, input.rootId),
                  eq(taskRows.personId, input.personId),
                  isNotNull(taskRows.resultRecordedAt),
                ),
              )
              .all()
            for (const row of parentResolved) {
              if (spentCommandApprovals.has(row.requestTaskId)) continue
              const held = Option.getOrUndefined(
                yield* queries.getTask(row.requestTaskId),
              )
              if (
                held?.external?.kind !== "request" ||
                held.external.askingTaskId !== input.parentTaskId ||
                held.metadata?.[APPROVED_COMMAND_CHILD_TASK_KEY] !==
                  input.taskId ||
                held.metadata?.[SPENT_COMMAND_CHILD_METADATA_KEY] !== undefined
              )
                continue
              if (yield* claimCommandChild(held.taskId, input.taskId)) {
                boundCommandChildApprovals.delete(input.taskId)
                input.onTaken?.({
                  requestTaskId: held.taskId,
                  optionId: "approve",
                })
                return true
              }
            }
          }
          return false
        }),
      )

    const reserveCommandChildApproval: RequestTaskServiceApi["reserveCommandChildApproval"] =
      (input) =>
        bind(
          crypto.randomUUIDv4.pipe(
            Effect.map((token) => {
              reservedCommandApprovals.set(token, {
                requestTaskId: input.requestTaskId,
                parentTaskId: input.parentTaskId,
                childKey: input.childKey,
                spaceId: input.spaceId,
                rootId: input.rootId,
                personId: input.personId,
                placeId: input.placeId,
                computerId: input.computerId,
                command: input.command,
              })
              return token
            }),
          ),
        )

    const releaseCommandChildReservation: RequestTaskServiceApi["releaseCommandChildReservation"] =
      (token) =>
        Effect.sync(() => {
          reservedCommandApprovals.delete(token)
        })

    const bindCommandChildApproval: RequestTaskServiceApi["bindCommandChildApproval"] =
      (input) =>
        bind(
          Effect.gen(function* () {
            if (spentCommandApprovals.has(input.requestTaskId)) {
              reservedCommandApprovals.delete(input.reservationToken)
              return
            }
            boundCommandChildApprovals.set(
              input.childTaskId,
              input.requestTaskId,
            )
            yield* commands.withTaskTransaction(
              input.requestTaskId,
              Effect.gen(function* () {
                if (spentCommandApprovals.has(input.requestTaskId)) return
                const fresh = Option.getOrUndefined(
                  yield* queries.getTask(input.requestTaskId),
                )
                if (
                  fresh === undefined ||
                  fresh.metadata?.[SPENT_COMMAND_CHILD_METADATA_KEY] !==
                    undefined ||
                  fresh.metadata?.[APPROVED_COMMAND_CHILD_TASK_KEY] ===
                    input.childTaskId
                )
                  return
                yield* tasks.writePendingTask(fresh.taskId)
                yield* commitTaskUpdated({
                  journal,
                  place: yield* conversations.placeOfTask(fresh.taskId),
                  taskId: fresh.taskId,
                  updated: {
                    changed: {
                      metadata: {
                        ...fresh.metadata,
                        [APPROVED_COMMAND_CHILD_TASK_KEY]: input.childTaskId,
                      },
                    },
                    removed: [],
                    reason:
                      "Bound approved parent command authorization to its spawned command child Task.",
                  },
                  key: [
                    APPROVED_COMMAND_CHILD_TASK_KEY,
                    fresh.taskId,
                    input.childTaskId,
                  ],
                  author: {
                    kind: "runtime",
                    personId: fresh.identity.personId,
                  },
                })
              }),
            )
            reservedCommandApprovals.delete(input.reservationToken)
          }),
        )

    const closeOpen = (requestTaskId: string, now: string) =>
      commands.withTaskTransaction(
        requestTaskId,
        Effect.gen(function* () {
          const current = yield* requiredTask(requestTaskId)
          if (
            current.external?.kind === "request" &&
            current.settlement === null
          )
            yield* expireRequest(current, "no_longer_needed", now)
        }),
      )

    return RequestTaskService.of({
      beforeRegistering: (input) =>
        beforeRegistering(input).pipe(failsAsContract),
      registerInteraction: (input, appliedByDomain) =>
        bind(
          beforeRegistering(input).pipe(
            Effect.flatMap((held) => held(register(input, appliedByDomain))),
          ),
        ),
      settleInteraction,
      settleReviewed,
      settleByTask,
      startReview,
      scoreAction,
      passOn,
      moveAsk,
      showAsk,
      pointOfContactOf: (taskId) =>
        bind(
          Effect.gen(function* () {
            const task = Option.getOrUndefined(yield* queries.getTask(taskId))
            return task === undefined ? undefined : yield* contactOf(task)
          }),
        ),
      awaitAnswer,
      reviewJudgement,
      raisedCards: Stream.concat(untoldCards, Stream.fromQueue(raisedCards)),
      tellRecentlySettled: tellSettledWithin(SETTLED_REQUEST_RECOVERY_MILLIS),
      recordApplied: (input) =>
        bind(
          commands.withTaskTransaction(
            input.requestTaskId,
            Effect.gen(function* () {
              const task = yield* requiredTask(input.requestTaskId)
              if (!requestAnswerAwaitsDomain(task)) return false
              yield* tasks.writePendingTask(task.taskId)
              const withheld =
                input.applied.refusal !== null &&
                (yield* taskReadRestriction(task.taskId)).length > 0
              yield* commitTaskEntry({
                journal,
                place: yield* conversations.placeOfTask(task.taskId),
                taskId: task.taskId,
                kind: taskRequestAppliedKind,
                value:
                  input.applied.refusal === null || !withheld
                    ? input.applied
                    : {
                        refusal: {
                          code: input.applied.refusal.code,
                          message: WITHHELD_REFUSAL_MESSAGE,
                        },
                      },
                content: withheld
                  ? [
                      yield* Schema.decodeUnknownEffect(
                        Schema.fromJsonString(FleetFactJsonValueSchema),
                      )(JSON.stringify(input.applied)),
                    ]
                  : [],
                idempotencyKey: ["task.request.applied"],
                author: { kind: "runtime", personId: task.identity.personId },
              })
              yield* commands.releaseWithin([task.taskId])
              return true
            }),
          ),
        ),
      waitOnApprovalsAskedBy,
      takeHeldApproval,
      reserveCommandChildApproval,
      bindCommandChildApproval,
      releaseCommandChildReservation,
      waitForRequest: (input) =>
        bind(
          Effect.gen(function* () {
            const asking = yield* requiredTask(input.taskId)
            const found = yield* findRequestTask({
              rootId: asking.rootRef.taskId,
              requestId: input.requestId,
            })
            if (Option.isNone(found))
              return yield* new RuntimeInteractionNotFoundError({
                requestId: input.requestId,
                message: `Request Task ${input.requestId} was not found.`,
              })
            const task = found.value
            if (
              task.external?.kind !== "request" ||
              task.external.askingTaskId !== input.taskId
            )
              return yield* new RuntimeInteractionOwnershipError({
                requestId: input.requestId,
                message:
                  "Only the asking Task waits on this request's private answer.",
              })
            yield* commands.addDependencies({
              taskId: input.taskId,
              dependsOn: [{ taskId: task.taskId }],
              reason: "Wait for the request's answer.",
            })
            return yield* Effect.void
          }),
        ),
      relayingAsks,
      expireDue: (now, skip = new Set()) =>
        bind(
          Effect.gen(function* () {
            const due = yield* database.db
              .select({ taskId: taskRows.taskId })
              .from(taskRows)
              .where(lte(taskRows.dueAt, now))
              .orderBy(asc(taskRows.dueAt), asc(taskRows.taskId))
              .all()
            const settled: Array<string> = []
            const failed: Array<DueTaskFailure> = []
            const awaitingDomain: Array<string> = []
            const schedulesDue: Array<string> = []
            for (const row of due) {
              if (skip.has(row.taskId)) continue
              const outcome = yield* commands
                .withTaskTransaction(
                  row.taskId,
                  Effect.gen(function* () {
                    const task = yield* requiredTask(row.taskId)
                    const schedule = taskScheduleDueAt(task)
                    const scheduleDue = schedule !== null && schedule <= now
                    if (scheduleDue) schedulesDue.push(task.taskId)
                    const base = taskBaseDueAt(task)
                    if (scheduleDue && (base === null || base > now)) return
                    if (requestAnswerAwaitsDomain(task)) {
                      awaitingDomain.push(task.taskId)
                      return
                    }
                    if (task.settlement?.lifecycle === "terminal") return
                    if (task.external === undefined) {
                      yield* database.db
                        .update(taskRows)
                        .set({ dueAt: taskClockDueAt(task, now) })
                        .where(eq(taskRows.taskId, task.taskId))
                        .run()
                      yield* taskRowsChanged(database, [task.taskId])
                      yield* commands.releaseWithin(
                        task.dependsOn.flatMap((dependency) =>
                          dependency.deadline !== undefined &&
                          dependency.deadline <= now
                            ? [dependency.taskId]
                            : [],
                        ),
                      )
                      return
                    }
                    yield* expireRequest(task, "expired", now)
                  }),
                )
                .pipe(
                  Effect.as(Option.none<Cause.Cause<unknown>>()),
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.failCause(cause)
                      : Effect.succeed(Option.some(cause)),
                  ),
                )
              if (Option.isNone(outcome)) {
                if (!awaitingDomain.includes(row.taskId))
                  settled.push(row.taskId)
              } else
                failed.push({
                  taskId: row.taskId,
                  cause: Cause.pretty(outcome.value),
                })
            }
            return {
              settled,
              failed,
              awaitingDomain,
              schedulesDue,
            }
          }),
        ),
      closeRequestsForTask: (taskId) =>
        bind(
          Effect.gen(function* () {
            const task = yield* requiredTask(taskId)
            if (task.settlement?.lifecycle !== "terminal") return
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            const open = yield* openRequestsOf({
              rootId: task.rootRef.taskId,
              askingTaskId: taskId,
            })
            for (const requestTaskId of open) {
              const request = yield* requiredTask(requestTaskId)
              const seat = yield* taskSeatRoute({
                taskId: requestTaskId,
                spaceId: request.spaceRef.spaceId,
              }).pipe(Effect.provide(seatSources))
              if (seat.kind === "local") yield* closeOpen(requestTaskId, now)
            }
          }),
        ),
      closeRequest: (requestTaskId) =>
        bind(
          Effect.gen(function* () {
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            const held = yield* requiredTask(requestTaskId)
            yield* closeOpen(requestTaskId, now)
            for (const dependency of held.dependsOn)
              yield* closeOpen(dependency.taskId, now)
          }),
        ),
    })
  }),
)
