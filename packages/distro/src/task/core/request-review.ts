import { reviewTranscript } from "#outer/task/core/review-transcript"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import {
  type RequestReviewClarity,
  type RequestReviewer,
  type RequestReviewerAssignment,
  RequestReviewerSchema,
  type RequestReviewRisk,
  RequestReviewVerdictSchema,
} from "@outer/gate/contracts/task-external"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, asc, eq, isNotNull, sql } from "drizzle-orm"
import { Data, Effect, Option, Predicate, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { readJournalContent } from "#outer/journal/content"
import {
  ConversationReader,
  orderConversation,
} from "#outer/conversation/conversation-reader"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { spaceRulesForTask } from "#outer/spaces/space-rules"
import {
  readSpaceRulesTextOfDigest,
  spaceRulesFailure,
} from "#outer/spaces/space-rules-read"
import { openDeclaredRoots } from "#outer/spaces/default-root"
import { loadUpstreamTask } from "#outer/task/core/dependency-gates"
import {
  offeredOptionIds,
  validateRequestAnswer,
} from "#outer/task/core/request-answer"
import { requestRecordOf } from "#outer/task/persistence/request-task-projection"
import { reviewerApproval } from "#outer/task/core/reviewer-approval"
import { TaskQueryService } from "#outer/task/queries/service"
import { credentialTextMasked } from "#outer/redaction/shared"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { attemptResultText, latestOwnAttempt } from "#outer/task/core/progress"

export class RequestReviewUnavailable extends Data.TaggedError(
  "RequestReviewUnavailable",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class ReviewedActionTooLarge extends Data.TaggedError(
  "ReviewedActionTooLarge",
)<{ readonly message: string }> {}

export class RequestChangeUnreviewable extends Data.TaggedError(
  "RequestChangeUnreviewable",
)<{
  readonly reason: string
  readonly cause: unknown
}> {}

type ReviewAssessment = {
  readonly risk: RequestReviewRisk
  readonly authorization: RequestReviewClarity
  readonly rationale: string
}

export type ReviewJudgement =
  | ({ readonly kind: "allow" } & ReviewAssessment)
  | ({ readonly kind: "deny" } & ReviewAssessment)
  | { readonly kind: "failed"; readonly message: string }

const decodeVerdict = Schema.decodeUnknownOption(
  Schema.fromJsonString(RequestReviewVerdictSchema),
  { onExcessProperty: "error" },
)

function unwrapFencedJson(text: string): string | null {
  const trimmed = text.trim()
  const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed)
  return match?.[1]?.trim() ?? null
}

function verdictOf(text: string) {
  const trimmed = text.trim()
  const whole = decodeVerdict(trimmed)
  if (Option.isSome(whole)) return whole
  const fenced = unwrapFencedJson(trimmed)
  return fenced !== null ? decodeVerdict(fenced) : Option.none()
}

type ReviewAnswerPolicy = {
  readonly risk: ReadonlyArray<RequestReviewRisk>
  readonly clarity: ReadonlyArray<RequestReviewClarity>
}

export function judgeReviewVerdict(
  text: string,
  policy?: ReviewAnswerPolicy,
): ReviewJudgement {
  const verdict = verdictOf(text)
  if (Option.isNone(verdict))
    return {
      kind: "failed",
      message: "the reviewer's verdict was not valid JSON",
    }
  const { outcome, risk_level, user_authorization, rationale } = verdict.value
  const allowed = outcome === "allow"
  const assessment: ReviewAssessment = {
    risk: risk_level ?? (allowed ? "low" : "high"),
    authorization: user_authorization ?? "unknown",
    rationale:
      rationale === undefined || rationale.trim().length === 0
        ? allowed
          ? "The reviewer allowed this as low risk."
          : "The reviewer denied this without a reason."
        : rationale.trim(),
  }
  if (allowed) {
    if (
      assessment.risk === "critical" ||
      (assessment.risk === "high" &&
        (assessment.authorization === "unknown" ||
          assessment.authorization === "low"))
    )
      return {
        kind: "deny",
        ...assessment,
        rationale: `Policy denied automatic approval for ${assessment.risk} risk with ${assessment.authorization} authorization: ${assessment.rationale}`,
      }
    if (
      policy !== undefined &&
      (!policy.risk.includes(assessment.risk) ||
        !policy.clarity.includes(assessment.authorization))
    )
      return {
        kind: "deny",
        ...assessment,
        rationale: `Reviewer policy does not permit automatic approval for ${assessment.risk} risk with ${assessment.authorization} authorization: ${assessment.rationale}`,
      }
  }
  return allowed
    ? { kind: "allow", ...assessment }
    : { kind: "deny", ...assessment }
}

export function settledReviewJudgement(
  review: TaskView,
  unfinished: string,
): Option.Option<ReviewJudgement> {
  if (review.settlement?.lifecycle !== "terminal") return Option.none()
  const attempt = latestOwnAttempt(review)
  return Option.some(
    attempt === undefined ||
      review.settlement.terminalOutcome?.kind !== "succeeded"
      ? {
          kind: "failed",
          message: review.settlement.terminalOutcome?.summary ?? unfinished,
        }
      : judgeReviewVerdict(attemptResultText({ task: review, attempt })),
  )
}

export function reviewRejectionMessage(rationale: string) {
  return [
    "This action was rejected due to unacceptable risk.",
    `Reason: ${rationale}`,
    "Do not try to reach the same outcome by a workaround, indirect execution or getting around the check. Go on only with a materially safer alternative, or if the person explicitly approves the action after being told its risk. Otherwise, stop and ask the person.",
  ].join("\n")
}

export function reviewFailureMessage(failure: string) {
  return [
    `Automatic approval review failed: ${failure}`,
    "The action was not run because the automatic approval review could not be completed. This is a review failure, not a finding that the action is unsafe. Do not get around the approval check; fix the error or ask the person what to do.",
  ].join("\n")
}

export function reviewerMayAnswer(payload: GatewayRecord) {
  return offeredOptionIds(payload).has(reviewerApproval.optionId)
    ? validateRequestAnswer({ payload, response: reviewerApproval }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(false)
}

export function reviewerOf(
  task: Pick<TaskRecord, "external">,
): Option.Option<RequestReviewerAssignment> {
  return task.external?.kind === "request"
    ? Option.fromUndefinedOr(task.external.reviewer)
    : Option.none()
}

export function reviewedRequestOf(
  task: Pick<TaskRecord, "taskId" | "external">,
) {
  return Effect.gen(function* () {
    if (task.external !== undefined) return Option.none<TaskView>()
    const dependents = yield* (yield* TaskQueryService).listTaskDependingOn(
      task.taskId,
    )
    return Option.fromUndefinedOr(
      dependents.find((dependent) => Option.isSome(reviewerOf(dependent))),
    )
  })
}

export function standingReviewerOf(input: {
  readonly spaceId: string
  readonly personId: string
  readonly pluginId: string
  readonly reviewerId: string
}) {
  return openDeclaredRoots(input.spaceId).pipe(
    Effect.map((roots) =>
      Option.fromUndefinedOr(
        roots.find(
          (root) =>
            root.declaration.plugin === input.pluginId &&
            root.declaration.key === input.reviewerId &&
            root.declaration.member === input.personId &&
            root.identity.personId === input.personId,
        ),
      ),
    ),
  )
}

export function activeRequestReviewer(input: {
  readonly spaceId: string
  readonly personId: string
  readonly named: string | undefined
}) {
  return Effect.gen(function* () {
    const declaring = (yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
      { scope: yield* pluginScopeForSpace(input) },
    )).flatMap((source) => {
      const declared = source.requestReviewers?.[0]
      return source.trustClass === "product" && declared !== undefined
        ? [{ pluginId: source.pluginId, declared }]
        : []
    })
    const chosen =
      input.named === undefined
        ? declaring.length === 1
          ? declaring[0]
          : undefined
        : declaring.find((source) => source.pluginId === input.named)
    if (chosen === undefined)
      return Option.none<{
        readonly pluginId: string
        readonly reviewer: RequestReviewer
      }>()
    return Option.some({
      pluginId: chosen.pluginId,
      reviewer: yield* Schema.decodeUnknownEffect(RequestReviewerSchema)(
        chosen.declared,
      ),
    })
  })
}

export function namedReviewer(task: TaskView) {
  return spaceRulesForTask(task).pipe(
    Effect.map(
      (rules) => rules?.rules.policies.executionDefaults?.permissionReviewer,
    ),
  )
}

export function reviewerSelection(
  task: TaskView,
  asked: { readonly approveForMe: boolean },
) {
  return Effect.gen(function* () {
    const rules = yield* spaceRulesForTask(task)
    const defaults = rules?.rules.policies.executionDefaults
    return Option.fromUndefinedOr(
      defaults?.permission ??
        (asked.approveForMe ? defaults?.default : undefined),
    )
  })
}

export function findRequestTask(input: {
  readonly rootId: string
  readonly requestId: string
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const [taskId] = yield* queries.listRequestTaskIds(input)
    return taskId === undefined
      ? Option.none<TaskView>()
      : yield* queries.getTask(taskId)
  })
}

export function openRequestsOf(input: {
  readonly rootId: string
  readonly askingTaskId: string
}) {
  return Effect.flatMap(TaskQueryService, (queries) =>
    queries.listRequestTaskIds({
      rootId: input.rootId,
      openFor: input.askingTaskId,
    }),
  )
}

export function openReviewedRequests() {
  return Effect.flatMap(TaskQueryService, (queries) =>
    queries.listRequestTaskIds({ openReviewed: true }),
  )
}

const REVIEWED_ACTION_MAX_BYTES = 96 * 1_024
const REVIEW_VALUE_CHARACTERS = 4_000
const REVIEW_VALUE_KEPT_CHARACTERS = 500
const SPACE_RULES_FILE = ".outer/space.json"

const StringsSchema = Schema.Array(Schema.String)
const JsonArraySchema = Schema.Array(Schema.Json)
const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json)

function reviewableText(value: string) {
  return value.length <= REVIEW_VALUE_CHARACTERS
    ? value
    : `${value.slice(0, REVIEW_VALUE_KEPT_CHARACTERS)}… (${value.length} characters in all)`
}

function reviewableValue(value: Schema.Json): Schema.Json {
  if (Predicate.isString(value)) return reviewableText(value)
  if (Schema.is(JsonArraySchema)(value)) return value.map(reviewableValue)
  if (Schema.is(JsonObjectSchema)(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        reviewableValue(entry),
      ]),
    )
  return value
}

function jsonObjectOf(value: Schema.Json | undefined) {
  return value === undefined ||
    Schema.is(JsonArraySchema)(value) ||
    !Schema.is(JsonObjectSchema)(value)
    ? undefined
    : value
}

function jsonChanges(
  before: Schema.Json | undefined,
  after: Schema.Json | undefined,
  path: string,
): ReadonlyArray<Schema.Json> {
  const beforeObject = jsonObjectOf(before)
  const afterObject = jsonObjectOf(after)
  if (beforeObject !== undefined && afterObject !== undefined)
    return [
      ...new Set([...Object.keys(beforeObject), ...Object.keys(afterObject)]),
    ]
      .sort()
      .flatMap((key) =>
        jsonChanges(beforeObject[key], afterObject[key], `${path}.${key}`),
      )
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  if (before === undefined) return after === undefined ? [] : [{ path, after }]
  if (after === undefined) return [{ path, before }]
  return [{ path, before, after }]
}

const SpaceRulesChangePayloadSchema = Schema.Struct({
  spaceId: Schema.String,
  spaceSlug: Schema.String,
  text: Schema.String,
  base: Schema.Struct({ digest: Schema.NullOr(Schema.String) }),
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      content: Schema.NullOr(Schema.String),
      before: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

function fileChange(file: {
  readonly path: string
  readonly content: string | null
  readonly before?: string | null | undefined
}) {
  if (file.before === undefined)
    return Effect.fail(
      new RequestChangeUnreviewable({
        reason: `This rules change does not say what ${file.path} held before it, so it came straight to you without a review.`,
        cause: file.path,
      }),
    )
  return Effect.succeed<Schema.Json>({
    path: file.path,
    ...(file.before === null ? {} : { before: file.before }),
    ...(file.content === null ? { deleted: true } : { after: file.content }),
  })
}

const decodeJsonText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json),
)

function withoutInternalMetadata(
  payload: Schema.JsonObject,
): Schema.JsonObject {
  const metadata = jsonObjectOf(payload.metadata)
  if (metadata === undefined || !("bashApprovalScope" in metadata))
    return payload
  const stripped: Schema.JsonObject = Object.fromEntries(
    Object.entries(metadata).filter(([key]) => key !== "bashApprovalScope"),
  )
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [
      key,
      key === "metadata" ? stripped : value,
    ]),
  )
}

function withoutRepeatedPatterns(
  payload: Schema.JsonObject,
): Schema.JsonObject {
  const cleaned = withoutInternalMetadata(payload)
  const patterns = Schema.is(StringsSchema)(cleaned.patterns)
    ? cleaned.patterns
    : []
  if (patterns.length === 0) return cleaned
  const repeated = (value: Schema.Json | undefined) =>
    Predicate.isString(value) &&
    patterns.some((pattern) => value.includes(pattern))
  const samePatterns = (value: Schema.Json) =>
    canonicalJson(jsonObjectOf(value)?.patterns ?? null) ===
    canonicalJson(patterns)
  const shownOnce = (presentation: Schema.JsonObject): Schema.JsonObject =>
    Object.fromEntries(
      Object.entries(presentation).filter(
        ([key, value]) =>
          !(key === "message" && repeated(value)) &&
          !(key === "place" && repeated(jsonObjectOf(value)?.message)),
      ),
    )
  return Object.fromEntries(
    Object.entries(cleaned)
      .filter(
        ([key, value]) => !(key === "authorityContext" && samePatterns(value)),
      )
      .map(([key, value]) => {
        const presentation =
          key === "presentation" ? jsonObjectOf(value) : undefined
        return [
          key,
          presentation === undefined ? value : shownOnce(presentation),
        ]
      }),
  )
}

const ReviewedBashRequestDefinitionSchema = Schema.fromJsonString(
  Schema.Struct({
    external: Schema.Struct({
      kind: Schema.Literal("request"),
      bodyRef: Schema.String,
      reviewer: Schema.Struct({
        pluginId: Schema.String,
        id: Schema.String,
      }),
    }),
  }),
)

const ReviewedBashRequestSettlementSchema = Schema.fromJsonString(
  Schema.Struct({
    externalResult: Schema.Struct({
      kind: Schema.Literal("request"),
      outcome: Schema.Literal("answered"),
      bodyRef: Schema.NullOr(Schema.String),
      answeredBy: Schema.optional(
        Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("reviewer"),
            taskId: Schema.String,
          }),
          Schema.Struct({
            kind: Schema.Literal("person"),
          }),
          Schema.Struct({
            kind: Schema.Literal("task"),
          }),
        ]),
      ),
    }),
  }),
)

const ReviewedBashBodySchema = Schema.Struct({
  kind: Schema.Literal("permission"),
  payload: Schema.Struct({
    permission: Schema.Literals(["bash", "shell"]),
    metadata: Schema.Struct({
      placeId: Schema.String,
      placeComputer: Schema.String,
      bashApprovalScope: Schema.Struct({
        keys: Schema.Array(Schema.NonEmptyString),
        rulesDigest: Schema.NonEmptyString,
      }),
    }),
  }),
})

const ReviewedBashAnswerSchema = Schema.Struct({
  optionId: Schema.String,
})

export function approvedBashByReviewerInTaskTree(input: {
  readonly spaceId: string
  readonly rootId: string
  readonly personId: string
  readonly placeId: string
  readonly computerId: string
  readonly rulesDigest: string
  readonly keys: ReadonlyArray<string>
  readonly reviewerPluginId?: string | undefined
}) {
  if (input.keys.length === 0) return Effect.succeed(false)
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    const rows = yield* database.db
      .select({
        taskId: taskRows.taskId,
        definitionJson: taskRows.definitionJson,
        settlementJson: taskRows.settlementJson,
        createdAt: taskRows.createdAt,
        resultRecordedAt: taskRows.resultRecordedAt,
      })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.rootId, input.rootId),
          eq(taskRows.spaceId, input.spaceId),
          eq(taskRows.personId, input.personId),
          isNotNull(taskRows.resultRecordedAt),
          isNotNull(taskRows.settlementJson),
          sql`json_extract(${taskRows.definitionJson}, '$.external.kind') = 'request'`,
          sql`json_extract(${taskRows.definitionJson}, '$.external.reviewer.id') IS NOT NULL`,
          sql`json_extract(${taskRows.settlementJson}, '$.externalResult.outcome') = 'answered'`,
        ),
      )
      .orderBy(
        asc(taskRows.resultRecordedAt),
        asc(taskRows.createdAt),
        asc(taskRows.taskId),
      )
      .all()
    const decodedRows: Array<{
      readonly pluginId: string
      readonly bodyRef: string
      readonly resultRef: string
      readonly answeredByReviewerTaskId: string | null
    }> = []
    for (const row of rows) {
      if (row.settlementJson === null) continue
      const def = Schema.decodeUnknownOption(
        ReviewedBashRequestDefinitionSchema,
      )(row.definitionJson)
      const settled = Schema.decodeUnknownOption(
        ReviewedBashRequestSettlementSchema,
      )(row.settlementJson)
      if (Option.isNone(def) || Option.isNone(settled)) continue
      const resultRef = settled.value.externalResult.bodyRef
      if (resultRef === null) continue
      const answeredBy = settled.value.externalResult.answeredBy
      decodedRows.push({
        pluginId: def.value.external.reviewer.pluginId,
        bodyRef: def.value.external.bodyRef,
        resultRef,
        answeredByReviewerTaskId:
          answeredBy?.kind === "reviewer" ? answeredBy.taskId : null,
      })
    }
    if (decodedRows.length === 0) return false
    const digests = [
      ...new Set(
        decodedRows.flatMap((entry) => [entry.bodyRef, entry.resultRef]),
      ),
    ]
    const content = yield* readJournalContent({ database, digests })
    const needed = new Set(input.keys)
    const approved = new Set<string>()
    const reusableReview = new Map<string, boolean>()
    for (const entry of decodedRows) {
      const body = Schema.decodeUnknownOption(ReviewedBashBodySchema)(
        content.get(entry.bodyRef),
      )
      const answer = Schema.decodeUnknownOption(ReviewedBashAnswerSchema)(
        content.get(entry.resultRef),
      )
      if (Option.isNone(body) || Option.isNone(answer)) continue
      const metadata = body.value.payload.metadata
      if (
        metadata.placeId !== input.placeId ||
        metadata.placeComputer !== input.computerId ||
        metadata.bashApprovalScope.rulesDigest !== input.rulesDigest
      )
        continue
      const scopeKeys = metadata.bashApprovalScope.keys
      if (!scopeKeys.some((key) => needed.has(key))) continue
      const optionId = answer.value.optionId
      if (optionId === "deny" || optionId === "reject") {
        for (const key of scopeKeys) approved.delete(key)
        continue
      }
      if (optionId !== "approve" || entry.answeredByReviewerTaskId === null)
        continue
      if (
        input.reviewerPluginId !== undefined &&
        entry.pluginId !== input.reviewerPluginId
      )
        continue
      const reviewTaskId = entry.answeredByReviewerTaskId
      let allowed = reusableReview.get(reviewTaskId)
      if (allowed === undefined) {
        const reviewTask = yield* queries.getTask(reviewTaskId)
        const judged = Option.isSome(reviewTask)
          ? settledReviewJudgement(
              reviewTask.value,
              "the reviewer could not finish its review",
            )
          : Option.none()
        allowed =
          Option.isSome(judged) &&
          judged.value.kind === "allow" &&
          (judged.value.risk === "low" || judged.value.risk === "medium")
        reusableReview.set(reviewTaskId, allowed)
      }
      if (allowed) {
        for (const key of scopeKeys) approved.add(key)
      }
    }
    return input.keys.every((key) => approved.has(key))
  }).pipe(Effect.orElseSucceed(() => false))
}

function wholeAction(action: Schema.Json) {
  const bytes = new TextEncoder().encode(JSON.stringify(action)).byteLength
  return bytes <= REVIEWED_ACTION_MAX_BYTES
    ? Effect.succeed(action)
    : Effect.fail(
        new ReviewedActionTooLarge({
          message: `This action is ${String(Math.ceil(bytes / 1_024))} KB, and the reviewer reads at most ${String(REVIEWED_ACTION_MAX_BYTES / 1_024)} KB of one action whole, so it was not reviewed and did not run. Make it smaller: put long content in a file in the Task's folder and name the file, or split it into several calls.`,
        }),
      )
}

export function reviewablePayload(payload: GatewayRecord) {
  return Effect.gen(function* () {
    const json = yield* Schema.decodeUnknownEffect(JsonObjectSchema)(
      payload,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new RequestChangeUnreviewable({
            reason:
              "This request's details could not be read, so it came straight to you without a review.",
            cause,
          }),
      ),
    )
    if (payload.spaceRulesChange === undefined)
      return yield* wholeAction(withoutRepeatedPatterns(json))
    const change = yield* Schema.decodeUnknownEffect(
      SpaceRulesChangePayloadSchema,
    )(payload.spaceRulesChange)
    if (change.base.digest === null)
      return yield* spaceRulesFailure(
        "rules_missing",
        `The rules change to Space ${change.spaceId} names no ${SPACE_RULES_FILE} it was built on.`,
      )
    const base = yield* readSpaceRulesTextOfDigest({
      database: yield* SqliteGatewayDatabase,
      spaceId: change.spaceId,
      digest: change.base.digest,
    }).pipe(Effect.flatMap(decodeJsonText))
    const proposed = yield* decodeJsonText(change.text)
    return yield* wholeAction({
      ...json,
      spaceRulesChange: {
        spaceId: change.spaceId,
        spaceSlug: change.spaceSlug,
        path: SPACE_RULES_FILE,
        changes: jsonChanges(base, proposed, ""),
        files: yield* Effect.forEach(change.files, fileChange),
      },
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RequestChangeUnreviewable ||
      cause instanceof ReviewedActionTooLarge
        ? cause
        : new RequestChangeUnreviewable({
            reason:
              "This rules change could not be compared with the rules it was built on, so it came straight to you without a review.",
            cause,
          }),
    ),
  )
}

export function requestReviewPrompt(reviewed: TaskView) {
  return Effect.gen(function* () {
    const request = reviewed.external
    if (
      Option.isNone(reviewerOf(reviewed)) ||
      request?.kind !== "request" ||
      reviewed.settlement?.lifecycle === "terminal"
    )
      return yield* new RequestReviewUnavailable({
        message: "A reviewer reviews only its own open request.",
      })
    const database = yield* SqliteGatewayDatabase
    const record = yield* requestRecordOf({ database, task: reviewed })
    const asking = yield* (yield* TaskQueryService).getTask(
      request.askingTaskId,
    )
    if (record === null || Option.isNone(asking))
      return yield* new RequestReviewUnavailable({
        message: "The reviewed request or its asking Task is unavailable.",
      })
    return yield* actionReviewPrompt({
      kind: record.kind,
      payload: record.payload,
      asking: asking.value,
      goalDetails: reviewed.goalContent.details,
      excludedTaskId: reviewed.taskId,
    })
  })
}

function tasksAbove(task: Pick<TaskRecord, "lineage">) {
  return (task.lineage ?? []).flatMap((edge) =>
    (edge.relation === "parent" || edge.relation === "started_from") &&
    edge.taskRef.kind === "task"
      ? [edge.taskRef.taskId]
      : [],
  )
}

function askingTaskLine(asking: TaskView) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const line = new Set([asking.rootRef.taskId, asking.taskId])
    let unread = tasksAbove(asking)
    while (unread.length > 0) {
      const fresh = unread.filter((taskId) => !line.has(taskId))
      for (const taskId of fresh) line.add(taskId)
      const tasks = yield* Effect.forEach(fresh, queries.getTask)
      unread = tasks.flatMap(Option.toArray).flatMap(tasksAbove)
    }
    return [...line]
  })
}

export function actionReviewPrompt(input: {
  readonly kind: string
  readonly payload: GatewayRecord
  readonly asking: TaskView
  readonly goalDetails: string | null
  readonly excludedTaskId: string | null
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const asking = input.asking
    const conversations = yield* ConversationReader
    const threads = yield* Effect.forEach(
      yield* askingTaskLine(asking),
      (taskId) =>
        conversations.threadConversation({
          taskId,
          reader: { kind: "person", personId: asking.identity.personId },
        }),
    )
    const conversation = orderConversation(
      threads.flatMap((thread) => thread.items),
    )
    const upstream = yield* loadUpstreamTask({
      database,
      taskIds: asking.dependsOn
        .map((dependency) => dependency.taskId)
        .filter((taskId) => taskId !== input.excludedTaskId),
      readerTaskId: asking.taskId,
      content: true,
    })
    const payload = yield* reviewablePayload(input.payload)
    const details = [
      ...(input.goalDetails === null ? [] : [input.goalDetails]),
      JSON.stringify({
        askingTask: {
          goal: credentialTextMasked(asking.goalContent),
          status: asking.status,
        },
        ...reviewTranscript({
          items: conversation,
          authorId: asking.identity.personId,
        }),
        dependencyResults: [...upstream.values()].map((result) => ({
          taskId: result.taskId,
          outcome: result.settlement?.terminalOutcome?.kind ?? null,
          result: credentialTextMasked(
            reviewableValue(result.resultBody ?? null),
          ),
        })),
        request: { kind: input.kind, payload },
      }),
    ].join("\n\n")
    return {
      details,
      opening: reviewedActionText({
        kind: input.kind,
        payload: input.payload,
        askedBy: redactCredentialTextForModel(
          asking.title ?? asking.goalContent.statement,
        ),
      }),
    }
  })
}

const ReviewedPresentationSchema = Schema.Struct({
  place: Schema.optional(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.String,
      computer: Schema.Struct({ owner: Schema.String }),
      commandNetwork: Schema.optional(Schema.String),
    }),
  ),
  presentation: Schema.optional(
    Schema.Struct({
      title: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
    }),
  ),
  patterns: Schema.optional(Schema.Array(Schema.String)),
})

const decodeReviewedPresentation = Schema.decodeUnknownOption(
  ReviewedPresentationSchema,
)

const decodeJsonPattern = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function patternText(pattern: string) {
  const parsed = decodeJsonPattern(pattern)
  return Option.isSome(parsed) && !Predicate.isString(parsed.value)
    ? JSON.stringify(parsed.value, null, 2)
    : pattern
}

export function reviewedActionText(input: {
  readonly kind: string
  readonly payload: GatewayRecord
  readonly askedBy: string
}) {
  const shown = Option.getOrUndefined(decodeReviewedPresentation(input.payload))
  const title = shown?.presentation?.title?.trim() || `A ${input.kind} request`
  const message = shown?.presentation?.message?.trim()
  const place = shown?.place
  return [
    message ? `${title}: ${message}` : title,
    ...(shown?.patterns ?? [])
      .filter((pattern) => message === undefined || !message.includes(pattern))
      .map(patternText),
    ...(place === undefined
      ? []
      : [
          [
            `Runs in ${place.name}.`,
            place.kind,
            place.computer.owner,
            ...(place.commandNetwork === undefined
              ? []
              : [place.commandNetwork]),
          ].join(" "),
        ]),
    `Asked by ${input.askedBy}`,
  ].join("\n\n")
}
