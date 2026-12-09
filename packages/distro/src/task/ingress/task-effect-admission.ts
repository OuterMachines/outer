import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { AdmissionSourceScopeSchema } from "@outer/gate/contracts/space-thread"
import {
  AdmitSubmissionCommandSchema,
  type AdmitSubmissionCommand,
} from "@outer/gate/contracts/admit-submission"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { SpaceDelegatedConsequenceSchema } from "@outer/gate/contracts/spaces"
import {
  TaskAdmissionDispositionSchema,
  type TaskAdmissionDisposition,
  TASK_ADMISSION_DISPOSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/task"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

function sourceTreeOwnerIssue(request: {
  readonly viewer: Schema.Schema.Type<typeof OwnerPrincipalRefSchema>
  readonly sourceScope: Schema.Schema.Type<typeof AdmissionSourceScopeSchema>
}) {
  const owner =
    request.sourceScope.kind === "main"
      ? request.sourceScope.rootRef.treeOwner
      : request.sourceScope.kind === "space"
        ? request.sourceScope.sourceMountRef.treeOwner
        : null
  return owner !== null && ownerPrincipalRefsEqual(owner, request.viewer)
    ? undefined
    : "The host operation viewer must own the exact source tree."
}

const DEFAULT_DELEGATED_TASK_CONSEQUENCE = "reversible" as const

type DelegatedTaskConsequence = Schema.Schema.Type<
  typeof SpaceDelegatedConsequenceSchema
>

const DELEGATED_CONSEQUENCE_STRICTNESS = {
  reversible: 0,
  consequential: 1,
  irreversible: 2,
} as const satisfies Record<DelegatedTaskConsequence, number>

export function delegatedTaskConsequence(input: {
  readonly delegatingHint: DelegatedTaskConsequence | null
}) {
  return input.delegatingHint !== null &&
    DELEGATED_CONSEQUENCE_STRICTNESS[input.delegatingHint] >
      DELEGATED_CONSEQUENCE_STRICTNESS[DEFAULT_DELEGATED_TASK_CONSEQUENCE]
    ? input.delegatingHint
    : DEFAULT_DELEGATED_TASK_CONSEQUENCE
}

const SubtreeDelegationEffectRequestSchema = Schema.Struct({
  operation: Schema.Literal("subtree_delegation"),
  ingressId: GatewayNonEmptyStringSchema,
  viewer: OwnerPrincipalRefSchema,
  sourceScope: AdmissionSourceScopeSchema,
  commandFingerprint: GatewayContentAddressSchema,
  delegatingHint: Schema.NullOr(SpaceDelegatedConsequenceSchema),
}).check(
  Schema.makeFilter((request) =>
    request.sourceScope.kind !== "root"
      ? undefined
      : "A subtree delegation is admitted by its exact target Main or Space.",
  ),
  Schema.makeFilter(sourceTreeOwnerIssue),
)

export const TaskEffectAdmissionRequestSchema =
  SubtreeDelegationEffectRequestSchema
export type TaskEffectAdmissionRequest = Schema.Schema.Type<
  typeof TaskEffectAdmissionRequestSchema
>

export class TaskEffectAdmissionError extends Schema.TaggedError<TaskEffectAdmissionError>()(
  "TaskEffectAdmissionError",
  {
    code: Schema.Literals([
      "operation_refused",
      "disposition_mismatch",
      "digest_failed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

function fingerprint(namespace: string, canonicalValue: string) {
  return durableIdentityDigest(namespace, [canonicalValue]).pipe(
    Effect.map((digest) => `sha256:${digest}`),
    Effect.mapError(
      (cause) =>
        new TaskEffectAdmissionError({
          code: "digest_failed",
          message:
            "Task-effect admission fingerprint could not be constructed.",
          cause,
        }),
    ),
  )
}

export function taskEffectAdmissionCommandFingerprint(
  command: AdmitSubmissionCommand,
) {
  return Schema.decodeUnknownEffect(AdmitSubmissionCommandSchema)(command, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(
      (cause) =>
        new TaskEffectAdmissionError({
          code: "operation_refused",
          message:
            "Task-effect admission requires an exact canonical root Task-owned Task command.",
          cause,
        }),
    ),
    Effect.flatMap((decoded) =>
      fingerprint(
        "outer.task-effect-admission.command.v1",
        canonicalJson(decoded),
      ),
    ),
  )
}

export function validateTaskEffectOperation(input: {
  readonly request: TaskEffectAdmissionRequest
  readonly disposition: TaskAdmissionDisposition
}) {
  return Effect.gen(function* () {
    const admitted = yield* admitTaskEffectOperation(input.request)
    if (canonicalJson(admitted) !== canonicalJson(input.disposition)) {
      return yield* Effect.fail(
        new TaskEffectAdmissionError({
          code: "disposition_mismatch",
          message:
            "The immutable Task-effect disposition does not match this exact host operation and source.",
        }),
      )
    }
    return yield* Effect.void
  })
}

function admittedConsequenceClass(request: TaskEffectAdmissionRequest) {
  return Effect.succeed(
    delegatedTaskConsequence({
      delegatingHint: request.delegatingHint,
    }),
  )
}

export function admitTaskEffectOperation(candidate: unknown) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      TaskEffectAdmissionRequestSchema,
    )(candidate, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        (cause) =>
          new TaskEffectAdmissionError({
            code: "operation_refused",
            message:
              "Task-effect admission requires one explicitly named host conversation operation; prompt text and route kinds cannot declare effects.",
            cause,
          }),
      ),
    )
    const consequenceClass = yield* admittedConsequenceClass(request)
    const sourceScopeFingerprint = yield* fingerprint(
      "outer.task-effect-admission.source.v1",
      canonicalJson(
        request.operation === "subtree_delegation"
          ? {
              viewer: request.viewer,
              sourceScope: request.sourceScope,
              delegatingHint: request.delegatingHint,
            }
          : { viewer: request.viewer, sourceScope: request.sourceScope },
      ),
    )
    const preimage = {
      schemaVersion: TASK_ADMISSION_DISPOSITION_SCHEMA_VERSION,
      issuer: "task_effect_admission" as const,
      operation: request.operation,
      consequenceClass,
      ingressId: request.ingressId,
      commandFingerprint: request.commandFingerprint,
      sourceScopeFingerprint,
    }
    return yield* Schema.decodeUnknownEffect(TaskAdmissionDispositionSchema)({
      ...preimage,
      dispositionRef: yield* fingerprint(
        "outer.task-effect-admission.disposition.v1",
        canonicalJson(preimage),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new TaskEffectAdmissionError({
            code: "operation_refused",
            message:
              "The host conversation disposition failed its Task contract.",
            cause,
          }),
      ),
    )
  })
}
