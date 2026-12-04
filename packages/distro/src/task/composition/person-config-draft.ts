import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  type ConfigDraft,
  type ConfigDraftSubmitted,
  type ConfigDraftValues,
  configDraftAppliedByGateway,
} from "@outer/gate/contracts/config-draft"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type QuestionConfigField,
  questionOfPayload,
} from "@outer/gate/contracts/question"
import { Data, Effect, Predicate, Result, type Types } from "effect"
import { readInteractionToAnswer } from "#outer/runtime/interaction-read-authority"
import type { ConfigDraftNotSubmitted } from "#outer/task/composition/config-draft-submit"
import { submitConfigDraft } from "#outer/task/composition/config-draft-submit-layer"
import { waitingOutSeatMove } from "#outer/task/composition/seat-move-wait"

export class PersonConfigDraftRefused extends Data.TaggedError(
  "PersonConfigDraftRefused",
)<{
  readonly code:
    | "ask_not_found"
    | "ask_closed"
    | "config_draft_missing"
    | "config_draft_applied_by_app"
    | "config_draft_not_permitted"
    | ConfigDraftNotSubmitted["code"]
  readonly message: string
}> {}

type PersonConfigDraftSubmission = {
  readonly personId: string
  readonly interactionRequestId: string
  readonly target?: string | undefined
  readonly values: ConfigDraftValues
  readonly images?: Readonly<Record<string, string>> | undefined
  readonly unshownImages?: ReadonlyArray<string> | undefined
  readonly allowPasswords?: true | undefined
}

export type PersonConfigDraftAsk = {
  readonly spaceId: string
  readonly draft: ConfigDraft
}

const refuse = (code: PersonConfigDraftRefused["code"], message: string) =>
  Effect.fail(new PersonConfigDraftRefused({ code, message }))

const unansweredReason = (cause: unknown) =>
  Predicate.hasProperty(cause, "message") &&
  Predicate.isString(cause.message) &&
  cause.message.trim() !== ""
    ? cause.message
    : "The card could not be answered."

export function submitPersonConfigDraft<E1, R1, A2, E2, R2>(
  input: PersonConfigDraftSubmission,
  steps: {
    readonly mayApply: (
      ask: PersonConfigDraftAsk,
    ) => Effect.Effect<void, E1 | PersonConfigDraftRefused, R1>
    readonly answer: (response: GatewayRecord) => Effect.Effect<A2, E2, R2>
  },
) {
  return Effect.gen(function* () {
    const answerable = yield* readInteractionToAnswer({
      viewer: personRef(input.personId),
      requestId: input.interactionRequestId,
    }).pipe(
      Effect.catchTag("InteractionAddressingRefusal", () =>
        Effect.succeed(null),
      ),
    )
    if (answerable === null)
      return yield* refuse(
        "ask_not_found",
        "No drafted change of yours has that id, so nothing was changed.",
      )
    const { interaction } = answerable
    if (interaction.status !== "pending")
      return yield* refuse(
        "ask_closed",
        "That drafted change was already answered or closed, so nothing was changed.",
      )
    const field = questionOfPayload(interaction.payload)?.fields.find(
      (candidate): candidate is QuestionConfigField =>
        candidate.kind === "config",
    )
    if (field === undefined)
      return yield* refuse(
        "config_draft_missing",
        "That card has no drafted change, so nothing was changed.",
      )
    if (!configDraftAppliedByGateway(field.draft))
      return yield* refuse(
        "config_draft_applied_by_app",
        "This drafted change is made in the Outer app on the person's device, so nothing was changed.",
      )
    yield* steps.mayApply({ spaceId: interaction.spaceId, draft: field.draft })
    const applied = yield* submitConfigDraft({
      personId: input.personId,
      spaceId: interaction.spaceId,
      field,
      changes: input.values,
      form: {
        target: input.target,
        images: input.images ?? {},
        unshownImages: input.unshownImages ?? [],
        allowPasswords: input.allowPasswords === true,
      },
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PersonConfigDraftRefused({
            code: cause.code,
            message: cause.message,
          }),
      ),
    )
    const submitted: Types.Mutable<ConfigDraftSubmitted> = {
      outcome: applied.outcome,
      answered: false,
    }
    if (applied.needsSetup.length > 0) submitted.needsSetup = applied.needsSetup
    if (applied.deletedSpaceId === interaction.spaceId) {
      submitted.askingSpaceDeleted = true
      return submitted
    }
    const answered = yield* Effect.result(
      waitingOutSeatMove(
        interaction.spaceId,
        steps.answer({ values: { [field.id]: applied.outcome } }),
      ),
    )
    if (Result.isSuccess(answered)) submitted.answered = true
    else submitted.unanswered = unansweredReason(answered.failure)
    return submitted
  })
}
