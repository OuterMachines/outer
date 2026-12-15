import {
  RuntimeInteractionContractError,
  RuntimeInteractionOwnershipError,
  type RuntimeInteractionRecord,
  RuntimeInteractionRecordSchema,
  type RuntimeInteractionRepositoryError,
  OuterInteractionRepository,
} from "#outer/runtime/interaction-repository"
import {
  admitApprovedStandingTriggers,
  isStandingTriggerApproval,
} from "#outer/task/triggers/standing-trigger-approval"
import {
  prepareSpaceRulesAnswer,
  settleSpaceRulesChange,
} from "#outer/spaces/space-rules-request"
import { applyAccountAuthorityAnswer } from "#outer/users/account-authority-request"
import { ACCOUNT_AUTHORITY_CHANGE_PAYLOAD_KEY } from "#outer/users/account-authority"
import {
  applyTaskBudgetAnswer,
  TASK_BUDGET_REQUEST_PAYLOAD_KEY,
  TASK_BUDGET_REQUESTER,
  taskBudgetAnswerRefusal,
} from "#outer/task/resources/task-budget-request"
import { requireTaskSpace } from "#outer/roots/root-space"
import type { OfferedPlaceDeclaration } from "#outer/spaces/space-rules"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import {
  gatherOfferedPlaces,
  nothingGathered,
  type OfferedPlacesHeld,
  withOfferedPlaces,
} from "#outer/execution-host/space-place-attachments"
import {
  SpaceSubtreeDelegationApprovalSettlement,
  checkSubtreeDelegationDecider,
  subtreeDelegationProposalFromInteraction,
  subtreeDelegationUnapplied,
} from "#outer/spaces/subtree/delegation-approval"
import { subtreeDisclosureApprovalFromInteraction } from "#outer/spaces/subtree/delegation-disclosure"
import { ReviewedActionTooLarge } from "#outer/task/core/request-review"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { GatewayEventBus, type RuntimeEventEnvelope } from "@outer/gate"
import { RequestInputOperationSchema } from "@outer/gate/contracts/emission"
import { admitInteractionAddressees } from "#outer/runtime/person-addressed-interaction-authority"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { resolveTaskRootBacklink } from "#outer/task/ingress/task-root-backlink"
import { publishPersonalInteractionWake } from "#outer/runtime/personal-attention"
import type {
  ContextIdentityOwnerPrincipalRef,
  OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import type {
  TaskEvidenceRef,
  TaskIdentityContext,
  TaskRecord,
} from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { clearTurnEndSettle } from "#outer/execution-core/turn-end-requests"
import {
  Cause,
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
  Semaphore,
} from "effect"
import type { RequestRefusal } from "@outer/gate/contracts/task-external"
import { eq } from "drizzle-orm"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  requestAnswerAwaitsDomain,
  requestPersonOf,
  requestRecordOf,
} from "#outer/task/persistence/request-task-projection"
import { journalEntryEvidenceRef } from "#outer/conversation/conversation-reader"
import { TaskService } from "#outer/roots/service"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  RequestDomainRefusal,
  RequestTaskService,
  type RegisteredRequest,
} from "#outer/task/core/request-task"
import {
  answerMatchesStored,
  PersonReadableAnswerRefusal,
  RequestAnswerRefused,
  validateRequestAnswer,
} from "#outer/task/core/request-answer"
import { taskShellError, TaskQuestionRefusedError } from "#outer/task/errors"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

export const REQUEST_INPUT_ADMISSION_SCHEMA_VERSION =
  "request-input-admission.v1" as const

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type UnknownRecord = Schema.Schema.Type<typeof UnknownRecordSchema>
type BoundaryInput = (typeof Schema.Unknown)["Encoded"]

export const TaskInteractionScopeSchema = Schema.Struct({
  taskId: NonEmptyString,
  attemptId: Schema.NullOr(NonEmptyString),
})
export type TaskInteractionScope = Schema.Schema.Type<
  typeof TaskInteractionScopeSchema
>
export type TaskInteractionRequestRecord = Omit<
  RuntimeInteractionRecord,
  "spaceId" | "rootId" | "taskId" | "attemptId" | "addressing"
>

export const TaskInteractionReplyResultSchema = Schema.Struct({
  accepted: Schema.Boolean,
  replied: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  interaction: Schema.optional(Schema.Unknown),
  answerRef: Schema.optional(Schema.Unknown),
  scope: Schema.optional(TaskInteractionScopeSchema),
  replayed: Schema.optional(Schema.Boolean),
})
export type TaskInteractionReplyResult = Omit<
  Schema.Schema.Type<typeof TaskInteractionReplyResultSchema>,
  "interaction" | "answerRef"
> & {
  readonly interaction?: RuntimeInteractionRecord
  readonly answerRef?: TaskEvidenceRef
  readonly scope?: TaskInteractionScope
  readonly replayed?: boolean
}

export type RequestAnswerer =
  | { readonly kind: "person"; readonly principal: OwnerPrincipalRef }
  | {
      readonly kind: "reviewer"
      readonly taskId: string
      readonly attemptId: string
      readonly onBehalfOf: ContextIdentityOwnerPrincipalRef
    }

export type TaskInteractionServiceApi = {
  readonly request: (input: {
    readonly review?: boolean
    readonly forTask?: string
    readonly forTaskWaits?: false
    readonly interaction: TaskInteractionRequestRecord
    readonly requester: string
    readonly authorityContext?: UnknownRecord
    readonly syncEvent?: RuntimeEventEnvelope | null
    readonly commitWithRequest?: (
      request: RegisteredRequest,
    ) => Effect.Effect<void, Error>
  }) => Effect.Effect<
    RegisteredRequest,
    import("#outer/task/errors").TaskShellError
  >
  readonly registerAsked: (input: {
    readonly interaction: unknown
    readonly review?: boolean
    readonly appliedByDomain: boolean
  }) => Effect.Effect<RegisteredRequest, RuntimeInteractionRepositoryError>
  readonly reply: (input: {
    readonly viewer: OwnerPrincipalRef
    readonly identity: TaskIdentityContext
    readonly requestId: string
    readonly response: UnknownRecord
    readonly preflightToken: string
    readonly answeredAt?: string
    readonly relayedFrom?: string
  }) => Effect.Effect<
    TaskInteractionReplyResult,
    import("#outer/task/errors").TaskShellError
  >
  readonly preflightReply: (input: {
    readonly viewer: OwnerPrincipalRef
    readonly identity: TaskIdentityContext
    readonly requestId: string
    readonly response: UnknownRecord
    readonly answeredAt?: string
  }) => Effect.Effect<
    {
      readonly token: string
      readonly state: "pending" | "resolved_replay"
      readonly interaction: RuntimeInteractionRecord
      readonly scope: TaskInteractionScope
      readonly rootId: string
    },
    import("#outer/task/errors").TaskShellError
  >
  readonly applyAnswer: (
    requestTaskId: string,
  ) => Effect.Effect<void, import("#outer/task/errors").TaskShellError>
  readonly requestTaskId: (
    requestId: string,
  ) => Effect.Effect<string, import("#outer/task/errors").TaskShellError>
  readonly defaultReplyBindingState: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<"enabled" | "disabled">
}

export class TaskInteractionService extends EffectContext.Service<
  TaskInteractionService,
  TaskInteractionServiceApi
>()("@outer/distro/TaskInteractionService") {}

class RequestCommitFailure extends Data.TaggedError("RequestCommitFailure")<{
  readonly cause: Error
}> {}

export const InteractionRequestCheckpoints = [
  "interaction_registered",
  "dependency_recorded",
] as const
export const InteractionRequestCheckpointSchema = Schema.Literals(
  InteractionRequestCheckpoints,
)
export type InteractionRequestCheckpoint = Schema.Schema.Type<
  typeof InteractionRequestCheckpointSchema
>

export const InteractionRequestFaultContext = EffectContext.Reference<
  Option.Option<
    (checkpoint: InteractionRequestCheckpoint) => Effect.Effect<void, Error>
  >
>("@outer/distro/InteractionRequestFaultContext", {
  defaultValue: () => Option.none(),
})

const RequestInputAdmissionMarkerSchema = Schema.Struct({
  schemaVersion: Schema.Literal(REQUEST_INPUT_ADMISSION_SCHEMA_VERSION),
  operation: RequestInputOperationSchema,
  defaultReplyBinding: Schema.Literal("disabled"),
})
export type RequestInputAdmissionMarker = Schema.Schema.Type<
  typeof RequestInputAdmissionMarkerSchema
>

const decodeRequestInputAdmissionMarker = Schema.decodeUnknownOption(
  RequestInputAdmissionMarkerSchema,
)

const isUnknownRecord = Schema.is(UnknownRecordSchema)
const isNonEmptyString = Schema.is(NonEmptyString)

const canonicalJson = sharedCanonicalJson

function identityMatches(
  left: TaskIdentityContext,
  right: TaskIdentityContext,
) {
  return left.personId === right.personId && left.spaceId === right.spaceId
}

function recordFromUnknown(value: BoundaryInput): UnknownRecord {
  return isUnknownRecord(value) ? value : {}
}

function stringField(
  record: Readonly<UnknownRecord>,
  key: string,
): string | undefined {
  const value = record[key]
  return isNonEmptyString(value) ? value.trim() : undefined
}

function nestedRecord(
  record: Readonly<UnknownRecord>,
  key: string,
): UnknownRecord {
  return recordFromUnknown(record[key])
}

export function requestInputAdmissionMarkerFromPayload(
  payload: BoundaryInput,
): Option.Option<RequestInputAdmissionMarker> {
  return decodeRequestInputAdmissionMarker(
    nestedRecord(recordFromUnknown(payload), "emission"),
  )
}

function firstString(
  records: ReadonlyArray<Readonly<UnknownRecord>>,
  key: string,
): string | undefined {
  for (const record of records) {
    const value = stringField(record, key)
    if (value) return value
  }
  return undefined
}

type ParsedTaskInteractionScope = {
  readonly taskId: string
  readonly attemptId: string | undefined
}

function scopeFromRecord(
  value: BoundaryInput,
): ParsedTaskInteractionScope | null {
  const record = recordFromUnknown(value)
  const scope = nestedRecord(record, "scope")
  const delivery = nestedRecord(record, "delivery")
  const metadata = nestedRecord(record, "metadata")
  const records = [record, scope, delivery, metadata]
  const taskId = firstString(records, "taskId")
  if (!taskId) return null
  const attemptId = firstString(records, "attemptId")
  return { taskId, attemptId }
}

function requiredScope(
  payload: BoundaryInput,
): Effect.Effect<TaskInteractionScope, Error> {
  const scope = scopeFromRecord(payload)
  if (!scope) {
    return Effect.fail(
      new Error("Interaction request requires Task scope with taskId."),
    )
  }
  if (!scope.attemptId) {
    return Effect.fail(
      new Error(
        `Interaction request for Task ${scope.taskId} requires exact Invocation identity.`,
      ),
    )
  }
  return Effect.succeed({
    taskId: scope.taskId,
    attemptId: scope.attemptId,
  })
}

function deliveryFromPayload(payload: BoundaryInput) {
  return nestedRecord(recordFromUnknown(payload), "delivery")
}

function requesterPayload(input: {
  readonly interaction: TaskInteractionRequestRecord
  readonly requester: string
  readonly authorityContext?: UnknownRecord
}) {
  const payload = recordFromUnknown(input.interaction.payload)
  return {
    ...payload,
    requester:
      stringField(payload, "requester") ??
      stringField(nestedRecord(payload, "metadata"), "requester") ??
      input.requester,
    ...(input.authorityContext
      ? { authorityContext: input.authorityContext }
      : {}),
  }
}

export function interactionCorrelationKey(input: {
  readonly taskId: string
  readonly interactionId: string
}) {
  return {
    scope: "task" as const,
    taskId: input.taskId,
    key: `interaction:${input.interactionId}`,
  }
}

function expiresAtFromPayload(payload: BoundaryInput): string | undefined {
  const record = recordFromUnknown(payload)
  return (
    stringField(record, "expiresAt") ??
    stringField(nestedRecord(record, "metadata"), "expiresAt")
  )
}

function replyMatchesScope(input: {
  readonly requestScope: TaskInteractionScope
  readonly response: UnknownRecord
}) {
  const replyScope = scopeFromRecord(input.response)
  if (!replyScope) return true
  return (
    replyScope.taskId === input.requestScope.taskId &&
    (!replyScope.attemptId ||
      replyScope.attemptId === input.requestScope.attemptId)
  )
}

function replyMatchesDelivery(input: {
  readonly payload: BoundaryInput
  readonly response: UnknownRecord
}) {
  const delivery = deliveryFromPayload(input.payload)
  if (stringField(delivery, "kind") !== "channel") return true
  const channelId =
    stringField(input.response, "channelId") ??
    stringField(nestedRecord(input.response, "delivery"), "channelId")
  const chatJid =
    stringField(input.response, "chatJid") ??
    stringField(nestedRecord(input.response, "delivery"), "chatJid")
  if (!channelId && !chatJid) return true
  return (
    (!channelId || channelId === stringField(delivery, "channelId")) &&
    (!chatJid || chatJid === stringField(delivery, "chatJid"))
  )
}

export function appliedByDomain(
  interaction: Pick<RuntimeInteractionRecord, "payload">,
): boolean {
  return (
    interaction.payload.spaceRulesChange !== undefined ||
    interaction.payload[ACCOUNT_AUTHORITY_CHANGE_PAYLOAD_KEY] !== undefined ||
    interaction.payload[TASK_BUDGET_REQUEST_PAYLOAD_KEY] !== undefined ||
    Option.isSome(subtreeDelegationProposalFromInteraction(interaction)) ||
    Option.isSome(subtreeDisclosureApprovalFromInteraction(interaction)) ||
    isStandingTriggerApproval(interaction)
  )
}

type RequestAnswerCitation = {
  readonly entryId: string
  readonly ref: TaskEvidenceRef
}

function requestAnswerCitation(request: TaskRecord) {
  const entryId = request.settlement?.entryRef
  return entryId === undefined
    ? Effect.fail(
        new Error(
          `Request Task ${request.taskId} has no settlement entry to cite its answer by.`,
        ),
      )
    : Effect.succeed({
        entryId,
        ref: journalEntryEvidenceRef({ taskId: request.taskId, entryId }),
      })
}

function getRequiredTask(input: {
  readonly taskId: string
  readonly taskQueries: TaskQueryApi
}) {
  return Effect.gen(function* () {
    const task = yield* input.taskQueries.getTask(input.taskId)
    if (Option.isSome(task)) return task.value
    return yield* Effect.fail(
      new Error(`Task "${input.taskId}" was not found.`),
    )
  })
}

function authoritativeInteractionScope(input: {
  readonly task: TaskRecord
  readonly requested: TaskInteractionScope
}) {
  return Effect.gen(function* () {
    if (input.requested.taskId !== input.task.taskId) {
      return yield* Effect.fail(
        new Error("Interaction scope does not address the resolved Task."),
      )
    }
    if (input.requested.attemptId === null)
      return {
        taskId: input.task.taskId,
        attemptId: null,
      } satisfies TaskInteractionScope
    const attempt = input.task.attempts.find(
      (candidate) =>
        candidate.execution.attemptRef.attemptId === input.requested.attemptId,
    )
    if (!attempt) {
      return yield* Effect.fail(
        new Error(
          `Attempt ${input.requested.attemptId} does not belong to Task ${input.task.taskId}.`,
        ),
      )
    }
    return {
      taskId: input.task.taskId,
      attemptId: attempt.execution.attemptRef.attemptId,
    } satisfies TaskInteractionScope
  })
}

export const taskInteractionServiceLayerBase = Layer.effect(
  TaskInteractionService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const cryptoContext = EffectContext.make(Crypto.Crypto, crypto)
    const provideCrypto = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, Exclude<R, Crypto.Crypto>> =>
      effect.pipe(Effect.provide(cryptoContext))
    const sqlite = yield* SqliteGatewayDatabase
    const interactions = yield* OuterInteractionRepository
    const kernel = yield* TaskCommandService
    const taskQueries = yield* TaskQueryService
    const taskTrees = yield* TaskService
    const conversations = yield* ConversationReader
    const rulesContext =
      yield* Effect.context<
        Effect.Services<
          | ReturnType<typeof settleSpaceRulesChange>
          | ReturnType<typeof prepareSpaceRulesAnswer>
          | ReturnType<typeof applyAccountAuthorityAnswer>
        >
      >()
    const requestTasks = yield* RequestTaskService
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    const taskPlaces = yield* Effect.serviceOption(TaskPlaceAuthority)
    const beforeDelegationAdmits = (
      interaction: RuntimeInteractionRecord,
    ): Effect.Effect<OfferedPlacesHeld> =>
      Option.isNone(taskPlaces) ||
      (Option.isNone(subtreeDelegationProposalFromInteraction(interaction)) &&
        Option.isNone(subtreeDisclosureApprovalFromInteraction(interaction)))
        ? Effect.succeed(nothingGathered)
        : gatherOfferedPlaces(taskPlaces.value.declarations).pipe(
            Effect.map(withOfferedPlaces),
          )
    const publishPersonalWake = (interaction: RuntimeInteractionRecord) =>
      afterSqliteTransactionCommit(
        Effect.gen(function* () {
          if (Option.isNone(eventBus)) return
          const current = yield* interactions.getInteraction({
            personId: interaction.personId,
            requestId: interaction.id,
          })
          if (!current) return
          yield* publishPersonalInteractionWake(current, eventBus.value).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
          )
        }),
        sqlite,
        `personal-interaction-wake:${interaction.id}:${interaction.status}`,
      )
    const checkDelegationDecision = (input: {
      readonly interaction: RuntimeInteractionRecord
      readonly answerer: RequestAnswerer
    }) =>
      Option.isNone(subtreeDelegationProposalFromInteraction(input.interaction))
        ? Effect.void
        : checkSubtreeDelegationDecider({
            interaction: input.interaction,
            replier:
              input.answerer.kind === "person"
                ? input.answerer.principal
                : input.answerer.onBehalfOf,
            reviewedBy:
              input.answerer.kind === "reviewer"
                ? {
                    taskId: input.answerer.taskId,
                    attemptId: input.answerer.attemptId,
                  }
                : null,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            provideCrypto,
            Effect.catchTag("SubtreeDelegationApprovalError", (error) =>
              Effect.fail(
                error.code === "refused"
                  ? new RequestDomainRefusal({
                      code: "not_authorized",
                      message: error.message,
                    })
                  : error,
              ),
            ),
          )
    const applyLocks = new Map<string, Semaphore.Semaphore>()
    const withApplyLock = <A, E, R>(
      requestTaskId: string,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.suspend(() => {
        let lock = applyLocks.get(requestTaskId)
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1)
          applyLocks.set(requestTaskId, lock)
        }
        return lock.withPermits(1)(effect)
      })
    const requestCheckpoint = (checkpoint: InteractionRequestCheckpoint) =>
      Effect.gen(function* () {
        const fault = yield* InteractionRequestFaultContext
        if (Option.isSome(fault)) yield* fault.value(checkpoint)
      })
    const requireTaskThreadForTask = (input: {
      readonly task: TaskRecord
      readonly operation: string
    }) =>
      Effect.gen(function* () {
        const maybeRoot = yield* resolveTaskRootBacklink({
          taskTrees,
          queries: taskQueries,
          task: input.task,
        }).pipe(Effect.provideService(ConversationReader, conversations))
        if (
          Option.isSome(maybeRoot) &&
          maybeRoot.value.tasks.some((ref) => ref.taskId === input.task.taskId)
        ) {
          return maybeRoot.value.root.rootId
        }
        return yield* Effect.fail(
          taskShellError({
            message: `Task "${input.task.taskId}" is not attached to a root Task for ${input.operation}.`,
            module: "task.interaction-delivery",
            cause: {
              taskId: input.task.taskId,
              operation: input.operation,
            },
          }),
        )
      })
    const refuseAnswer = (message: string) =>
      Effect.fail(
        taskShellError({
          message,
          module: "task.interaction-delivery",
          cause: new RequestAnswerRefused({ message }),
        }),
      )
    const preflightReplyAt = (
      input: Parameters<TaskInteractionServiceApi["preflightReply"]>[0],
      repliedAt: string,
    ) =>
      Effect.gen(function* () {
        if (input.viewer.kind !== "context_identity") {
          return yield* refuseAnswer(
            "Only an admitted person principal can reply to this interaction.",
          )
        }
        const current = yield* readAddressedInteraction({
          viewer: input.viewer,
          requestId: input.requestId,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
        if (!current) {
          return yield* refuseAnswer(
            `Interaction request ${input.requestId} was not found.`,
          )
        }
        const requestedScope: TaskInteractionScope = {
          taskId: current.taskId,
          attemptId: current.attemptId,
        }
        const task = yield* getRequiredTask({
          taskId: requestedScope.taskId,
          taskQueries,
        })
        if (!identityMatches(task.identity, input.identity)) {
          return yield* refuseAnswer(
            `Interaction request ${input.requestId} is outside the caller tenant, profile, user, or Space.`,
          )
        }
        const scope = yield* authoritativeInteractionScope({
          task,
          requested: requestedScope,
        })
        const rootId = yield* requireTaskThreadForTask({
          task,
          operation: "interaction reply preflight",
        })
        const resolvedReplay =
          current.status === "resolved" &&
          answerMatchesStored({
            payload: current.payload,
            stored: current.response ?? {},
            sent: input.response,
          })
        if (current.status !== "pending" && !resolvedReplay) {
          return yield* refuseAnswer(
            `Interaction request ${input.requestId} is ${current.status} and cannot consume this response.`,
          )
        }
        const expiresAt = expiresAtFromPayload(current.payload)
        if (
          current.status === "pending" &&
          expiresAt &&
          Date.parse(expiresAt) <= Date.parse(repliedAt)
        ) {
          return yield* refuseAnswer(
            `Interaction request ${input.requestId} expired at ${expiresAt}.`,
          )
        }
        if (
          !replyMatchesScope({
            requestScope: scope,
            response: input.response,
          }) ||
          !replyMatchesDelivery({
            payload: current.payload,
            response: input.response,
          })
        ) {
          return yield* refuseAnswer(
            `Interaction request ${input.requestId} response does not match its exact scope or delivery.`,
          )
        }
        yield* validateRequestAnswer({
          payload: current.payload,
          response: input.response,
        }).pipe(
          Effect.mapError((cause) =>
            taskShellError({
              message: `Interaction request ${input.requestId} refused the answer: ${cause.message}`,
              module: "task.interaction-delivery",
              cause,
            }),
          ),
        )
        const budgetRefusal = yield* taskBudgetAnswerRefusal({
          interaction: current,
          response: input.response,
          answeringPersonId: input.viewer.contextIdentityId,
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, sqlite),
          Effect.provideService(TaskQueryService, taskQueries),
        )
        if (budgetRefusal !== undefined)
          return yield* Effect.fail(
            taskShellError({
              message: budgetRefusal,
              module: "task.interaction-delivery",
              cause: new PersonReadableAnswerRefusal({
                message: budgetRefusal,
              }),
            }),
          )
        return {
          token: canonicalJson({
            personId: current.personId,
            identity: input.identity,
            viewer: input.viewer,
            interactionId: current.id,
            interactionStatus: current.status,
            interactionUpdatedAt: current.updatedAt,
            scope,
            response: input.response,
          }),
          state: resolvedReplay
            ? ("resolved_replay" as const)
            : ("pending" as const),
          interaction: current,
          scope,
          rootId,
        }
      }).pipe(
        Effect.mapError((error) =>
          taskShellError({
            message: "Interaction reply preflight failed.",
            module: "task.interaction-delivery",
            cause: error,
          }),
        ),
      )
    const preflightReply: TaskInteractionServiceApi["preflightReply"] = (
      input,
    ) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          preflightReplyAt(
            input,
            input.answeredAt ?? new Date(now).toISOString(),
          ),
        ),
      )
    const requestTaskOf = (requestId: string) =>
      sqlite.db
        .select({ taskId: outerRequestTaskProjection.requestTaskId })
        .from(outerRequestTaskProjection)
        .where(eq(outerRequestTaskProjection.interactionId, requestId))
        .get()
        .pipe(
          Effect.flatMap((row) =>
            row === undefined
              ? Effect.fail(
                  new Error(
                    `Request ${requestId} has no request Task on this computer.`,
                  ),
                )
              : Effect.succeed(row.taskId),
          ),
        )
    const applyDelegationApproval = (
      interaction: RuntimeInteractionRecord,
      requestTaskId: string,
    ) =>
      Effect.gen(function* () {
        if (
          Option.isNone(subtreeDelegationProposalFromInteraction(interaction))
        )
          return null
        const delegationSettlement = yield* Effect.serviceOption(
          SpaceSubtreeDelegationApprovalSettlement,
        )
        if (Option.isNone(delegationSettlement))
          return yield* new RequestDomainRefusal({
            code: "failed",
            message: "Delegation settlement authority is unavailable.",
          })
        const outcome = yield* delegationSettlement.value
          .settle({ interaction, requestTaskId })
          .pipe(
            Effect.catchTag("SubtreeDelegationApprovalError", (error) =>
              Effect.fail(
                error.code === "refused"
                  ? new RequestDomainRefusal({
                      code: "not_authorized",
                      message: error.message,
                    })
                  : error,
              ),
            ),
          )
        return subtreeDelegationUnapplied(outcome)
      })
    const applyOtherDomains = (input: {
      readonly interaction: RuntimeInteractionRecord
      readonly answerer: RequestAnswerer
      readonly offeredPlaces: ReadonlyArray<OfferedPlaceDeclaration> | undefined
    }) =>
      Effect.gen(function* () {
        const { interaction, answerer } = input
        if (
          Option.isSome(subtreeDisclosureApprovalFromInteraction(interaction))
        ) {
          const disclosureSettlement = yield* Effect.serviceOption(
            SpaceSubtreeDelegationApprovalSettlement,
          )
          if (Option.isNone(disclosureSettlement))
            return yield* new RequestDomainRefusal({
              code: "failed",
              message: "Delegation settlement authority is unavailable.",
            })
          yield* disclosureSettlement.value
            .settleDisclosure({ interaction })
            .pipe(
              Effect.catchTag("SubtreeDelegationApprovalError", (error) =>
                Effect.fail(
                  error.code === "refused"
                    ? new RequestDomainRefusal({
                        code: "not_authorized",
                        message: error.message,
                      })
                    : error,
                ),
              ),
            )
        }
        yield* settleSpaceRulesChange(
          interaction,
          answerer,
          input.offeredPlaces,
        ).pipe(Effect.provide(rulesContext))
        return yield* Effect.void
      })
    const applyDomain = (input: {
      readonly interaction: RuntimeInteractionRecord
      readonly requestTaskId: string
      readonly answer: RequestAnswerCitation
      readonly answerer: RequestAnswerer
      readonly offeredPlaces: ReadonlyArray<OfferedPlaceDeclaration> | undefined
    }) =>
      Effect.gen(function* () {
        const { interaction, requestTaskId, answerer } = input
        yield* checkDelegationDecision({ interaction, answerer })
        const unapplied = yield* applyDelegationApproval(
          interaction,
          requestTaskId,
        )
        yield* applyOtherDomains(input)
        return unapplied
      })
    const domainRefusalOf = (cause: unknown): Option.Option<RequestRefusal> => {
      for (
        let current: unknown = cause;
        current !== null && current !== undefined;
        current = Predicate.hasProperty(current, "cause")
          ? current.cause
          : undefined
      )
        if (current instanceof RequestDomainRefusal)
          return Option.some({ code: current.code, message: current.message })
      return Option.none()
    }
    const applyAnswer: TaskInteractionServiceApi["applyAnswer"] = (
      requestTaskId,
    ) =>
      provideCrypto(
        withApplyLock(
          requestTaskId,
          Effect.gen(function* () {
            const request = yield* getRequiredTask({
              taskId: requestTaskId,
              taskQueries,
            })
            if (
              !requestAnswerAwaitsDomain(request) ||
              request.external?.kind !== "request"
            )
              return yield* Effect.void
            const person = requestPersonOf(request)
            if (Option.isNone(person)) return yield* Effect.void
            const interaction = yield* requestRecordOf({
              database: sqlite,
              task: request,
            })
            const refuse = (message: string) =>
              requestTasks
                .recordApplied({
                  requestTaskId,
                  applied: { refusal: { code: "failed", message } },
                })
                .pipe(Effect.asVoid)
            if (!interaction || interaction.status !== "resolved")
              return yield* refuse(
                `Request ${request.external.requestId} has no answer to apply.`,
              )
            const askingTask = yield* taskQueries.getTask(interaction.taskId)
            if (Option.isNone(askingTask))
              return yield* refuse(
                `Request ${request.external.requestId} has no asking Task to apply its answer to.`,
              )
            const asking = askingTask.value
            yield* authoritativeInteractionScope({
              task: asking,
              requested: {
                taskId: interaction.taskId,
                attemptId: interaction.attemptId,
              },
            })
            const answeredBy =
              request.settlement?.externalResult?.kind === "request"
                ? request.settlement.externalResult.answeredBy
                : undefined
            const answerer: RequestAnswerer =
              answeredBy?.kind === "reviewer"
                ? {
                    kind: "reviewer",
                    taskId: answeredBy.taskId,
                    attemptId: answeredBy.attemptId,
                    onBehalfOf: person.value,
                  }
                : { kind: "person", principal: person.value }
            const offeredPlaces = yield* prepareSpaceRulesAnswer(
              interaction,
            ).pipe(Effect.provide(rulesContext))
            const authorityRefusal = yield* applyAccountAuthorityAnswer(
              interaction,
              answerer,
            ).pipe(
              Effect.andThen(applyTaskBudgetAnswer(interaction, answerer)),
              Effect.provide(rulesContext),
              Effect.provideService(TaskCommandService, kernel),
              Effect.provideService(TaskQueryService, taskQueries),
              Effect.as(null),
              Effect.catch((cause) =>
                Option.match(domainRefusalOf(cause), {
                  onSome: Effect.succeed,
                  onNone: () => Effect.fail(cause),
                }),
              ),
            )
            if (authorityRefusal !== null) {
              yield* requestTasks.recordApplied({
                requestTaskId,
                applied: { refusal: authorityRefusal },
              })
              return yield* Effect.void
            }
            const triggerRefusal = yield* admitApprovedStandingTriggers(
              interaction,
            ).pipe(Effect.provideService(TaskCommandService, kernel))
            if (Option.isSome(triggerRefusal)) {
              yield* requestTasks.recordApplied({
                requestTaskId,
                applied: { refusal: triggerRefusal.value },
              })
              return yield* Effect.void
            }
            const delegationAdmits = yield* beforeDelegationAdmits(interaction)
            const refused = yield* kernel
              .withTaskTransactions(
                [interaction.taskId, requestTaskId],
                delegationAdmits(
                  Effect.gen(function* () {
                    const current = yield* getRequiredTask({
                      taskId: requestTaskId,
                      taskQueries,
                    })
                    if (!requestAnswerAwaitsDomain(current))
                      return yield* Effect.void
                    const held = yield* requestRecordOf({
                      database: sqlite,
                      task: current,
                    })
                    if (held === null || held.status !== "resolved")
                      return yield* new RequestDomainRefusal({
                        code: "failed",
                        message: `Request ${interaction.id} has no answer to apply.`,
                      })
                    const answer = yield* requestAnswerCitation(current)
                    const unapplied = yield* applyDomain({
                      interaction,
                      requestTaskId,
                      answer,
                      answerer,
                      offeredPlaces,
                    })
                    yield* announceTaskCommit(sqlite, interaction.taskId)
                    yield* requestTasks.recordApplied({
                      requestTaskId,
                      applied: { refusal: unapplied },
                    })
                    return yield* Effect.void
                  }),
                ),
              )
              .pipe(
                Effect.as(null),
                Effect.catch((cause) =>
                  Option.match(domainRefusalOf(cause), {
                    onSome: Effect.succeed,
                    onNone: () => Effect.fail(cause),
                  }),
                ),
              )
            if (refused === null) return yield* Effect.void
            yield* requestTasks.recordApplied({
              requestTaskId,
              applied: { refusal: refused },
            })
            return yield* Effect.void
          }),
        ),
      ).pipe(
        Effect.mapError((cause) =>
          taskShellError({
            message: "The answered request could not be applied.",
            module: "task.interaction-delivery",
            cause,
          }),
        ),
      )
    return TaskInteractionService.of({
      applyAnswer,
      requestTaskId: (requestId) =>
        requestTaskOf(requestId).pipe(
          Effect.mapError((cause) =>
            taskShellError({
              message: `Request ${requestId} has no request Task on this computer.`,
              module: "task.interaction-delivery",
              cause,
            }),
          ),
        ),
      preflightReply,
      defaultReplyBindingState: (input) =>
        interactions
          .listInteractionsForAttempt(input)
          .pipe(
            Effect.map((records) =>
              records.some((record) =>
                Option.isSome(
                  requestInputAdmissionMarkerFromPayload(record.payload),
                ),
              )
                ? ("disabled" as const)
                : ("enabled" as const),
            ),
          ),
      registerAsked: (input) =>
        provideCrypto(
          Effect.gen(function* () {
            const interaction = yield* Schema.decodeUnknownEffect(
              Schema.toEncoded(RuntimeInteractionRecordSchema),
            )(input.interaction)
            const registered = yield* requestTasks.registerInteraction(
              {
                ...interaction,
                ...(input.review === undefined ? {} : { review: input.review }),
              },
              input.appliedByDomain,
            )
            yield* publishPersonalWake(registered)
            return registered
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimeInteractionOwnershipError
                ? cause
                : new RuntimeInteractionContractError({
                    message:
                      "The request asked from the other computer could not be registered.",
                    cause,
                  }),
            ),
          ),
        ),
      request: (input) =>
        recordFromUnknown(input.interaction.payload)[
          TASK_BUDGET_REQUEST_PAYLOAD_KEY
        ] !== undefined && input.requester !== TASK_BUDGET_REQUESTER
          ? Effect.fail(
              taskShellError({
                message:
                  "budget_ask_refused: only a Task's budget asks the person for budget, so nothing was asked.",
                module: "task.interaction-delivery",
              }),
            )
          : requestTasks.relayingAsks(
              provideCrypto(
                Effect.gen(function* () {
                  const askedBudget =
                    recordFromUnknown(input.interaction.payload)[
                      TASK_BUDGET_REQUEST_PAYLOAD_KEY
                    ] !== undefined
                  const proposedPayload = askedBudget
                    ? {
                        ...requesterPayload(input),
                        requester: TASK_BUDGET_REQUESTER,
                      }
                    : requesterPayload(input)
                  const requestedScope: TaskInteractionScope =
                    input.forTask === undefined
                      ? yield* requiredScope(proposedPayload)
                      : { taskId: input.forTask, attemptId: null }
                  const offered =
                    yield* requestTasks.beforeRegistering(requestedScope)
                  const persisted = yield* kernel.withTaskTransaction(
                    requestedScope.taskId,
                    offered(
                      Effect.gen(function* () {
                        const task = yield* getRequiredTask({
                          taskId: requestedScope.taskId,
                          taskQueries,
                        })
                        if (input.interaction.kind === "request_input") {
                          const root = yield* getRequiredTask({
                            taskId: task.rootRef.taskId,
                            taskQueries,
                          })
                          if (root.settlement?.lifecycle === "terminal")
                            return yield* new TaskQuestionRefusedError({
                              reason: "root_settled",
                              taskId: task.taskId,
                              rootId: root.taskId,
                              message: `question_root_settled: Task ${task.taskId} cannot ask a question because its root Task ${root.taskId} has settled. Nothing was asked.`,
                            })
                        }
                        const scope = yield* authoritativeInteractionScope({
                          task,
                          requested: requestedScope,
                        })
                        const payload = { ...proposedPayload, scope }
                        const marker =
                          requestInputAdmissionMarkerFromPayload(payload)
                        const addressing = yield* admitInteractionAddressees({
                          payload,
                          proposal: Option.isSome(marker)
                            ? marker.value.operation.addressee
                            : recordFromUnknown(proposedPayload).addressee,
                          space: yield* requireTaskSpace(task.taskId).pipe(
                            Effect.provideService(
                              SqliteGatewayDatabase,
                              sqlite,
                            ),
                          ),
                          admittedAt: input.interaction.createdAt,
                        }).pipe(
                          Effect.provideService(SqliteGatewayDatabase, sqlite),
                        )
                        if (
                          Option.isSome(marker) &&
                          input.forTask !== undefined
                        )
                          return yield* Effect.fail(
                            new Error(
                              "An input request is asked by its Attempt, never by the host.",
                            ),
                          )
                        if (Option.isSome(marker)) {
                          const operation = marker.value.operation
                          const attempt = task.attempts.find(
                            (candidate) =>
                              candidate.execution.attemptRef.attemptId ===
                              operation.authorship.attemptId,
                          )
                          if (
                            operation.requestId !== input.interaction.id ||
                            operation.authorship.taskId !== task.taskId ||
                            operation.authorship.attemptId !==
                              scope.attemptId ||
                            operation.correlation.taskId !== task.taskId ||
                            attempt?.attemptId !==
                              operation.authorship.attemptId
                          )
                            return yield* Effect.fail(
                              new Error(
                                "The input request does not match its admitted Attempt authorship.",
                              ),
                            )
                        }
                        if (
                          input.interaction.personId !== task.identity.personId
                        )
                          return yield* Effect.fail(
                            new Error(
                              "The request does not belong to the asking Task's user.",
                            ),
                          )
                        yield* requireTaskThreadForTask({
                          task,
                          operation: "request Task admission",
                        })
                        const waits =
                          input.forTask !== undefined &&
                          input.forTaskWaits !== false
                        const interaction =
                          yield* requestTasks.registerInteraction(
                            {
                              ...input.interaction,
                              review: input.review,
                              waits,
                              addressing,
                              personId: task.identity.personId,
                              spaceId: task.identity.spaceId,
                              rootId: task.rootRef.taskId,
                              taskId: scope.taskId,
                              attemptId: scope.attemptId,
                              payload,
                            },
                            appliedByDomain({ payload }) ||
                              input.forTask !== undefined,
                          )
                        yield* requestCheckpoint("interaction_registered")
                        yield* announceTaskCommit(sqlite, scope.taskId)
                        if (
                          Option.isSome(marker) ||
                          Option.isSome(
                            subtreeDelegationProposalFromInteraction(
                              interaction,
                            ),
                          ) ||
                          interaction.payload.wait === true
                        ) {
                          yield* requestTasks.waitForRequest({
                            taskId: task.taskId,
                            requestId: interaction.id,
                          })
                          yield* clearTurnEndSettle(task.taskId).pipe(
                            Effect.provideService(
                              SqliteGatewayDatabase,
                              sqlite,
                            ),
                          )
                        }
                        yield* requestCheckpoint("dependency_recorded")
                        if (input.commitWithRequest !== undefined)
                          yield* input
                            .commitWithRequest(interaction)
                            .pipe(
                              Effect.mapError(
                                (cause) => new RequestCommitFailure({ cause }),
                              ),
                            )
                        return interaction
                      }),
                    ),
                  )
                  yield* publishPersonalWake(persisted)
                  if (
                    input.syncEvent &&
                    Option.isSome(eventBus) &&
                    !persisted.reviewed
                  )
                    yield* afterSqliteTransactionCommit(
                      eventBus.value.publish(input.syncEvent),
                      sqlite,
                      `interaction-sync:${persisted.id}`,
                    )
                  return persisted
                }).pipe(
                  Effect.mapError((cause) =>
                    cause instanceof TaskQuestionRefusedError
                      ? cause
                      : taskShellError({
                          message:
                            cause instanceof RequestCommitFailure
                              ? cause.cause.message
                              : cause instanceof
                                    RuntimeInteractionContractError &&
                                  cause.cause instanceof ReviewedActionTooLarge
                                ? cause.cause.message
                                : "Request Task admission failed.",
                          module: "task.interaction-delivery",
                          cause,
                        }),
                  ),
                ),
              ),
            ),
      reply: (input) =>
        provideCrypto(
          Effect.gen(function* () {
            const repliedAt =
              input.answeredAt ??
              new Date(yield* Clock.currentTimeMillis).toISOString()
            const preflight = yield* preflightReplyAt(input, repliedAt)
            if (
              preflight.token !== input.preflightToken &&
              preflight.state !== "resolved_replay"
            )
              return yield* Effect.fail(
                new Error("The request Task changed after reply preflight."),
              )
            const scope = preflight.scope
            const requestTaskId = yield* requestTaskOf(preflight.interaction.id)
            return yield* kernel.withTaskTransactions(
              [scope.taskId, requestTaskId],
              Effect.gen(function* () {
                const current = preflight.interaction
                const interaction = yield* requestTasks.settleInteraction({
                  replyViewer:
                    input.viewer.kind === "context_identity"
                      ? input.viewer
                      : undefined,
                  personId: current.personId,
                  spaceId: current.spaceId,
                  rootId: current.rootId,
                  taskId: current.taskId,
                  attemptId: current.attemptId,
                  requestId: current.id,
                  status: "resolved",
                  response: input.response,
                  settledAt: repliedAt,
                  ...(input.relayedFrom === undefined
                    ? {}
                    : { relayedFrom: input.relayedFrom }),
                })
                const answer = yield* requestAnswerCitation(
                  yield* getRequiredTask({
                    taskId: requestTaskId,
                    taskQueries,
                  }),
                )
                yield* announceTaskCommit(sqlite, current.taskId)
                if (preflight.state !== "resolved_replay") {
                  const requestTask = requestTaskId
                  yield* afterSqliteTransactionCommit(
                    applyAnswer(requestTask).pipe(
                      Effect.catchCause((cause) =>
                        Cause.hasInterruptsOnly(cause)
                          ? Effect.interrupt
                          : Effect.logError(
                              "The answered request's domain will apply it when the clock recovers it.",
                              { requestTask, cause: Cause.pretty(cause) },
                            ),
                      ),
                    ),
                    sqlite,
                    `request-answer-applied:${requestTask}`,
                  )
                }
                yield* publishPersonalWake(interaction)
                return {
                  accepted: true,
                  replied: true,
                  replayed: preflight.state === "resolved_replay",
                  interaction,
                  answerRef: answer.ref,
                  scope,
                } satisfies TaskInteractionReplyResult
              }),
            )
          }).pipe(
            Effect.mapError((cause) =>
              taskShellError({
                message:
                  cause instanceof RuntimeInteractionOwnershipError
                    ? `The request refused the answer: ${cause.message}`
                    : "The request Task answer could not be committed.",
                module: "task.interaction-delivery",
                cause,
              }),
            ),
          ),
        ),
    })
  }),
)

export const taskInteractionServiceLayer = taskInteractionServiceLayerBase
