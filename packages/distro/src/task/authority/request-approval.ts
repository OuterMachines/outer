import { Option, Predicate, Schema } from "effect"

const ApprovalOptionSchema = Schema.Literals([
  "approve",
  "approve_task",
  "approve_remember",
])

const choiceFields = ["optionId", "decision", "action"] as const

export function requestAnswerChoices(response: unknown) {
  return choiceFields.filter((field) => Predicate.hasProperty(response, field))
}

export function skipCarriesAChoice(response: unknown) {
  return (
    Predicate.hasProperty(response, "outcome") &&
    (response.outcome !== "skipped" ||
      requestAnswerChoices(response).length > 0)
  )
}

function approvalOption(response: unknown) {
  if (
    !Predicate.isObject(response) ||
    Predicate.hasProperty(response, "outcome") ||
    requestAnswerChoices(response).length !== 1 ||
    !Predicate.hasProperty(response, "optionId")
  )
    return Option.none()
  return Schema.decodeUnknownOption(ApprovalOptionSchema)(response.optionId)
}

export function answerApproves(response: unknown) {
  return (
    Predicate.isObject(response) &&
    Option.contains(approvalOption(response), "approve")
  )
}

const ChosenOptionSchema = Schema.Struct({ optionId: Schema.String })
const OptionResolutionsSchema = Schema.Struct({
  optionResolution: Schema.Record(Schema.String, Schema.Unknown),
})
const RejectingOutcomeSchema = Schema.Struct({
  outcome: Schema.Literal("reject"),
})

export function answerRejects(input: {
  readonly payload: unknown
  readonly response: unknown
}) {
  const chosen = Schema.decodeUnknownOption(ChosenOptionSchema)(input.response)
  const resolutions = Schema.decodeUnknownOption(OptionResolutionsSchema)(
    input.payload,
  )
  if (Option.isNone(chosen) || Option.isNone(resolutions)) return false
  return Option.isSome(
    Schema.decodeUnknownOption(RejectingOutcomeSchema)(
      resolutions.value.optionResolution[chosen.value.optionId],
    ),
  )
}
