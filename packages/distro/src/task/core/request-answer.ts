import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  PASSWORD_REQUEST_PAYLOAD_KEY,
  PasswordRequestAnswerSchema,
  PasswordRequestSchema,
} from "@outer/gate/contracts/passwords"
import {
  type Question,
  type QuestionAnswerValues,
  questionFileFieldIds,
  questionOfPayload,
  questionValuesIssue,
  questionValuesOfResponse,
} from "@outer/gate/contracts/question"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Predicate, Schema } from "effect"
import {
  subtreeDelegationAnswerFromResponse,
  subtreeDelegationProposalFromInteraction,
} from "#outer/spaces/subtree/delegation-approval"
import {
  requestAnswerChoices,
  skipCarriesAChoice,
} from "#outer/task/authority/request-approval"

export class RequestAnswerRefused extends Data.TaggedError(
  "RequestAnswerRefused",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class PersonReadableAnswerRefusal extends RequestAnswerRefused {}

export function personReadableRefusalOf(cause: unknown) {
  let current: unknown = cause
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current instanceof PersonReadableAnswerRefusal) return current.message
    current = current.cause
  }
  return undefined
}

const OptionEntrySchema = Schema.Union([
  Schema.NonEmptyString,
  Schema.Struct({ id: Schema.NonEmptyString }),
])
const OfferedOptionsSchema = Schema.Struct({
  presentation: Schema.optional(
    Schema.Struct({ options: Schema.optional(Schema.Array(Schema.Unknown)) }),
  ),
  allowedOptions: Schema.optional(Schema.Array(Schema.Unknown)),
  optionResolution: Schema.optional(
    Schema.Record(Schema.String, Schema.Unknown),
  ),
})

export function offeredOptionIds(payload: GatewayRecord): ReadonlySet<string> {
  const offered = Schema.decodeUnknownOption(OfferedOptionsSchema)(payload)
  if (Option.isNone(offered)) return new Set()
  return new Set(
    [
      ...(offered.value.presentation?.options ?? []),
      ...(offered.value.allowedOptions ?? []),
      ...Object.keys(offered.value.optionResolution ?? {}),
    ].flatMap((option) =>
      Option.match(Schema.decodeUnknownOption(OptionEntrySchema)(option), {
        onNone: () => [],
        onSome: (entry) => [typeof entry === "string" ? entry : entry.id],
      }),
    ),
  )
}

export function isPasswordRequestPayload(payload: GatewayRecord) {
  return payload[PASSWORD_REQUEST_PAYLOAD_KEY] !== undefined
}

const PasswordRequestSkipSchema = Schema.Struct({
  outcome: Schema.Literal("skipped"),
  requestId: Schema.optional(Schema.String),
})

export function isPasswordRequestSkip(response: GatewayRecord) {
  return Option.isSome(
    Schema.decodeUnknownOption(PasswordRequestSkipSchema)(response, {
      onExcessProperty: "error",
    }),
  )
}

function validatePasswordAnswer(input: {
  readonly payload: GatewayRecord
  readonly response: GatewayRecord
}) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(PasswordRequestSchema)(
      input.payload[PASSWORD_REQUEST_PAYLOAD_KEY],
      { onExcessProperty: "error" },
    )
    if (isPasswordRequestSkip(input.response)) return yield* Effect.void
    const answer = yield* Schema.decodeUnknownEffect(
      PasswordRequestAnswerSchema,
    )(input.response, { onExcessProperty: "error" })
    if (
      !request.holders.includes(answer.holder) ||
      (request.username !== null && request.username !== answer.username)
    )
      return yield* Effect.fail(new Error("mismatch"))
    return yield* Effect.void
  }).pipe(
    Effect.mapError(
      () =>
        new RequestAnswerRefused({
          message:
            "A password request's answer says only where the password was saved and for which username.",
        }),
    ),
  )
}

const NativeAnswerSchema = Schema.Struct({
  decision: Schema.Literals(["submit", "decline", "cancel"]),
  values: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  content: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

function valuesFromContent(
  question: Question,
  content: QuestionAnswerValues,
): QuestionAnswerValues {
  return Object.fromEntries(
    Object.entries(content).map(([id, value]) => {
      const field = question.fields.find((candidate) => candidate.id === id)
      const scalar =
        Predicate.isBoolean(value) || Predicate.isNumber(value)
          ? String(value)
          : value
      return [
        id,
        field?.kind === "choice" && Predicate.isString(scalar)
          ? [scalar]
          : scalar,
      ]
    }),
  )
}

export function nativeAnswerValues(input: {
  readonly question: Question
  readonly response: GatewayRecord
}): QuestionAnswerValues | undefined {
  const answer = Schema.decodeUnknownOption(NativeAnswerSchema)(input.response)
  if (Option.isNone(answer) || answer.value.decision !== "submit")
    return undefined
  return (
    answer.value.values ??
    valuesFromContent(input.question, answer.value.content ?? {})
  )
}

function questionAnswerIssue(input: {
  readonly question: Question
  readonly response: GatewayRecord
  readonly native: boolean
}) {
  if (input.native) {
    const answer = Schema.decodeUnknownOption(NativeAnswerSchema)(
      input.response,
    )
    if (Option.isNone(answer))
      return "The answer submits, declines or cancels the question."
    return answer.value.decision === "submit"
      ? questionValuesIssue(
          input.question,
          nativeAnswerValues(input) ?? {},
          false,
        )
      : undefined
  }
  if (input.response.outcome === "skipped") return undefined
  const answered = questionValuesOfResponse(input.question, input.response)
  return answered.kind === "refused"
    ? answered.issue
    : questionValuesIssue(input.question, answered.values, true)
}

export function questionAnswerResponse(input: {
  readonly payload: GatewayRecord
  readonly response: GatewayRecord
}): GatewayRecord {
  const question = questionOfPayload(input.payload)
  if (
    question === undefined ||
    input.payload.nativeInput === true ||
    input.response.outcome === "skipped"
  )
    return input.response
  const answered = questionValuesOfResponse(question, input.response)
  return answered.kind === "refused"
    ? input.response
    : { ...input.response, values: answered.values }
}

const FileAnswerSchema = Schema.Array(
  Schema.Struct({
    sha256: Schema.String,
    uploadId: Schema.optional(Schema.String),
  }),
)

function answerIdentity(payload: GatewayRecord, response: GatewayRecord) {
  const question = questionOfPayload(payload)
  const stored = questionAnswerResponse({ payload, response })
  const values = Schema.decodeUnknownOption(
    Schema.Struct({ values: Schema.Record(Schema.String, Schema.Unknown) }),
  )(stored)
  if (question === undefined || Option.isNone(values)) return stored
  const files = new Set(questionFileFieldIds(question))
  return {
    ...stored,
    values: Object.fromEntries(
      Object.entries(values.value.values).map(([field, value]) => [
        field,
        files.has(field)
          ? Option.getOrElse(
              Schema.decodeUnknownOption(FileAnswerSchema)(value),
              () => value,
            )
          : value,
      ]),
    ),
  }
}

export function answerMatchesStored(input: {
  readonly payload: GatewayRecord
  readonly stored: GatewayRecord
  readonly sent: GatewayRecord
}) {
  return (
    canonicalJson(answerIdentity(input.payload, input.stored)) ===
    canonicalJson(answerIdentity(input.payload, input.sent))
  )
}

export function validateRequestAnswer(input: {
  readonly payload: GatewayRecord
  readonly response: GatewayRecord
}) {
  return Effect.gen(function* () {
    const refuse = (message: string) =>
      Effect.fail(new RequestAnswerRefused({ message }))
    if (isPasswordRequestPayload(input.payload))
      return yield* validatePasswordAnswer(input)
    if (requestAnswerChoices(input.response).length > 1)
      return yield* refuse("An answer names exactly one choice.")
    if (skipCarriesAChoice(input.response))
      return yield* refuse("A skip chooses nothing.")
    const question = questionOfPayload(input.payload)
    if (question !== undefined) {
      const issue = questionAnswerIssue({
        question,
        response: input.response,
        native: input.payload.nativeInput === true,
      })
      if (issue !== undefined) return yield* refuse(issue)
    }
    const request = { payload: input.payload }
    if (
      Option.isSome(subtreeDelegationProposalFromInteraction(request)) &&
      Option.isNone(subtreeDelegationAnswerFromResponse(input.response))
    )
      return yield* refuse(
        "This request is answered only with one of the answers it offers and nothing else.",
      )
    const optionId = input.response.optionId
    const offered = offeredOptionIds(input.payload)
    if (
      Predicate.isNotUndefined(optionId) &&
      offered.size > 0 &&
      !(Predicate.isString(optionId) && offered.has(optionId))
    )
      return yield* refuse(
        "The answer names an option this request does not offer.",
      )
    return yield* Effect.void
  })
}
