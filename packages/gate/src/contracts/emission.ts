import { Effect, Schema } from "effect"
import { InteractionAddresseeProposalSchema } from "@outer/gate/contracts/person-addressed-interaction"
import { QuestionSchema } from "@outer/gate/contracts/question"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
const CommunicationTaskIdSchema = NonEmptyStringSchema
const CommunicationAttemptIdSchema = NonEmptyStringSchema
const CommunicationTurnIdSchema = NonEmptyStringSchema
const CommunicationAdapterIdSchema = NonEmptyStringSchema
const CommunicationEvidenceRefsSchema = Schema.Array(NonEmptyStringSchema)
const CommunicationRequestIdSchema = NonEmptyStringSchema

export const CommunicationVerbSchema = Schema.Literals(["request_input"])
export type CommunicationVerb = Schema.Schema.Type<
  typeof CommunicationVerbSchema
>

export const CommunicationAuthorshipSchema = Schema.Struct({
  taskId: CommunicationTaskIdSchema,
  attemptId: CommunicationAttemptIdSchema,
  ordinal: PositiveIntegerSchema,
})
export type CommunicationAuthorship = Schema.Schema.Type<
  typeof CommunicationAuthorshipSchema
>

export const CommunicationCorrelationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("turn"),
    taskId: CommunicationTaskIdSchema,
    turnId: CommunicationTurnIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: CommunicationTaskIdSchema,
  }),
])
export type CommunicationCorrelation = Schema.Schema.Type<
  typeof CommunicationCorrelationSchema
>

export const CommunicationProvenanceSchema = Schema.Struct({
  authorship: Schema.Literal("worker"),
  source: Schema.Literal("explicit_port"),
  adapterId: CommunicationAdapterIdSchema,
  adapterVersion: NonEmptyStringSchema,
  sourceEvidenceRefs: CommunicationEvidenceRefsSchema,
})
export type CommunicationProvenance = Schema.Schema.Type<
  typeof CommunicationProvenanceSchema
>

function encodedIdentityPart(value: string): string {
  return encodeURIComponent(value)
}

export function deriveCommunicationId(
  authorship: CommunicationAuthorship,
): string {
  return `communication:${encodedIdentityPart(authorship.attemptId)}:${encodedIdentityPart(authorship.attemptId)}:${authorship.ordinal}`
}

export const EmissionModeSchema = Schema.Literals(["none", "explicit_ports"])
export type EmissionMode = Schema.Schema.Type<typeof EmissionModeSchema>

export const EmissionAdapterSchema = Schema.Struct({
  adapterId: CommunicationAdapterIdSchema,
  version: NonEmptyStringSchema,
})
export type EmissionAdapter = Schema.Schema.Type<typeof EmissionAdapterSchema>

export const EmissionContractSchema = Schema.Struct({
  mode: EmissionModeSchema,
  allowedVerbs: Schema.Array(CommunicationVerbSchema),
  adapter: Schema.NullOr(EmissionAdapterSchema),
  correlationScope: Schema.Literals(["none", "turn", "task"]),
}).check(
  Schema.makeFilter((contract) => {
    if (new Set(contract.allowedVerbs).size !== contract.allowedVerbs.length) {
      return "Emission allowed verbs must be unique."
    }
    if (contract.mode === "none") {
      return contract.allowedVerbs.length === 0 &&
        contract.adapter === null &&
        contract.correlationScope === "none"
        ? undefined
        : "Emission mode none cannot carry verbs, an adapter, or correlation authority."
    }
    return contract.adapter === null || contract.correlationScope === "none"
      ? "An emitting contract requires an adapter and correlation scope."
      : undefined
  }),
)
export type EmissionContract = Schema.Schema.Type<typeof EmissionContractSchema>

export const AttemptEmissionClassSchema = Schema.Literals([
  "conversational_model",
  "executor",
  "utility",
])
export type AttemptEmissionClass = Schema.Schema.Type<
  typeof AttemptEmissionClassSchema
>

export function standingEmissionContract(
  attemptClass: AttemptEmissionClass,
): EmissionContract {
  switch (attemptClass) {
    case "conversational_model":
      return Schema.decodeUnknownSync(EmissionContractSchema)({
        mode: "explicit_ports",
        allowedVerbs: ["request_input"],
        adapter: { adapterId: "outer.explicit-emission-ports", version: "1" },
        correlationScope: "turn",
      })
    case "executor":
      return Schema.decodeUnknownSync(EmissionContractSchema)({
        mode: "explicit_ports",
        allowedVerbs: ["request_input"],
        adapter: { adapterId: "outer.explicit-emission-ports", version: "1" },
        correlationScope: "task",
      })
    case "utility":
      return Schema.decodeUnknownSync(EmissionContractSchema)({
        mode: "none",
        allowedVerbs: [],
        adapter: null,
        correlationScope: "none",
      })
  }
  return attemptClass satisfies never
}

const EmissionRefusalBaseFields = {
  message: NonEmptyStringSchema,
} as const
export const EmissionAdmissionRefusalSchema = Schema.Union([
  Schema.Struct({
    ...EmissionRefusalBaseFields,
    code: Schema.Literal("mode_none"),
  }),
  Schema.Struct({
    ...EmissionRefusalBaseFields,
    code: Schema.Literal("verb_not_allowed"),
  }),
  Schema.Struct({
    ...EmissionRefusalBaseFields,
    code: Schema.Literal("correlation_scope_mismatch"),
  }),
  Schema.Struct({
    ...EmissionRefusalBaseFields,
    code: Schema.Literal("adapter_mismatch"),
  }),
  Schema.Struct({
    ...EmissionRefusalBaseFields,
    code: Schema.Literal("disclosure_refused"),
  }),
  Schema.Struct({
    ...EmissionRefusalBaseFields,
    code: Schema.Literal("outbound_policy_refused"),
  }),
])
export type EmissionAdmissionRefusal = Schema.Schema.Type<
  typeof EmissionAdmissionRefusalSchema
>

function admissionRefusal(
  code: EmissionAdmissionRefusal["code"],
  message: string,
): EmissionAdmissionRefusal {
  return Schema.decodeUnknownSync(EmissionAdmissionRefusalSchema)({
    code,
    message,
  })
}

export const RequestInputOperationSchema = Schema.Struct({
  addressee: InteractionAddresseeProposalSchema,
  verb: Schema.Literal("request_input"),
  requestId: CommunicationRequestIdSchema,
  authorship: CommunicationAuthorshipSchema,
  correlation: CommunicationCorrelationSchema,
  provenance: CommunicationProvenanceSchema,
  question: QuestionSchema,
  settlement: Schema.Struct({
    kind: Schema.Literal("dependency_wait"),
  }),
}).check(
  Schema.makeFilter((operation) =>
    operation.correlation.taskId === operation.authorship.taskId
      ? undefined
      : "Input requests must correlate inside the authored Task.",
  ),
)
export type RequestInputOperation = Schema.Schema.Type<
  typeof RequestInputOperationSchema
>

export function validateRequestInputOperation(input: {
  readonly contract: EmissionContract
  readonly operation: RequestInputOperation
}): Effect.Effect<RequestInputOperation, EmissionAdmissionRefusal> {
  if (input.contract.mode === "none") {
    return Effect.fail(
      admissionRefusal("mode_none", "This invocation cannot request input."),
    )
  }
  if (!input.contract.allowedVerbs.includes("request_input")) {
    return Effect.fail(
      admissionRefusal(
        "verb_not_allowed",
        "The request_input verb is outside this emission contract.",
      ),
    )
  }
  if (
    input.contract.correlationScope !== "task" &&
    input.operation.correlation.kind !== input.contract.correlationScope
  ) {
    return Effect.fail(
      admissionRefusal(
        "correlation_scope_mismatch",
        "The input-request correlation exceeds the contract scope.",
      ),
    )
  }
  if (
    input.contract.adapter?.adapterId !==
      input.operation.provenance.adapterId ||
    input.contract.adapter.version !== input.operation.provenance.adapterVersion
  ) {
    return Effect.fail(
      admissionRefusal(
        "adapter_mismatch",
        "The input request was not authored through the committed adapter version.",
      ),
    )
  }
  return Effect.succeed(input.operation)
}

export const decodeEmissionContract = Schema.decodeUnknownSync(
  EmissionContractSchema,
  { onExcessProperty: "error" },
)
export const decodeRequestInputOperation = Schema.decodeUnknownSync(
  RequestInputOperationSchema,
  { onExcessProperty: "error" },
)
