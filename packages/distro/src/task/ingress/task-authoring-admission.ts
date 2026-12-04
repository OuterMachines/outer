import {
  AdmissionReceiptSchema,
  AuthoringAddressSchema,
  SPACE_THREAD_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-thread"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import {
  TaskEvidenceRefSchema,
  TaskTurnIdSchema,
} from "@outer/gate/contracts/task"
import { Data, Effect, Schema } from "effect"
import {
  ConversationReader,
  journalEntryEvidenceRef,
} from "#outer/conversation/conversation-reader"
import { sha256Hex } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import {
  AdmissionReceiptRepository,
  planAdmissionReceipt,
} from "#outer/task/ingress/admission-receipts"

const AuthoredTurnFields = {
  ingressId: Schema.NonEmptyString,
  idempotencyKey: Schema.NonEmptyString,
  viewer: OwnerPrincipalRefSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  turnId: TaskTurnIdSchema,
  originEvidenceRef: TaskEvidenceRefSchema,
  admittedAt: Schema.String,
} as const

function originEvidenceIssue(input: {
  readonly originEvidenceRef: { readonly taskId: string }
  readonly taskRef: { readonly taskId: string }
}) {
  return input.originEvidenceRef.taskId === input.taskRef.taskId
    ? undefined
    : "Accepted root Task authoring must retain the admitted Task's origin Evidence."
}

const AcceptedTurnAuthoringSchema = Schema.Struct(AuthoredTurnFields).check(
  Schema.makeFilter(originEvidenceIssue),
)

const AcceptedTaskAuthoringAdmissionSchema = Schema.Struct({
  ...AuthoredTurnFields,
  space: SpaceRefSchema,
}).check(Schema.makeFilter(originEvidenceIssue))

type AcceptedTurnAuthoring = Schema.Schema.Type<
  typeof AcceptedTurnAuthoringSchema
>

function authoringIdentity(
  input: Pick<AcceptedTurnAuthoring, "viewer" | "ingressId" | "idempotencyKey">,
) {
  return sha256Hex([
    canonicalJson({
      viewer: input.viewer,
      ingressId: input.ingressId,
      idempotencyKey: input.idempotencyKey,
    }),
  ])
}

function turnAuthoringIdentity(input: AcceptedTurnAuthoring) {
  return sha256Hex([
    canonicalJson({
      viewer: input.viewer,
      ingressId: input.ingressId,
      idempotencyKey: input.idempotencyKey,
      taskRef: input.taskRef,
    }),
  ])
}

function authoringAddressOf(input: AcceptedTurnAuthoring, identity: string) {
  return {
    schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
    addressRef: {
      kind: "authoring_address" as const,
      authoringAddressId: `task-authoring:${identity}`,
    },
    viewer: input.viewer,
    sourceScope: { kind: "root" as const, rootRef: input.rootRef },
    rootRef: input.rootRef,
    taskRef: input.taskRef,
    turnId: input.turnId,
    commissionEvidenceRefs: [input.originEvidenceRef],
    returnPolicy: "reply_to_authoring_address" as const,
    createdAt: input.admittedAt,
  }
}

function acceptedTurnAuthoringAddress(candidate: unknown) {
  return Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(
      AcceptedTurnAuthoringSchema,
    )(candidate, { onExcessProperty: "error" })
    return yield* Schema.decodeUnknownEffect(AuthoringAddressSchema)(
      authoringAddressOf(input, yield* turnAuthoringIdentity(input)),
    )
  })
}

export class TurnAuthorNotRecorded extends Data.TaggedError(
  "TurnAuthorNotRecorded",
)<{
  readonly taskId: string
  readonly message: string
  readonly cause?: unknown
}> {}

export function recordTurnAuthorOnRoot(input: {
  readonly task: {
    readonly taskId: string
    readonly rootRef: { readonly taskId: string }
  }
  readonly commandKey: string
  readonly submissionKey: string
  readonly author: AcceptedTurnAuthoring["viewer"]
}) {
  const taskId = input.task.taskId
  if (input.task.rootRef.taskId !== taskId) return Effect.void
  return taskSteeringTurnId({ taskId, commandKey: input.commandKey }).pipe(
    Effect.mapError(
      (cause) =>
        new TurnAuthorNotRecorded({
          taskId,
          message: `Root Task ${taskId} did not record the message's author.`,
          cause,
        }),
    ),
    Effect.flatMap((turnId) =>
      recordTurnAuthor({
        task: input.task,
        turnId,
        submissionKey: input.submissionKey,
        author: input.author,
      }),
    ),
  )
}

export function recordTurnAuthor(input: {
  readonly task: {
    readonly taskId: string
    readonly rootRef: { readonly taskId: string }
  }
  readonly turnId: string
  readonly submissionKey: string
  readonly author: AcceptedTurnAuthoring["viewer"]
}) {
  const taskId = input.task.taskId
  const rootId = input.task.rootRef.taskId
  const turnId = input.turnId
  return Effect.gen(function* () {
    const recorded = yield* (yield* ConversationReader).turn({ taskId, turnId })
    if (recorded?.turn == null)
      return yield* new TurnAuthorNotRecorded({
        taskId,
        message: `The message is not on Task ${taskId}'s conversation, so its author is not recorded.`,
      })
    return yield* (yield* AdmissionReceiptRepository).stageAuthoringAddress(
      yield* acceptedTurnAuthoringAddress({
        ingressId: input.submissionKey,
        idempotencyKey: input.submissionKey,
        viewer: input.author,
        rootRef: { kind: "task", taskId: rootId },
        taskRef: { kind: "task", taskId },
        turnId,
        originEvidenceRef: journalEntryEvidenceRef({
          taskId,
          entryId: recorded.entry.entryId,
        }),
        admittedAt: recorded.turn.appendedAt,
      }),
    )
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TurnAuthorNotRecorded
        ? cause
        : new TurnAuthorNotRecorded({
            taskId,
            message: `Task ${taskId} did not record the message's author.`,
            cause,
          }),
    ),
  )
}

export function planAcceptedTaskAuthoringAdmission(candidate: unknown) {
  return Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(
      AcceptedTaskAuthoringAdmissionSchema,
    )(candidate, { onExcessProperty: "error" })
    const identity = yield* authoringIdentity(input)
    const sourceScope = {
      kind: "root" as const,
      rootRef: input.rootRef,
    }
    const receiptBase = {
      schemaVersion: SPACE_THREAD_SCHEMA_VERSION,
      receiptRef: {
        kind: "admission_receipt" as const,
        receiptId: `task-authoring-admission:${identity}`,
      },
      ingressId: input.ingressId,
      idempotencyKey: `task-authoring:${identity}`,
      sourceScope,
      lineage: { kind: "original" as const },
      outcome: {
        kind: "task_continuation" as const,
        placementBasis: {
          kind: "addressed" as const,
          space: input.space,
        },
        boundaryRefs: {
          attemptRefs: [],
          disclosureRefs: [],
        },
        deliveryPolicy: { kind: "immediate" as const },
        authoringAddress: authoringAddressOf(input, identity),
        rootRef: input.rootRef,
        taskDisposition: {
          kind: "created_related" as const,
          taskRef: input.taskRef,
        },
      },
      decidedAt: input.admittedAt,
    }
    const receipt = yield* Schema.decodeUnknownEffect(AdmissionReceiptSchema)({
      ...receiptBase,
      semanticFingerprint: `sha256:${yield* sha256Hex([canonicalJson(receiptBase)])}`,
    })
    return yield* planAdmissionReceipt(receipt)
  })
}
