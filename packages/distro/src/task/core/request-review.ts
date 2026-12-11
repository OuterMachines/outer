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
import { Data, Effect, Option, Predicate, Schema } from "effect"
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

function withoutRepeatedPatterns(
  payload: Schema.JsonObject,
): Schema.JsonObject {
  const patterns = Schema.is(StringsSchema)(payload.patterns)
    ? payload.patterns
    : []
  if (patterns.length === 0) return payload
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
    Object.entries(payload)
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
        request: { kind: input.kind, payload },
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
