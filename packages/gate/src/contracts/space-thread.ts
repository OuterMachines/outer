import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  ConfigDraftGroupSchema,
  ConfigDraftImagesSchema,
  ConfigDraftOutcomeSchema,
  ConfigDraftPersonSubmissionFields,
  ConfigDraftSchema,
} from "@outer/gate/contracts/config-draft"
import { Cause, Data, Effect, Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  PersonalRootRefSchema,
  SpaceMountRefSchema,
  SpaceRefSchema,
} from "@outer/gate/contracts/space-refs"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { ComputerReadinessSchema } from "@outer/gate/contracts/computer-pairing"
import {
  DeferredTaskSummarySchema,
  TaskEvidenceRefSchema,
  TaskOriginKindSchema,
  TaskShortIdSchema,
  TaskStatusSchema,
  TaskTurnIdSchema,
} from "@outer/gate/contracts/task"

export const SPACE_THREAD_SCHEMA_VERSION = "space-thread.v1" as const
export const SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS = 5_000
export const SPACE_THREAD_SOURCE_OUTPUT_MAX_PRESENCE_ROWS = 1_024

export const AuthoringAddressIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("AuthoringAddressId"),
)
export const AdmissionReceiptIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("AdmissionReceiptId"),
)
export const AuthoringAddressRefSchema = Schema.Struct({
  kind: Schema.Literal("authoring_address"),
  authoringAddressId: AuthoringAddressIdSchema,
})
export type AuthoringAddressRef = Schema.Schema.Type<
  typeof AuthoringAddressRefSchema
>

export const AdmissionReceiptRefSchema = Schema.Struct({
  kind: Schema.Literal("admission_receipt"),
  receiptId: AdmissionReceiptIdSchema,
})
export type AdmissionReceiptRef = Schema.Schema.Type<
  typeof AdmissionReceiptRefSchema
>

export const AuthoringSourceScopeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("root"),
    rootRef: TaskRefSchema,
  }),
])
export type AuthoringSourceScope = Schema.Schema.Type<
  typeof AuthoringSourceScopeSchema
>

export const AdmissionSourceScopeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("main"),
    rootRef: PersonalRootRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    space: SpaceRefSchema,
    sourceMountRef: SpaceMountRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("root"),
    rootRef: TaskRefSchema,
  }),
])
export type AdmissionSourceScope = Schema.Schema.Type<
  typeof AdmissionSourceScopeSchema
>

function authoringSourceMatchesAdmissionSource(input: {
  readonly admissionSource: AdmissionSourceScope
  readonly authoringSource: AuthoringSourceScope
}) {
  return (
    input.admissionSource.kind === "root" &&
    input.admissionSource.rootRef.taskId ===
      input.authoringSource.rootRef.taskId
  )
}

export const AuthoringAddressSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_THREAD_SCHEMA_VERSION),
  addressRef: AuthoringAddressRefSchema,
  viewer: OwnerPrincipalRefSchema,
  sourceScope: AuthoringSourceScopeSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  turnId: TaskTurnIdSchema,
  commissionEvidenceRefs: Schema.NonEmptyArray(TaskEvidenceRefSchema),
  returnPolicy: Schema.Literal("reply_to_authoring_address"),
  createdAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((address) =>
    address.sourceScope.rootRef.taskId === address.rootRef.taskId
      ? undefined
      : "root Task authoring must retain the exact addressed root Task.",
  ),
)
export type AuthoringAddress = Schema.Schema.Type<typeof AuthoringAddressSchema>

export const AdmissionPlacementBasisSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("addressed"),
    space: SpaceRefSchema,
  }),
])
export type AdmissionPlacementBasis = Schema.Schema.Type<
  typeof AdmissionPlacementBasisSchema
>

export const AdmissionBoundaryRefsSchema = Schema.Struct({
  attemptRefs: Schema.Array(GatewayNonEmptyStringSchema),
  disclosureRefs: Schema.Array(GatewayNonEmptyStringSchema),
})
export type AdmissionBoundaryRefs = Schema.Schema.Type<
  typeof AdmissionBoundaryRefsSchema
>

export const AdmissionDeliveryPolicySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("immediate") }),
  Schema.Struct({
    kind: Schema.Literal("scheduled"),
    cadenceRef: GatewayNonEmptyStringSchema,
  }),
])
export type AdmissionDeliveryPolicy = Schema.Schema.Type<
  typeof AdmissionDeliveryPolicySchema
>

const AcceptedAdmissionFields = {
  placementBasis: AdmissionPlacementBasisSchema,
  boundaryRefs: AdmissionBoundaryRefsSchema,
  deliveryPolicy: AdmissionDeliveryPolicySchema,
} as const

export const DedicatedTaskAdmissionOutcomeSchema = Schema.Struct({
  kind: Schema.Literal("dedicated_root"),
  ...AcceptedAdmissionFields,
  sourceAddress: AuthoringAddressSchema,
  sourceTaskRef: TaskRefSchema,
  dedicatedRootRef: TaskRefSchema,
  dedicatedInitialTaskRef: TaskRefSchema,
  sourceEvidenceRef: TaskEvidenceRefSchema,
}).check(
  Schema.makeFilter((outcome) =>
    outcome.sourceAddress.taskRef.taskId === outcome.sourceTaskRef.taskId &&
    outcome.sourceEvidenceRef.taskId === outcome.sourceTaskRef.taskId
      ? undefined
      : "A dedicated root Task outcome must retain its source lineage.",
  ),
)

export const TaskContinuationAdmissionOutcomeSchema = Schema.Struct({
  kind: Schema.Literal("task_continuation"),
  ...AcceptedAdmissionFields,
  authoringAddress: AuthoringAddressSchema,
  rootRef: TaskRefSchema,
  taskDisposition: Schema.Struct({
    kind: Schema.Literal("created_related"),
    taskRef: TaskRefSchema,
  }),
}).check(
  Schema.makeFilter((outcome) =>
    outcome.authoringAddress.rootRef.taskId === outcome.rootRef.taskId
      ? undefined
      : "A root Task continuation must retain the exact addressed root Task.",
  ),
)

export const AdmissionRefusalCodeSchema = Schema.Literals([
  "invalid_scope",
  "unauthorized_scope",
  "forged_address",
  "stale_address",
  "policy_refused",
  "idempotency_conflict",
  "admission_failed",
])

export const AdmissionOutcomeSchema = Schema.Union([
  DedicatedTaskAdmissionOutcomeSchema,
  TaskContinuationAdmissionOutcomeSchema,
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: AdmissionRefusalCodeSchema,
    reason: GatewayNonEmptyStringSchema,
  }),
])
export type AdmissionOutcome = Schema.Schema.Type<typeof AdmissionOutcomeSchema>

export const AdmissionReceiptLineageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("original") }),
  Schema.Struct({
    kind: Schema.Literal("successor"),
    predecessorReceiptRef: AdmissionReceiptRefSchema,
    expectedPredecessorFingerprint: GatewayContentAddressSchema,
    correctionRef: GatewayNonEmptyStringSchema,
  }),
])
export type AdmissionReceiptLineage = Schema.Schema.Type<
  typeof AdmissionReceiptLineageSchema
>

export const AdmissionReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_THREAD_SCHEMA_VERSION),
  receiptRef: AdmissionReceiptRefSchema,
  ingressId: GatewayNonEmptyStringSchema,
  idempotencyKey: GatewayNonEmptyStringSchema,
  semanticFingerprint: GatewayContentAddressSchema,
  sourceScope: AdmissionSourceScopeSchema,
  lineage: AdmissionReceiptLineageSchema,
  outcome: AdmissionOutcomeSchema,
  decidedAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((receipt) => {
    const authoringSource =
      receipt.outcome.kind === "task_continuation"
        ? receipt.outcome.authoringAddress.sourceScope
        : receipt.outcome.kind === "dedicated_root"
          ? receipt.outcome.sourceAddress.sourceScope
          : undefined
    return authoringSource === undefined ||
      authoringSourceMatchesAdmissionSource({
        admissionSource: receipt.sourceScope,
        authoringSource,
      })
      ? undefined
      : "An accepted admission receipt must retain the immutable source scope of its authoring address."
  }),
)
export type AdmissionReceipt = Schema.Schema.Type<typeof AdmissionReceiptSchema>

/** Where a composed utterance lands (section 8.7). Routing chooses the surface
 * only; it never re-derives whether or when a record speaks. */
export const SpaceThreadScopeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("space"),
    treeOwner: OwnerPrincipalRefSchema,
    mountRef: SpaceMountRefSchema,
    includeDescendants: Schema.Literal(true),
  }).check(
    Schema.makeFilter((scope) =>
      ownerPrincipalRefsEqual(scope.treeOwner, scope.mountRef.treeOwner)
        ? undefined
        : "A space thread mount must belong to the authenticated tree owner.",
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("root"),
    rootRef: TaskRefSchema,
  }),
])
export type SpaceThreadScope = Schema.Schema.Type<typeof SpaceThreadScopeSchema>

/** Section 9.2: a higher-tier answer to a child-root Task ask. The answer is
 * written exactly once in the child root Task/Task record through the child's
 * typed interaction command; the higher tier only renders it. Every Evidence
 * reference here belongs to the exact child Task, and the record carries no
 * copied response body. */
const SpaceThreadAskAnswerAddressFields = {
  schemaVersion: Schema.Literal(SPACE_THREAD_SCHEMA_VERSION),
  interactionRequestId: GatewayNonEmptyStringSchema,
  viewer: OwnerPrincipalRefSchema,
  answeredFrom: SpaceThreadScopeSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
}
export const SpaceThreadAskAnswerSchema = Schema.Union([
  Schema.Struct({
    ...SpaceThreadAskAnswerAddressFields,
    status: Schema.Literal("answered"),
    responseEvidenceRef: TaskEvidenceRefSchema,
    wakeEvidenceRef: TaskEvidenceRefSchema,
    decisionEvidenceRef: TaskEvidenceRefSchema,
    replayed: Schema.Boolean,
    answeredAt: SpaceTimestampSchema,
  }),
  Schema.Struct({
    ...SpaceThreadAskAnswerAddressFields,
    status: Schema.Literal("awaiting"),
  }),
])
export type SpaceThreadAskAnswer = Schema.Schema.Type<
  typeof SpaceThreadAskAnswerSchema
>

export const SpaceThreadCursorSchema = Schema.Struct({
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ordinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  tieBreaker: GatewayNonEmptyStringSchema,
})
export type SpaceThreadCursor = Schema.Schema.Type<
  typeof SpaceThreadCursorSchema
>

export const SpaceThreadRowIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceThreadRowId"),
)
export type SpaceThreadRowId = Schema.Schema.Type<typeof SpaceThreadRowIdSchema>

export const SpaceThreadGivenAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("choice"),
    optionId: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("own_words"),
    text: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("other") }),
]).annotate({
  description:
    "What the person answered: the option they picked, their own words, or another kind of answer.",
})
export type SpaceThreadGivenAnswer = Schema.Schema.Type<
  typeof SpaceThreadGivenAnswerSchema
>

export const SpaceThreadAskFieldSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("choice"),
    id: GatewayNonEmptyStringSchema,
    label: GatewayNonEmptyStringSchema,
    description: Schema.optional(GatewayNonEmptyStringSchema),
    optional: Schema.optional(Schema.Literal(true)),
    multiple: Schema.optional(Schema.Literal(true)),
    options: Schema.Array(
      Schema.Struct({
        optionId: GatewayNonEmptyStringSchema,
        label: GatewayNonEmptyStringSchema,
        description: Schema.optional(GatewayNonEmptyStringSchema),
        recommended: Schema.optional(Schema.Literal(true)),
      }),
    ),
    picked: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    id: GatewayNonEmptyStringSchema,
    label: GatewayNonEmptyStringSchema,
    description: Schema.optional(GatewayNonEmptyStringSchema),
    optional: Schema.optional(Schema.Literal(true)),
    text: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("secret"),
    id: GatewayNonEmptyStringSchema,
    label: GatewayNonEmptyStringSchema,
    description: Schema.optional(GatewayNonEmptyStringSchema),
    optional: Schema.optional(Schema.Literal(true)),
    name: GatewayNonEmptyStringSchema,
    site: GatewayNonEmptyStringSchema,
    savedAs: Schema.optional(GatewayNonEmptyStringSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    id: GatewayNonEmptyStringSchema,
    label: GatewayNonEmptyStringSchema,
    description: Schema.optional(GatewayNonEmptyStringSchema),
    optional: Schema.optional(Schema.Literal(true)),
    spaceId: GatewayNonEmptyStringSchema,
    fileNames: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  }),
]).annotate({
  description:
    "One field of a question asked as a form, and once answered what the person gave for it: picked option ids for a choice, words for text, the Passwords name a secret was saved under, the names of attached files. A secret field names the token and site it is saved for; a file field names the Space its uploads go to.",
})
export type SpaceThreadAskField = Schema.Schema.Type<
  typeof SpaceThreadAskFieldSchema
>

/** Projection-only lineage for an existing child-owned interaction request.
 * It grants no authority to answer, mutate, or complete that request. */
export const SpaceThreadAskRequestSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("files"),
    access: Schema.Literals(["read", "edit"]),
    files: Schema.NonEmptyArray(
      Schema.Struct({
        path: GatewayNonEmptyStringSchema,
        name: GatewayNonEmptyStringSchema,
        folder: Schema.optional(GatewayNonEmptyStringSchema),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("commands"),
    outsideSandbox: Schema.optional(Schema.Literal(true)),
    commands: Schema.NonEmptyArray(
      Schema.Struct({
        command: GatewayNonEmptyStringSchema,
        summary: GatewayNonEmptyStringSchema,
      }),
    ),
  }),
]).annotate({
  identifier: "SpaceThreadAskRequest",
  description:
    "What a permission question asks to do, for a client to show instead of the question's text: the files it reads or changes, each with its full path, its name and the name of the folder it is in, or the commands it runs, each exactly as it runs with a short sentence naming what runs, such as Run publish-post.sh, and outsideSandbox true when they run outside the sandbox.",
})
export type SpaceThreadAskRequest = Schema.Schema.Type<
  typeof SpaceThreadAskRequestSchema
>

export const SpaceThreadAskLineageSchema = Schema.Struct({
  interactionRequestId: GatewayNonEmptyStringSchema,
  requestTaskId: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The request Task holding this ask, matching message.request on the send_message that asked or passed it on.",
  }),
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  evidenceRefs: Schema.NonEmptyArray(TaskEvidenceRefSchema),
  askedAt: SpaceTimestampSchema,
  locationFieldId: Schema.optional(GatewayNonEmptyStringSchema),
  config: Schema.optional(
    Schema.Struct({
      fieldId: GatewayNonEmptyStringSchema,
      draft: ConfigDraftSchema,
      images: Schema.optional(ConfigDraftImagesSchema),
      outcome: Schema.optional(ConfigDraftOutcomeSchema),
      group: Schema.optional(ConfigDraftGroupSchema),
    }),
  ).annotate({
    description:
      "A drafted change the person edits and submits, and what they did with it once answered.",
  }),
  ownAnswer: Schema.optional(Schema.Boolean).annotate({
    description:
      "true lets the person answer in their own words instead of picking a choice.",
  }),
  fields: Schema.optional(Schema.Array(SpaceThreadAskFieldSchema)).annotate({
    description:
      "Every field of a question that is answered as one form, such as several fields or a choice of several options; absent when choices, ownAnswer, a location or a drafted change answers it.",
  }),
  skipped: Schema.optional(Schema.Literal(true)).annotate({
    description: "true when the person skipped a form question.",
  }),
  question: Schema.String,
  place: Schema.optional(
    Schema.Struct({
      placeId: GatewayNonEmptyStringSchema,
      computerId: GatewayNonEmptyStringSchema,
      question: GatewayNonEmptyStringSchema,
    }),
  ).annotate({
    description:
      "When a place's rules ask, the place that asks: the place's id and its computer's id, to show the place where question names it, and what it asks without the place, such as bash: rm -f notes/old.txt.",
  }),
  request: Schema.optional(SpaceThreadAskRequestSchema),
  choices: Schema.Array(
    Schema.Struct({
      optionId: GatewayNonEmptyStringSchema,
      label: GatewayNonEmptyStringSchema,
      description: Schema.optional(GatewayNonEmptyStringSchema),
      recommended: Schema.optional(Schema.Literal(true)).annotate({
        description: "true when the asker recommends this option.",
      }),
    }),
  ),
  answer: Schema.optional(SpaceThreadGivenAnswerSchema),
  answerRefused: Schema.optional(
    Schema.Struct({ message: GatewayNonEmptyStringSchema }),
  ).annotate({
    description:
      "The viewer's own answer that the computer holding the request refused for good, with that computer's reason: shown while the question still waits, or when the refusal came after it was answered. While an answer waits, it says that a different answer given afterwards was turned away because the question was already answered.",
  }),
  answerWaits: Schema.optional(
    Schema.Struct({
      message: GatewayNonEmptyStringSchema,
      answer: SpaceThreadGivenAnswerSchema,
    }),
  ).annotate({
    description:
      "While the question waits, the viewer's answer given on one of their computers and waiting for the computer holding the request: what was answered, and a sentence naming the computer it was given on and the one it waits for.",
  }),
  computerReadiness: Schema.optional(ComputerReadinessSchema).annotate({
    description:
      "While an unanswered question waits on a computer that can't take its Task, why that computer takes no work right now, read when the question is shown.",
  }),
  expired: Schema.optional(
    Schema.Struct({ message: GatewayNonEmptyStringSchema }),
  ).annotate({
    description:
      "Once nobody answered before the question's time ran out: a sentence saying that it expired and how long it waited for an answer. An expired question takes no answer.",
  }),
}).check(
  Schema.makeFilter((lineage) =>
    lineage.evidenceRefs.every(
      (evidenceRef) => evidenceRef.taskId === lineage.taskRef.taskId,
    )
      ? undefined
      : "Ask lineage Evidence must belong to its exact child Task.",
  ),
)
export type SpaceThreadAskLineage = Schema.Schema.Type<
  typeof SpaceThreadAskLineageSchema
>

/** Section 8.7 addressee kind, read from the record and never chosen by a
 * model: person-addressed utterances route to a personal surface chain,
 * scope-addressed utterances route to the space's bound channels. */
export const SpaceThreadAddresseeKindSchema = Schema.Literals([
  "person",
  "scope",
])
export type SpaceThreadAddresseeKind = Schema.Schema.Type<
  typeof SpaceThreadAddresseeKindSchema
>

export const SpaceThreadReplyStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("pending") }),
  Schema.Struct({
    kind: Schema.Literal("admitted"),
    communicationId: GatewayNonEmptyStringSchema,
  }),
])

export const SpaceThreadRowSchema = Schema.Struct({
  rowId: SpaceThreadRowIdSchema,
  classification: Schema.Literals([
    "ask",
    "answered_ask",
    "expired_ask",
    "settlement",
    "activity",
  ]),
  scopeRow: Schema.Boolean,
  reported: Schema.Boolean,
  space: SpaceRefSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  returnedFrom: Schema.optional(TaskRefSchema),
  turnId: TaskTurnIdSchema,
  evidenceRefs: Schema.NonEmptyArray(TaskEvidenceRefSchema),
  receiptRef: Schema.NullOr(AdmissionReceiptRefSchema),
  authoringAddressRef: Schema.NullOr(AuthoringAddressRefSchema),
  askLineage: Schema.NullOr(SpaceThreadAskLineageSchema),
  originKind: TaskOriginKindSchema,
  taskStatus: TaskStatusSchema,
  settledAt: Schema.NullOr(SpaceTimestampSchema),
  addresseeKind: SpaceThreadAddresseeKindSchema,
  reply: SpaceThreadReplyStateSchema,
}).check(
  Schema.makeFilter((row) =>
    row.evidenceRefs.every(
      (evidenceRef) => evidenceRef.taskId === row.taskRef.taskId,
    )
      ? undefined
      : "Every thread row Evidence reference must belong to its exact source Task.",
  ),
  Schema.makeFilter((row) => {
    if (
      row.returnedFrom !== undefined &&
      (row.classification !== "settlement" ||
        row.returnedFrom.taskId === row.taskRef.taskId ||
        row.settledAt === null ||
        row.reply.kind !== "none")
    )
      return "An admitted return row retains its distinct result source and its requester-owned Evidence."
    if (
      row.classification === "ask" ||
      row.classification === "answered_ask" ||
      row.classification === "expired_ask"
    ) {
      if (row.addresseeKind !== "person") {
        return "An ask row is person-addressed by record."
      }
      if (
        row.askLineage === null ||
        row.askLineage.rootRef.taskId !== row.rootRef.taskId ||
        row.askLineage.taskRef.taskId !== row.taskRef.taskId
      )
        return "An ask row must retain the exact child interaction, root Task, and Task lineage."
      if (
        (row.classification === "answered_ask") !==
        (row.askLineage.answer !== undefined)
      )
        return "Only an answered ask row carries the person's answer."
      return (row.classification === "expired_ask") ===
        (row.askLineage.expired !== undefined)
        ? undefined
        : "Only an expired ask row says that it expired."
    }
    if (row.askLineage !== null) {
      return "Only an ask row may carry child interaction lineage."
    }
    if (row.addresseeKind !== "scope") {
      return "A non-ask row is scope-addressed by record."
    }
    if (row.reply.kind !== "none" && row.authoringAddressRef === null)
      return "A reply must retain its actual authoring address."
    return undefined
  }),
)
export type SpaceThreadRow = Schema.Schema.Type<typeof SpaceThreadRowSchema>

export const SpaceThreadCountClaimSchema = Schema.Struct({
  claimId: GatewayNonEmptyStringSchema,
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  rowIds: Schema.Array(SpaceThreadRowIdSchema),
}).check(
  Schema.makeFilter((claim) => {
    const uniqueRowIds = new Set(claim.rowIds)
    if (uniqueRowIds.size !== claim.rowIds.length) {
      return "A thread count claim cannot count one row twice."
    }
    return claim.count === claim.rowIds.length
      ? undefined
      : "A thread count must equal its exact anchored visible rows."
  }),
)
export type SpaceThreadCountClaim = Schema.Schema.Type<
  typeof SpaceThreadCountClaimSchema
>

export const SpaceThreadHoleSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("inaccessible_history"),
    rootRef: TaskRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("source_unavailable"),
    sourceRef: GatewayNonEmptyStringSchema,
  }),
])
export type SpaceThreadHole = Schema.Schema.Type<typeof SpaceThreadHoleSchema>

export const SpaceThreadPresenceRowIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceThreadPresenceRowId"),
)
export type SpaceThreadPresenceRowId = Schema.Schema.Type<
  typeof SpaceThreadPresenceRowIdSchema
>

export const SpaceThreadPresenceRowSchema = Schema.Struct({
  presenceId: SpaceThreadPresenceRowIdSchema,
  space: SpaceRefSchema,
  principal: OwnerPrincipalRefSchema,
  rootRef: Schema.NullOr(TaskRefSchema),
  state: Schema.Literals(["present", "idle"]),
  observedAt: SpaceTimestampSchema,
})
export type SpaceThreadPresenceRow = Schema.Schema.Type<
  typeof SpaceThreadPresenceRowSchema
>

/** Viewer-keyed watch and mute (section 8.6): never root Task properties. */
export const SpaceThreadViewerOverridesSchema = Schema.Struct({
  watchedRowIds: Schema.Array(SpaceThreadRowIdSchema),
  mutedRowIds: Schema.Array(SpaceThreadRowIdSchema),
})
export type SpaceThreadViewerOverrides = Schema.Schema.Type<
  typeof SpaceThreadViewerOverridesSchema
>

export const SpaceThreadPersonSchema = Schema.Struct({
  person: ContextIdentityRefSchema,
  name: Schema.NullOr(GatewayNonEmptyStringSchema),
  avatar: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  description:
    "A person who stands in the Space: what Outer calls them, from their account Space or else their login, and the picture their account Space carries. Each is null when there is none.",
})
export type SpaceThreadPerson = Schema.Schema.Type<
  typeof SpaceThreadPersonSchema
>

export const SpaceThreadGroupConversationSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  people: Schema.Array(SpaceThreadPersonSchema),
}).annotate({
  description:
    "The scope's own conversation when everyone in its Space types into the same one: its root Task, declared for no one member, and the people who stand in the Space.",
})
export type SpaceThreadGroupConversation = Schema.Schema.Type<
  typeof SpaceThreadGroupConversationSchema
>

export const SpaceThreadTaskFactsSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  shortId: TaskShortIdSchema,
  title: Schema.optional(GatewayNonEmptyStringSchema),
  createdAt: SpaceTimestampSchema,
  childOfRoot: Schema.Boolean,
  startedFrom: Schema.optional(TaskRefSchema),
  status: Schema.optional(TaskStatusSchema),
  spaceId: Schema.optional(GatewayNonEmptyStringSchema),
  call: Schema.optional(Schema.Literal(true)),
}).annotate({
  identifier: "SpaceThreadTaskFacts",
  description:
    "What a started-Task card shows of a Task the snapshot's scope started, read from the Task's own record: its short id and title, when it was made, whether its parent is its own root, the root of the conversation it was started from when that is another conversation, from a windowed read its status and the Space it is in, and call true when the Task is a voice call the person placed, which stands on its own and never under a message.",
})
export type SpaceThreadTaskFacts = Schema.Schema.Type<
  typeof SpaceThreadTaskFactsSchema
>

export const SPACE_THREAD_WINDOW_ROWS_MOST = 200
export const SPACE_THREAD_STARTED_FACTS_MOST = 200
export const SPACE_THREAD_TASK_PAGE = 20
export const SPACE_THREAD_TASK_ROWS_MOST = 10_000
export const SPACE_THREAD_STARTED_BOUNDARIES_MOST = 2_000
export const SPACE_THREAD_STARTED_BLOCK_TASKS = 8
export const SPACE_THREAD_RUNNING_LINES_MOST = 50
export const SPACE_THREAD_OPEN_MOST = 8
export const SPACE_THREAD_OPENED_MOST = 2_000
export const SPACE_THREAD_MENTIONED_MOST = 6

const countOf = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const atMost = (most: number) =>
  Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(most),
  )

export const SpaceThreadWindowSchema = Schema.Struct({
  rows: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(SPACE_THREAD_WINDOW_ROWS_MOST),
  ),
  before: Schema.optional(SpaceThreadRowIdSchema),
  started: Schema.optional(atMost(SPACE_THREAD_STARTED_FACTS_MOST)),
  open: Schema.optional(
    Schema.Array(GatewayNonEmptyStringSchema)
      .check(Schema.isMaxLength(SPACE_THREAD_OPEN_MOST))
      .annotate({
        description:
          "Tasks the client shows open: the snapshot names each with every Task under it.",
      }),
  ),
  mention: Schema.optional(
    Schema.String.check(Schema.isMaxLength(80)).annotate({
      description:
        "Text typed after @: the snapshot names the Tasks-panel Tasks whose name holds it, best first.",
    }),
  ),
  tasks: Schema.optional(
    Schema.Struct({
      deferred: Schema.optional(atMost(SPACE_THREAD_TASK_ROWS_MOST)),
      "waiting-on-you": Schema.optional(atMost(SPACE_THREAD_TASK_ROWS_MOST)),
      working: Schema.optional(atMost(SPACE_THREAD_TASK_ROWS_MOST)),
      scheduled: Schema.optional(atMost(SPACE_THREAD_TASK_ROWS_MOST)),
      idle: Schema.optional(atMost(SPACE_THREAD_TASK_ROWS_MOST)),
      completed: Schema.optional(atMost(SPACE_THREAD_TASK_ROWS_MOST)),
    }).annotate({
      description:
        "How many of each Tasks-panel group's first Tasks to hold; a group not named holds none, and only its count is read.",
    }),
  ),
}).annotate({
  identifier: "SpaceThreadWindow",
  description:
    "What a windowed snapshot holds besides the scope's roots and asks: the newest rows of the conversation and of the Tasks that reply (or the rows before one row), the facts of the newest Tasks the conversation started, and the first Tasks of each Tasks-panel group. Without a window a snapshot holds every row.",
})
export type SpaceThreadWindow = Schema.Schema.Type<
  typeof SpaceThreadWindowSchema
>

export const SpaceThreadTaskGroupKeySchema = Schema.Literals([
  "waiting-on-you",
  "working",
  "scheduled",
  "idle",
  "completed",
])
export type SpaceThreadTaskGroupKey = Schema.Schema.Type<
  typeof SpaceThreadTaskGroupKeySchema
>

export const SpaceThreadIndexedTaskSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  kind: Schema.Literals(["child", "dependency", "routine"]),
  status: TaskStatusSchema,
  settledAt: Schema.NullOr(SpaceTimestampSchema),
}).annotate({
  identifier: "SpaceThreadIndexedTask",
  description:
    "One Task of a Tasks-panel group: a child of the conversation, a Task the conversation depends on, or a recent run of a routine, with its status and when it settled.",
})
export type SpaceThreadIndexedTask = Schema.Schema.Type<
  typeof SpaceThreadIndexedTaskSchema
>

export const SpaceThreadTaskGroupSchema = Schema.Struct({
  key: SpaceThreadTaskGroupKeySchema,
  count: countOf,
  tasks: Schema.Array(SpaceThreadIndexedTaskSchema),
}).annotate({
  identifier: "SpaceThreadTaskGroup",
  description:
    "A Tasks-panel group: how many Tasks it holds and its first Tasks in the panel's order.",
})
export type SpaceThreadTaskGroup = Schema.Schema.Type<
  typeof SpaceThreadTaskGroupSchema
>

export const SpaceThreadTaskIndexSchema = Schema.Struct({
  deferred: Schema.optional(
    Schema.Struct({
      count: countOf,
      tasks: Schema.Array(DeferredTaskSummarySchema),
    }),
  ),
  groups: Schema.Array(SpaceThreadTaskGroupSchema),
  running: Schema.Struct({
    count: countOf,
    statusLines: Schema.Array(GatewayNonEmptyStringSchema),
  }),
}).annotate({
  identifier: "SpaceThreadTaskIndex",
  description:
    "The scope's Tasks panel without its Tasks' views: each group's count and first Tasks, how many Tasks are running, and the status lines of the first running Tasks in the order they started.",
})
export type SpaceThreadTaskIndex = Schema.Schema.Type<
  typeof SpaceThreadTaskIndexSchema
>

export const SpaceThreadWindowedSchema = Schema.Struct({
  page: Schema.Array(SpaceThreadRowIdSchema),
  earlier: Schema.Boolean,
  started: countOf,
  opened: Schema.optional(
    Schema.Array(
      Schema.Struct({
        taskId: GatewayNonEmptyStringSchema,
        parentId: Schema.NullOr(GatewayNonEmptyStringSchema),
      }),
    ),
  ),
  mentioned: Schema.optional(
    Schema.Array(
      Schema.Struct({
        taskId: GatewayNonEmptyStringSchema,
        duplicate: Schema.Boolean,
      }),
    ),
  ),
}).annotate({
  identifier: "SpaceThreadWindowed",
  description:
    "What a windowed snapshot's rows hold: the page of rows, oldest first, whether rows came before them, how many Tasks the conversation started in all, each open Task with the Tasks under it and their parents, and the Tasks whose name holds the typed mention, each saying whether another Task has the same name.",
})
export type SpaceThreadWindowed = Schema.Schema.Type<
  typeof SpaceThreadWindowedSchema
>

export const SpaceThreadSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_THREAD_SCHEMA_VERSION),
  completeness: Schema.Literal("complete"),
  snapshotId: GatewayNonEmptyStringSchema,
  scope: SpaceThreadScopeSchema,
  viewer: OwnerPrincipalRefSchema,
  viewerFenceRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  sourceRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  cursor: SpaceThreadCursorSchema,
  rows: Schema.Array(SpaceThreadRowSchema),
  presenceRows: Schema.Array(SpaceThreadPresenceRowSchema),
  countClaims: Schema.Array(SpaceThreadCountClaimSchema),
  holes: Schema.Array(SpaceThreadHoleSchema),
  viewerOverrides: SpaceThreadViewerOverridesSchema,
  groupConversation: Schema.optional(SpaceThreadGroupConversationSchema),
  tasks: Schema.optional(
    Schema.Array(SpaceThreadTaskFactsSchema).annotate({
      description:
        "One entry for each Task of a scope row that is not its root, so a client can show the conversation's started-Task cards before it reads those Tasks' views. A windowed snapshot holds the newest Tasks the conversation started.",
    }),
  ),
  window: Schema.optional(SpaceThreadWindowedSchema),
  index: Schema.optional(SpaceThreadTaskIndexSchema),
}).check(
  Schema.makeFilter((snapshot) =>
    snapshot.rows.length <= SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS
      ? undefined
      : `A canonical Thread snapshot cannot exceed ${SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS} rows.`,
  ),
  Schema.makeFilter((snapshot) =>
    snapshot.presenceRows.length <= SPACE_THREAD_SOURCE_OUTPUT_MAX_PRESENCE_ROWS
      ? undefined
      : `A canonical Thread snapshot cannot exceed ${SPACE_THREAD_SOURCE_OUTPUT_MAX_PRESENCE_ROWS} presence rows.`,
  ),
  Schema.makeFilter((snapshot) => {
    const rowIds = snapshot.rows.map(({ rowId }) => rowId)
    if (new Set(rowIds).size !== rowIds.length) {
      return "A thread snapshot cannot contain a source row twice."
    }
    const presenceIds = snapshot.presenceRows.map(
      ({ presenceId }) => presenceId,
    )
    if (new Set(presenceIds).size !== presenceIds.length) {
      return "A thread snapshot cannot contain one presence row twice."
    }
    const visibleRowIds = new Set(rowIds)
    if (
      !snapshot.countClaims.every((claim) =>
        claim.rowIds.every((rowId) => visibleRowIds.has(rowId)),
      )
    ) {
      return "Every count anchor must resolve to a visible row in the same snapshot."
    }
    return snapshot.viewerOverrides.watchedRowIds.every((rowId) =>
      visibleRowIds.has(rowId),
    ) &&
      snapshot.viewerOverrides.mutedRowIds.every((rowId) =>
        visibleRowIds.has(rowId),
      )
      ? undefined
      : "Every viewer override must name a visible row in the same snapshot."
  }),
)

/** Section 9.1 subtree question answer: one lightweight Task in the addressed
 * standing root Task answers from one viewer-fenced snapshot, and every numeric or
 * named claim anchors to exact visible rows. */
export const SpaceThreadQueryPolicySchema = Schema.Literals([
  "what_is_running",
  "unreported_results",
])

export const SpaceThreadAnswerClaimSchema = Schema.Union([
  Schema.Struct({
    claimId: GatewayNonEmptyStringSchema,
    kind: Schema.Literal("count"),
    text: GatewayNonEmptyStringSchema,
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    rowIds: Schema.Array(SpaceThreadRowIdSchema),
  }).check(
    Schema.makeFilter((claim) =>
      claim.count === claim.rowIds.length &&
      new Set(claim.rowIds).size === claim.rowIds.length
        ? undefined
        : "An answer count must equal its exact distinct anchored rows.",
    ),
  ),
  Schema.Struct({
    claimId: GatewayNonEmptyStringSchema,
    kind: Schema.Literal("named"),
    text: GatewayNonEmptyStringSchema,
    rowId: SpaceThreadRowIdSchema,
  }),
  Schema.Struct({
    claimId: GatewayNonEmptyStringSchema,
    kind: Schema.Literal("absence"),
    text: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    claimId: GatewayNonEmptyStringSchema,
    kind: Schema.Literal("hole"),
    text: GatewayNonEmptyStringSchema,
    hole: SpaceThreadHoleSchema,
  }),
])

export const SpaceThreadQueryAnswerSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_THREAD_SCHEMA_VERSION),
  answerId: GatewayNonEmptyStringSchema,
  requestTaskRef: TaskRefSchema,
  requestRootRef: TaskRefSchema,
  viewer: OwnerPrincipalRefSchema,
  scope: SpaceThreadScopeSchema,
  policy: SpaceThreadQueryPolicySchema,
  snapshotId: GatewayNonEmptyStringSchema,
  viewerFenceRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  cursor: SpaceThreadCursorSchema,
  claims: Schema.Array(SpaceThreadAnswerClaimSchema),
  producedAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((answer) => {
    const claimIds = answer.claims.map(({ claimId }) => claimId)
    return new Set(claimIds).size === claimIds.length
      ? undefined
      : "An answer cannot state one claim twice."
  }),
)

export type SpaceThreadSnapshot = Schema.Schema.Type<
  typeof SpaceThreadSnapshotSchema
>

export const SpaceThreadFailureSchema = Schema.Struct({
  kind: Schema.Literals([
    "limit_exceeded",
    "source_failed",
    "source_completed",
    "stale_generation",
    "scope_mismatch",
    "viewer_fence_mismatch",
  ]),
  redacted: Schema.Literal(true),
})
export type SpaceThreadFailure = Schema.Schema.Type<
  typeof SpaceThreadFailureSchema
>

export class SpaceThreadSourceError extends Data.TaggedError(
  "SpaceThreadSourceError",
)<{
  readonly failure: SpaceThreadFailure
  readonly cause: Cause.Cause<GatewayUnknownValue>
}> {}

function voiceFailure(
  kind: SpaceThreadFailure["kind"],
  cause: Cause.Cause<GatewayUnknownValue>,
) {
  return new SpaceThreadSourceError({
    failure: { kind, redacted: true },
    cause,
  })
}

function spaceThreadScopesEqual(
  left: SpaceThreadScope,
  right: SpaceThreadScope,
) {
  if (left.kind !== right.kind) return false
  if (left.kind === "root" && right.kind === "root") {
    return left.rootRef.taskId === right.rootRef.taskId
  }
  return left.kind === "space" && right.kind === "space"
    ? ownerPrincipalRefsEqual(left.treeOwner, right.treeOwner) &&
        left.mountRef.mountId === right.mountRef.mountId &&
        left.mountRef.revision === right.mountRef.revision
    : false
}

export function admitSpaceThreadSnapshot(input: {
  readonly previous: SpaceThreadSnapshot | null
  readonly candidate: SpaceThreadSnapshot
  readonly cause: Cause.Cause<GatewayUnknownValue>
}) {
  const { previous, candidate, cause } = input
  if (
    candidate.rows.length > SPACE_THREAD_SOURCE_OUTPUT_MAX_ROWS ||
    candidate.presenceRows.length > SPACE_THREAD_SOURCE_OUTPUT_MAX_PRESENCE_ROWS
  ) {
    return Effect.fail(voiceFailure("limit_exceeded", cause))
  }
  if (previous === null) {
    return candidate.generation === 1
      ? Effect.succeed(candidate)
      : Effect.fail(voiceFailure("stale_generation", cause))
  }
  if (!spaceThreadScopesEqual(previous.scope, candidate.scope)) {
    return Effect.fail(voiceFailure("scope_mismatch", cause))
  }
  if (
    !ownerPrincipalRefsEqual(previous.viewer, candidate.viewer) ||
    previous.viewerFenceRevision !== candidate.viewerFenceRevision
  ) {
    return Effect.fail(voiceFailure("viewer_fence_mismatch", cause))
  }
  return candidate.generation === previous.generation + 1 &&
    candidate.sourceRevision > previous.sourceRevision
    ? Effect.succeed(candidate)
    : Effect.fail(voiceFailure("stale_generation", cause))
}

const strictOptions = { onExcessProperty: "error" } as const

export const decodeAuthoringAddress = Schema.decodeUnknownSync(
  AuthoringAddressSchema,
  strictOptions,
)
export const decodeAdmissionOutcome = Schema.decodeUnknownSync(
  AdmissionOutcomeSchema,
  strictOptions,
)
export const decodeAdmissionReceipt = Schema.decodeUnknownSync(
  AdmissionReceiptSchema,
  strictOptions,
)
export const decodeSpaceThreadAskAnswer = Schema.decodeUnknownSync(
  SpaceThreadAskAnswerSchema,
  strictOptions,
)
export const decodeSpaceThreadScope = Schema.decodeUnknownSync(
  SpaceThreadScopeSchema,
  strictOptions,
)
export const decodeSpaceThreadSnapshot = Schema.decodeUnknownSync(
  SpaceThreadSnapshotSchema,
  strictOptions,
)
export const decodeSpaceThreadFailure = Schema.decodeUnknownSync(
  SpaceThreadFailureSchema,
  strictOptions,
)
export const decodeSpaceThreadQueryAnswer = Schema.decodeUnknownSync(
  SpaceThreadQueryAnswerSchema,
  strictOptions,
)

export const SpaceThreadSnapshotRequestSchema = Schema.Struct({
  scope: SpaceThreadScopeSchema,
  window: Schema.optional(SpaceThreadWindowSchema),
})
export type SpaceThreadSnapshotRequest = Schema.Schema.Type<
  typeof SpaceThreadSnapshotRequestSchema
>

export const SpaceThreadStartedBoundarySchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  sentAt: SpaceTimestampSchema,
  fromSpace: Schema.Boolean,
  starts: Schema.Boolean,
}).annotate({
  identifier: "SpaceThreadStartedBoundary",
  description:
    "A message the client shows among the started-Task cards: its id and order time, whether the Space itself sent it, and whether it carries started Tasks of its own.",
})
export type SpaceThreadStartedBoundary = Schema.Schema.Type<
  typeof SpaceThreadStartedBoundarySchema
>

export const SpaceThreadStartedRunsRequestSchema = Schema.Struct({
  scope: SpaceThreadScopeSchema,
  since: Schema.NullOr(SpaceTimestampSchema),
  boundaries: Schema.Array(SpaceThreadStartedBoundarySchema).check(
    Schema.isMaxLength(SPACE_THREAD_STARTED_BOUNDARIES_MOST),
  ),
})
export type SpaceThreadStartedRunsRequest = Schema.Schema.Type<
  typeof SpaceThreadStartedRunsRequestSchema
>

export const SpaceThreadStartedBlockSchema = Schema.Struct({
  tasks: Schema.NonEmptyArray(SpaceThreadTaskFactsSchema),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  statuses: Schema.Array(
    Schema.Struct({
      status: TaskStatusSchema,
      count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    }),
  ),
}).annotate({
  identifier: "SpaceThreadStartedBlock",
  description:
    "Started Tasks that one run of started-Task cards always shows together: the first of them in the order they started, how many there are, and how many have each status.",
})
export type SpaceThreadStartedBlock = Schema.Schema.Type<
  typeof SpaceThreadStartedBlockSchema
>

export const SpaceThreadStartedRunsSchema = Schema.Struct({
  blocks: Schema.Array(SpaceThreadStartedBlockSchema),
}).annotate({
  identifier: "SpaceThreadStartedRuns",
  description:
    "The Tasks the conversation started since a time, folded into the runs its started-Task cards show between the client's own messages.",
})
export type SpaceThreadStartedRuns = Schema.Schema.Type<
  typeof SpaceThreadStartedRunsSchema
>

export const SpaceThreadAdmissionReceiptRequestSchema = Schema.Struct({
  ingressId: Schema.Trim.check(Schema.isMinLength(1)),
})
export type SpaceThreadAdmissionReceiptRequest = Schema.Schema.Type<
  typeof SpaceThreadAdmissionReceiptRequestSchema
>

export const SpaceThreadAskAnswerRequestSchema = Schema.Struct({
  scope: SpaceThreadScopeSchema,
  interactionRequestId: Schema.Trim.check(Schema.isMinLength(1)),
  response: GatewayRecordSchema,
})
export type SpaceThreadAskAnswerRequest = Schema.Schema.Type<
  typeof SpaceThreadAskAnswerRequestSchema
>

export const SpaceThreadConfigDraftSubmitRequestSchema = Schema.Struct({
  scope: SpaceThreadScopeSchema,
  ...ConfigDraftPersonSubmissionFields,
}).annotate({
  identifier: "SpaceThreadConfigDraftSubmitRequest",
  description:
    "A drafted change the person submits from the Main, Space, or root Task tier its card rendered at: the Gateway applies it as the person and answers the card.",
})
export type SpaceThreadConfigDraftSubmitRequest = Schema.Schema.Type<
  typeof SpaceThreadConfigDraftSubmitRequestSchema
>
