import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  QUESTION_ASK_PAYLOAD_KEY,
  QUESTION_PAYLOAD_KEY,
  type Question,
  type QuestionAsk,
  questionChoiceOptions,
} from "@outer/gate/contracts/question"
import type { OuterInteractionRepositoryApi } from "#outer/runtime/interaction-repository"
import {
  type CommunicationAuthorship,
  type CommunicationCorrelation,
  type EmissionAdmissionRefusal,
  EmissionAdmissionRefusalSchema,
  type EmissionContract,
  type RequestInputOperation,
  RequestInputOperationSchema,
  validateRequestInputOperation,
} from "@outer/gate/contracts/emission"
import type { EvidenceRecord } from "@outer/gate/contracts/evidence"
import type { Attempt } from "@outer/gate/contracts/invocation"
import type { TaskEvidenceRef, TaskRecord } from "@outer/gate/contracts/task"
import { Option, Effect, Context as EffectContext, Layer, Schema } from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { durableIdentityDigest } from "#outer/crypto/hash"
import type { TaskEvidenceReads } from "#outer/task/outputs/task-evidence"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import type { TaskInteractionServiceApi } from "#outer/task/ingress/interaction-delivery"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { communicationRequesterPersonId } from "#outer/task/emission/communication-requester"
import { REQUEST_INPUT_ADMISSION_SCHEMA_VERSION } from "#outer/task/ingress/interaction-delivery"
import * as Crypto from "@outer/utils/crypto"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

const EmissionContentReviewSchema = Schema.Struct({
  verb: Schema.Literal("request_input"),
  authorship: Schema.Struct({
    taskId: NonEmptyString,
    attemptId: NonEmptyString,
    ordinal: PositiveInteger,
  }),
  correlation: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("turn"),
      taskId: NonEmptyString,
      turnId: NonEmptyString,
    }),
    Schema.Struct({
      kind: Schema.Literal("task"),
      taskId: NonEmptyString,
    }),
  ]),
  summary: NonEmptyString,
  body: Schema.optional(NonEmptyString),
  authoredPayload: Schema.Unknown,
})
type EmissionContentReview = Schema.Schema.Type<
  typeof EmissionContentReviewSchema
>

type EmissionContentGateServiceApi = {
  readonly review: (
    input: EmissionContentReview,
  ) => Effect.Effect<void, EmissionAdmissionRefusal>
}

export class EmissionDisclosureGateService extends EffectContext.Service<
  EmissionDisclosureGateService,
  EmissionContentGateServiceApi
>()("@outer/distro/EmissionDisclosureGateService") {}

export class EmissionOutboundContentGateService extends EffectContext.Service<
  EmissionOutboundContentGateService,
  EmissionContentGateServiceApi
>()("@outer/distro/EmissionOutboundContentGateService") {}

type CanonicalAttemptRef = Pick<
  Attempt,
  "attemptId" | "evidenceRefs" | "execution" | "taskId"
>
type CanonicalTaskPolicyContext = Pick<
  TaskRecord,
  "authority" | "identity" | "origin" | "taskId" | "rootRef"
>

function contentGateRefusal(
  code: "disclosure_refused" | "outbound_policy_refused",
  message: string,
) {
  return Schema.decodeUnknownSync(EmissionAdmissionRefusalSchema)({
    code,
    message,
  })
}

function reviewedText(input: EmissionContentReview) {
  return input.body ? `${input.summary}\n${input.body}` : input.summary
}

function recordValue(
  value: unknown,
): Schema.Schema.Type<typeof GatewayRecordSchema> {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({}),
  )
}

function canonicalPolicyContext(input: EmissionContentReview) {
  const payload = recordValue(input.authoredPayload)
  return payload.kind === "canonical_communication" ? payload : undefined
}

/** Production baseline: every authored byte is inspected before admission. */
export const emissionDisclosureGateLayer = Layer.succeed(
  EmissionDisclosureGateService,
  EmissionDisclosureGateService.of({
    review: (input) =>
      reviewedText(input).includes("\u0000")
        ? Effect.fail(
            contentGateRefusal(
              "disclosure_refused",
              "Communication content contains a forbidden NUL byte.",
            ),
          )
        : (() => {
            const context = canonicalPolicyContext(input)
            if (!context) return Effect.void
            const evidence = Array.isArray(context.evidence)
              ? context.evidence.map(recordValue)
              : []
            const requesterIsOwner =
              context.kind === "canonical_communication" &&
              context.requesterPersonId === context.ownerPersonId
            return !requesterIsOwner &&
              evidence.some((record) => record.visibility !== "shared")
              ? Effect.fail(
                  contentGateRefusal(
                    "disclosure_refused",
                    "Non-owner communication is refused while its complete admitted Evidence frontier contains non-shared material.",
                  ),
                )
              : Effect.void
          })(),
  }),
)

const MAX_ADMITTED_COMMUNICATION_BYTES = 256 * 1024

export const emissionOutboundContentGateLayer = Layer.succeed(
  EmissionOutboundContentGateService,
  EmissionOutboundContentGateService.of({
    review: (input) =>
      new TextEncoder().encode(reviewedText(input)).byteLength >
      MAX_ADMITTED_COMMUNICATION_BYTES
        ? Effect.fail(
            contentGateRefusal(
              "outbound_policy_refused",
              `Communication content exceeds ${MAX_ADMITTED_COMMUNICATION_BYTES} bytes.`,
            ),
          )
        : (() => {
            const context = canonicalPolicyContext(input)
            if (!context) return Effect.void
            if (
              context.kind === "canonical_communication" &&
              context.requesterPersonId === context.ownerPersonId
            ) {
              return Effect.void
            }
            return Effect.fail(
              contentGateRefusal(
                "outbound_policy_refused",
                "Communication to a non-owner requires an explicit canonical destination and exact message_human grant.",
              ),
            )
          })(),
  }),
)

export type TaskEmissionKernelAdmissionServiceApi = {
  readonly admitRequestInput: (input: {
    readonly contract: EmissionContract
    readonly operation: RequestInputOperation
  }) => Effect.Effect<RequestInputOperation, EmissionAdmissionRefusal>
  readonly reviewCanonicalRequestInput: (input: {
    readonly task: CanonicalTaskPolicyContext
    readonly attempt: CanonicalAttemptRef
    readonly operation: RequestInputOperation
    readonly evidence: ReadonlyArray<EvidenceRecord>
  }) => Effect.Effect<
    {
      readonly policyRevisionRefs: ReadonlyArray<string>
      readonly decisionRefs: ReadonlyArray<string>
    },
    EmissionAdmissionRefusal
  >
}

export class TaskEmissionKernelAdmissionService extends EffectContext.Service<
  TaskEmissionKernelAdmissionService,
  TaskEmissionKernelAdmissionServiceApi
>()("@outer/distro/TaskEmissionKernelAdmissionService") {}

function requestInputReview(
  operation: RequestInputOperation,
): EmissionContentReview {
  return {
    verb: operation.verb,
    authorship: operation.authorship,
    correlation: operation.correlation,
    summary: operation.question.prompt,
    ...(operation.question.title ? { body: operation.question.title } : {}),
    authoredPayload: operation,
  }
}

export const taskEmissionKernelAdmissionLayer = Layer.effect(
  TaskEmissionKernelAdmissionService,
  Effect.gen(function* () {
    const disclosure = yield* EmissionDisclosureGateService
    const outbound = yield* EmissionOutboundContentGateService
    const crypto = yield* Crypto.Crypto
    const requesterContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof communicationRequesterPersonId>>
      >()
    const requesterFor = (
      task: Parameters<typeof communicationRequesterPersonId>[0],
    ) =>
      communicationRequesterPersonId(task).pipe(
        Effect.provide(requesterContext),
        Effect.mapError(() =>
          contentGateRefusal(
            "disclosure_refused",
            "The conversation's admitted requester is unavailable.",
          ),
        ),
      )
    const review = (input: EmissionContentReview) =>
      Effect.gen(function* () {
        yield* disclosure.review(input)
        yield* outbound.review(input)
      })
    return TaskEmissionKernelAdmissionService.of({
      admitRequestInput: (input) =>
        Effect.gen(function* () {
          const operation = yield* validateRequestInputOperation(input)
          yield* review(requestInputReview(operation))
          return operation
        }),
      reviewCanonicalRequestInput: (input) =>
        Effect.gen(function* () {
          if (
            input.operation.authorship.taskId !== input.task.taskId ||
            input.operation.authorship.attemptId !== input.attempt.attemptId
          ) {
            return yield* Effect.fail(
              contentGateRefusal(
                "disclosure_refused",
                "Input-request review is not bound to the canonical Task Attempt.",
              ),
            )
          }
          const canonicalPayload = {
            kind: "canonical_communication",
            taskId: input.task.taskId,
            ownerPersonId: input.task.identity.personId,
            requesterPersonId: yield* requesterFor(input.task),
            origin: input.task.origin,
            grants: input.task.authority.grants,
            evidence: input.evidence.map((record) => ({
              evidenceId: record.evidenceId,
              taskId: record.taskId,
              kind: record.kind,
              visibility: record.visibility,
              summary: record.summary,
            })),
            operation: input.operation,
          }
          const review: EmissionContentReview = {
            ...requestInputReview(input.operation),
            authoredPayload: canonicalPayload,
          }
          yield* disclosure.review(review)
          yield* outbound.review(review)
          const fingerprint = yield* durableIdentityDigest(
            "outer.emission.input-request-decision.v1",
            [canonicalJson(canonicalPayload)],
          ).pipe(
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.mapError(() =>
              contentGateRefusal(
                "outbound_policy_refused",
                "The input request's policy decision could not be fingerprinted.",
              ),
            ),
          )
          return {
            policyRevisionRefs: [
              "policy:emission-disclosure.v1",
              "policy:emission-outbound-content.v1",
            ],
            decisionRefs: [`emission-policy-decision:sha256:${fingerprint}`],
          }
        }),
    })
  }),
)

function sourceEmissionAuthority(input: {
  readonly invocation: TaskPublishedToolInvocationInput
  readonly ordinal: number
}): Effect.Effect<
  {
    readonly authorship: CommunicationAuthorship
    readonly contract: EmissionContract
    readonly sourceAttempt: NonNullable<
      TaskPublishedToolInvocationInput["sourceAttempt"]
    >
  },
  Error
> {
  const expectedSourceAttemptId = input.invocation.caller.sourceAttemptId
  const sourceAttempt = input.invocation.sourceAttempt
  if (
    !sourceAttempt ||
    sourceAttempt.execution.attemptRef.attemptId !== expectedSourceAttemptId ||
    sourceAttempt.taskId !== input.invocation.task.taskId
  ) {
    return Effect.fail(
      new Error(
        `Emission source Attempt ${expectedSourceAttemptId} does not match the callable's host-resolved source.`,
      ),
    )
  }
  const contract = input.invocation.sourceEmissionContract
  if (!contract) {
    return Effect.fail(
      new Error(
        `Emission source Attempt ${expectedSourceAttemptId} has no host-resolved committed emission contract.`,
      ),
    )
  }
  if (
    contract.mode === "none" ||
    !contract.allowedVerbs.includes("request_input")
  ) {
    return Effect.fail(
      new Error(
        `A question to a person is outside Attempt ${expectedSourceAttemptId}'s committed emission contract.`,
      ),
    )
  }
  return Effect.succeed({
    contract,
    sourceAttempt,
    authorship: {
      taskId: input.invocation.task.taskId,
      attemptId: sourceAttempt.execution.attemptRef.attemptId,
      ordinal: input.ordinal,
    },
  })
}

function correlationFor(input: {
  readonly contract: EmissionContract
  readonly turnId?: string
  readonly taskId: string
}): Effect.Effect<CommunicationCorrelation, Error> {
  if (input.contract.correlationScope === "task") {
    return Effect.succeed({ kind: "task", taskId: input.taskId })
  }
  if (input.contract.correlationScope === "turn" && input.turnId) {
    return Effect.succeed({
      kind: "turn",
      taskId: input.taskId,
      turnId: input.turnId,
    })
  }
  return Effect.fail(
    new Error("The emission contract requires a turn correlation."),
  )
}

function provenanceFor(contract: EmissionContract) {
  if (!contract.adapter || contract.mode === "none") {
    throw new Error("A non-emitting contract has no emission adapter.")
  }
  return {
    authorship: "worker" as const,
    source: "explicit_port" as const,
    adapterId: contract.adapter.adapterId,
    adapterVersion: contract.adapter.version,
    sourceEvidenceRefs: [],
  }
}

function errorFromRefusal(refusal: EmissionAdmissionRefusal) {
  return new Error(`${refusal.code}: ${refusal.message}`)
}

export type TaskQuestionDependencies = {
  readonly admission: TaskEmissionKernelAdmissionServiceApi
  readonly evidence: TaskEvidenceReads
  readonly interactions: TaskInteractionServiceApi
  readonly records: Pick<OuterInteractionRepositoryApi, "findInteraction">
  readonly accountHeld: (personId: string) => Effect.Effect<boolean>
}

export type AskedQuestion = {
  readonly interactionId: string
  readonly requestTaskId: string
  readonly replayed: boolean
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
}

export function askQuestion(
  input: TaskQuestionDependencies,
  invocation: TaskPublishedToolInvocationInput,
  asked: {
    readonly question: Question
    readonly ask: QuestionAsk
    readonly key: string
    readonly turnId: string | undefined
    readonly commitWithRequest?: (
      requestTaskId: string,
    ) => Effect.Effect<void, Error>
  },
): Effect.Effect<AskedQuestion, Error, Crypto.Crypto> {
  return Effect.gen(function* () {
    const source = yield* sourceEmissionAuthority({ invocation, ordinal: 1 })
    const { authorship, contract, sourceAttempt } = source
    const requestDigest = yield* durableIdentityDigest(
      "outer.task.question.v1",
      [
        canonicalJson({
          taskId: authorship.taskId,
          attemptId: authorship.attemptId,
          key: asked.key,
        }),
      ],
    )
    const requestId = `interaction:${requestDigest}`
    const existing = yield* input.records.findInteraction({ requestId })
    if (existing !== null)
      return {
        interactionId: existing.id,
        requestTaskId: existing.requestTaskId,
        replayed: true,
        evidenceRefs: [],
      }
    const correlation = yield* correlationFor({
      contract,
      taskId: authorship.taskId,
      ...(asked.turnId === undefined ? {} : { turnId: asked.turnId }),
    })
    const operation = yield* Schema.decodeUnknownEffect(
      RequestInputOperationSchema,
    )({
      verb: "request_input",
      addressee: {
        kind: "person",
        principals: [personRef(invocation.task.identity.personId)],
      },
      requestId,
      authorship,
      correlation,
      provenance: provenanceFor(contract),
      question: asked.question,
      settlement: { kind: "dependency_wait" },
    })
    const reviewed = yield* input.admission
      .admitRequestInput({ contract, operation })
      .pipe(Effect.mapError(errorFromRefusal))
    const canonicalEvidence = yield* input.evidence.listEvidenceForTask(
      invocation.task.taskId,
    )
    const policyDecision = yield* input.admission
      .reviewCanonicalRequestInput({
        task: invocation.task,
        attempt: {
          ...sourceAttempt,
          attemptId: sourceAttempt.execution.attemptRef.attemptId,
        },
        operation: reviewed,
        evidence: canonicalEvidence,
      })
      .pipe(Effect.mapError(errorFromRefusal))
    yield* Effect.logInfo(
      `Canonical communication policy admitted ${reviewed.requestId}.`,
    ).pipe(
      Effect.annotateLogs({
        code: "emission_policy_admission",
        taskId: invocation.task.taskId,
        attemptId: authorship.attemptId,
        requestId: reviewed.requestId,
        verb: reviewed.verb,
        policyRevisionRefs: policyDecision.policyRevisionRefs,
        decisionRefs: policyDecision.decisionRefs,
      }),
    )
    const createdAt = new Date().toISOString()
    const commitWithRequest = asked.commitWithRequest
    const interaction = yield* input.interactions.request({
      interaction: {
        personId: invocation.task.identity.personId,
        id: reviewed.requestId,
        kind: "request_input",
        status: "pending",
        payload: {
          scope: {
            taskId: authorship.taskId,
            attemptId: authorship.attemptId,
          },
          presentation: {
            ...(reviewed.question.title
              ? { title: reviewed.question.title }
              : {}),
            message: reviewed.question.prompt,
            options: questionChoiceOptions(reviewed.question).map((option) => ({
              id: option.id,
              label: option.label,
              ...(option.description
                ? { description: option.description }
                : {}),
            })),
          },
          [QUESTION_PAYLOAD_KEY]: reviewed.question,
          [QUESTION_ASK_PAYLOAD_KEY]: asked.ask,
          wait: true,
          emission: {
            schemaVersion: REQUEST_INPUT_ADMISSION_SCHEMA_VERSION,
            operation: reviewed,
            defaultReplyBinding: "disabled",
          },
        },
        response: null,
        createdAt,
        updatedAt: createdAt,
      },
      requester: "task.emission.request_input",
      ...(commitWithRequest === undefined
        ? {}
        : {
            commitWithRequest: (request) =>
              commitWithRequest(request.requestTaskId),
          }),
    })
    return {
      interactionId: interaction.id,
      requestTaskId: interaction.requestTaskId,
      replayed: false,
      evidenceRefs: [],
    }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof Error ? error : new Error(messageFromUnknown(error)),
    ),
  )
}
