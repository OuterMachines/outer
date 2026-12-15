import { PeerProtocolRefused } from "#outer/fleet/peer-protocol"
import { AnswerAlreadyGiven } from "#outer/journal/person-answers"
import { personReadableRefusalOf } from "#outer/task/core/request-answer"
import type { GatewayRecordSchema } from "@outer/gate/contracts/common"
import {
  SPACE_THREAD_SCHEMA_VERSION,
  SpaceThreadAskAnswerSchema,
  type SpaceThreadAskAnswer,
  type SpaceThreadScope,
} from "@outer/gate/contracts/space-thread"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Data, Effect, Schema } from "effect"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import { SpaceThreadProjectionService } from "#outer/spaces/thread/space-thread-projector"
import { settlementThreadRowId } from "#outer/spaces/thread/keys"
import {
  submitInteractionReply,
  type SubmitInteractionReplyResult,
  type AwaitingInteractionReply,
} from "#outer/task/ingress/interaction-reply"

export class SpaceThreadAskAnswerError extends Data.TaggedError(
  "SpaceThreadAskAnswerError",
)<{
  readonly code:
    | "viewer_refused"
    | "ask_not_in_scope"
    | "reply_refused"
    | "projection_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type SpaceThreadAskAnswerInput = {
  readonly viewer: OwnerPrincipalRef
  readonly personId: string
  /** The Main, Space, or root Task tier the ask was answered from. */
  readonly scope: SpaceThreadScope
  readonly interactionRequestId: string
  readonly response: Schema.Schema.Type<typeof GatewayRecordSchema>
}

const decodeAnswer = Schema.decodeUnknownSync(SpaceThreadAskAnswerSchema, {
  onExcessProperty: "error",
})

function answerError(
  code: SpaceThreadAskAnswerError["code"],
  message: string,
  cause?: unknown,
) {
  return new SpaceThreadAskAnswerError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function answerFromReply(
  input: SpaceThreadAskAnswerInput,
  replied: SubmitInteractionReplyResult | AwaitingInteractionReply,
) {
  const address = {
    schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
    interactionRequestId: input.interactionRequestId,
    viewer: input.viewer,
    answeredFrom: input.scope,
    rootRef: { kind: "task", taskId: replied.rootId },
    taskRef: { kind: "task", taskId: replied.taskId },
  } as const
  const encoded =
    "awaiting" in replied
      ? { ...address, status: "awaiting" }
      : {
          ...address,
          status: "answered",
          responseEvidenceRef: replied.answerRef,
          wakeEvidenceRef: replied.wakeEvidenceRef,
          decisionEvidenceRef: replied.decisionEvidenceRef,
          replayed: replied.replayed,
          answeredAt: replied.interaction.updatedAt,
        }
  return Effect.try({
    try: (): SpaceThreadAskAnswer => decodeAnswer(encoded),
    catch: (cause) =>
      answerError(
        "reply_refused",
        "The recorded answer does not match the Gate contract.",
        cause,
      ),
  })
}

/**
 * Section 9.2: answering a child-root Task ask that renders at Main or a parent
 * Space invokes the child root Task's typed interaction command. The higher tier
 * authorizes only through its own viewer-fenced projection (the ask must
 * render there for this viewer, which the projector grants only to admitted
 * addressees with current standing) and the command re-authorizes against the
 * admitted addressee record. The answer is written exactly once in the child
 * Task; a replay returns the same record and writes nothing. The tier that
 * displayed the ask acquires no mutation authority over the child beyond it.
 */
export function answerSpaceThreadAsk(
  input: SpaceThreadAskAnswerInput,
  onCommitted?: (answer: SpaceThreadAskAnswer) => Effect.Effect<void, Error>,
) {
  return Effect.gen(function* () {
    if (input.viewer.kind !== "context_identity") {
      return yield* Effect.fail(
        answerError(
          "viewer_refused",
          "A person-addressed ask is answered by an admitted person principal.",
        ),
      )
    }
    const viewer = input.viewer
    const projection = yield* SpaceThreadProjectionService
    const snapshot = yield* projection
      .project({ viewer, scope: input.scope })
      .pipe(
        Effect.mapError((cause) =>
          cause.code === "unauthorized_scope" ||
          cause.code === "scope_unavailable"
            ? answerError(
                "ask_not_in_scope",
                "The ask does not render in this viewer's tier.",
                cause,
              )
            : answerError(
                "projection_failed",
                "The tier's thread projection failed.",
                cause,
              ),
        ),
      )
    const askRow = snapshot.rows.find(
      (row) =>
        row.classification === "ask" &&
        row.askLineage?.interactionRequestId === input.interactionRequestId,
    )
    // An already-answered ask no longer renders as an ask; its child Task row
    // still must be visible in this tier for the answer to be re-read here.
    // The addressed read is the addressee fence of record either way.
    const interaction = yield* readAddressedInteraction({
      viewer,
      requestId: input.interactionRequestId,
    }).pipe(
      Effect.mapError((cause) =>
        answerError(
          "ask_not_in_scope",
          "The ask is not addressed to this viewer or the viewer's standing lapsed.",
          cause,
        ),
      ),
    )
    if (!interaction) {
      return yield* Effect.fail(
        answerError("ask_not_in_scope", "The ask does not exist."),
      )
    }
    const taskRowVisible = snapshot.rows.some(
      (row) => row.rowId === settlementThreadRowId(interaction.taskId),
    )
    if (!askRow && !(interaction.status === "resolved" && taskRowVisible)) {
      return yield* Effect.fail(
        answerError(
          "ask_not_in_scope",
          "The ask does not render in this viewer's tier.",
        ),
      )
    }
    const replied = yield* submitInteractionReply({
      personId: input.personId,
      requestId: input.interactionRequestId,
      response: input.response,
      ...(onCommitted === undefined
        ? {}
        : {
            commitWithReply: (replied: SubmitInteractionReplyResult) =>
              answerFromReply(input, replied).pipe(Effect.flatMap(onCommitted)),
          }),
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof PeerProtocolRefused
          ? cause
          : answerError(
              "reply_refused",
              cause instanceof AnswerAlreadyGiven
                ? cause.message
                : (personReadableRefusalOf(cause) ??
                    "The answer was not taken."),
              cause,
            ),
      ),
    )
    return yield* answerFromReply(input, replied)
  })
}
