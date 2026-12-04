import {
  CollectiveTaskProvisionSchema,
  type CollectiveTaskProvision,
} from "@outer/gate/contracts/collective-authority"
import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import { GatewayContentAddressSchema } from "@outer/gate/contracts"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  SpaceLawFrontierCommitmentSchema,
  SpaceRecoveryAuthorityRefSchema,
} from "@outer/gate/contracts/space"
import { TargetShareSpaceRefSchema } from "@outer/gate/contracts/target-share"
import {
  TaskIdSchema,
  type TaskIdentityContext,
} from "@outer/gate/contracts/task"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  ContextTaskProvisionSchema,
  type ContextTaskProvision,
} from "#outer/roots/context-task-provision-contract"

const CanonicalIdentifierSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u),
  Schema.isMaxLength(512),
)
const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const SpaceTimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const epoch = Date.parse(value)
    return Number.isFinite(epoch) && new Date(epoch).toISOString() === value
      ? undefined
      : "Task-seat birth requires a canonical UTC millisecond timestamp."
  }),
)

export const TASK_SEAT_RECORD_SCHEMA_VERSION = "task-record.v1" as const
export const TaskSeatBirthAdmissionFields = {
  taskId: TaskIdSchema,
  taskIdentity: Schema.Struct({
    personId: NonEmptyStringSchema,
    spaceId: NonEmptyStringSchema,
  }),
  ownerPrincipal: ContextIdentityOwnerPrincipalRefSchema,
  ownerContext: ContextIdentityRefSchema,
  admissionFingerprint: GatewayContentAddressSchema,
  replayKey: CanonicalIdentifierSchema,
  acceptedAt: SpaceTimestampSchema,
}

const TaskSeatBirthSpaceFields = {
  scope: Schema.Struct({
    kind: Schema.Literal("space"),
    space: TargetShareSpaceRefSchema,
  }),
  lawFrontier: SpaceLawFrontierCommitmentSchema,
  spaceRecoveryAuthority: SpaceRecoveryAuthorityRefSchema,
}

export const COLLECTIVE_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION =
  "collective-task-seat-birth-admission.v1" as const

const CollectiveTaskSeatBirthAdmissionSchema = Schema.Struct({
  ...TaskSeatBirthAdmissionFields,
  schemaVersion: Schema.Literal(
    COLLECTIVE_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION,
  ),
  ownerPrincipal: CollectiveContextRefSchema,
  ownerContext: CollectiveContextRefSchema,
  actingPrincipal: ContextIdentityRefSchema,
  space: Schema.Struct({
    ...TaskSeatBirthSpaceFields,
    provisionWitness: CollectiveTaskProvisionSchema,
  }),
}).check(
  Schema.makeFilter((admission) => {
    const witness = admission.space.provisionWitness.declaration
    return admission.ownerPrincipal.collectiveContextId ===
      admission.ownerContext.collectiveContextId &&
      admission.ownerPrincipal.collectiveContextId ===
        witness.owner.collectiveContextId &&
      admission.actingPrincipal.contextIdentityId ===
        witness.actor.contextIdentityId &&
      admission.taskId === witness.taskId &&
      admission.admissionFingerprint === witness.admissionFingerprint &&
      admission.space.scope.space.spaceId === witness.spaceId &&
      canonicalJson(admission.space.lawFrontier) ===
        canonicalJson(witness.lawFrontier) &&
      canonicalJson(admission.space.spaceRecoveryAuthority) ===
        canonicalJson(witness.recoveryAuthority)
      ? undefined
      : "Collective Task birth must bind its actual owner, actor, Task provision and exact space."
  }),
)
export const CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION =
  "context-law-task-seat-birth-admission.v1"

export const ContextLawTaskSeatBirthAdmissionSchema = Schema.Struct({
  ...TaskSeatBirthAdmissionFields,
  schemaVersion: Schema.Literal(
    CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION,
  ),
  actingPrincipal: ContextIdentityRefSchema,
  space: Schema.Struct({
    ...TaskSeatBirthSpaceFields,
    provisionWitness: ContextTaskProvisionSchema,
  }),
}).check(
  Schema.makeFilter((admission) => {
    const declaration = admission.space.provisionWitness.declaration
    return canonicalJson(admission.ownerPrincipal) ===
      canonicalJson(declaration.owner) &&
      canonicalJson(admission.ownerContext) ===
        canonicalJson(declaration.owner) &&
      canonicalJson(admission.actingPrincipal) ===
        canonicalJson(declaration.actor) &&
      admission.taskId === declaration.taskId &&
      admission.admissionFingerprint === declaration.admissionFingerprint &&
      admission.space.scope.space.spaceId === declaration.spaceId &&
      canonicalJson(admission.space.lawFrontier) ===
        canonicalJson(declaration.lawFrontier) &&
      canonicalJson(admission.space.spaceRecoveryAuthority) ===
        canonicalJson(declaration.recoveryAuthority)
      ? undefined
      : "Context Task birth must preserve its original owner, authenticated actor and exact signed root Task and space provision."
  }),
)

export const TaskSeatBirthAdmissionSchema = Schema.Union([
  CollectiveTaskSeatBirthAdmissionSchema,
  ContextLawTaskSeatBirthAdmissionSchema,
])

export type TaskSeatBirthAdmission = Schema.Schema.Type<
  typeof TaskSeatBirthAdmissionSchema
>

export const decodeTaskSeatBirthAdmission = Schema.decodeUnknownEffect(
  TaskSeatBirthAdmissionSchema,
  { onExcessProperty: "error" },
)

export function taskSeatBirthHash(
  namespace: string,
  ...parts: ReadonlyArray<string>
) {
  return durableIdentityDigest(namespace, parts)
}

function normalizedTaskIdentity(identity: TaskIdentityContext) {
  return {
    personId: identity.personId,
    spaceId: identity.spaceId,
  }
}

export function makeCollectiveTaskSeatBirthAdmission(input: {
  readonly taskIdentity: TaskIdentityContext
  readonly witness: CollectiveTaskProvision
  readonly acceptedAt: string
}) {
  return Effect.gen(function* () {
    const declaration = input.witness.declaration
    const taskIdentity = normalizedTaskIdentity(input.taskIdentity)
    const replayDigest = yield* taskSeatBirthHash(
      "outer.collective-task-seat-birth.replay.v1",
      declaration.taskId,
      canonicalJson(taskIdentity),
      input.witness.witnessDigest,
      input.acceptedAt,
    )
    return yield* Schema.decodeUnknownEffect(
      CollectiveTaskSeatBirthAdmissionSchema,
    )(
      {
        schemaVersion: COLLECTIVE_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION,
        taskId: declaration.taskId,
        taskIdentity,
        ownerPrincipal: declaration.owner,
        ownerContext: declaration.owner,
        actingPrincipal: declaration.actor,
        admissionFingerprint: declaration.admissionFingerprint,
        acceptedAt: input.acceptedAt,
        replayKey: `task-seat-birth:sha256:${replayDigest}`,
        space: {
          scope: {
            kind: "space",
            space: { kind: "space", spaceId: declaration.spaceId },
          },
          lawFrontier: declaration.lawFrontier,
          spaceRecoveryAuthority: declaration.recoveryAuthority,
          provisionWitness: input.witness,
        },
      },
      { onExcessProperty: "error" },
    )
  })
}

export function makeContextLawTaskSeatBirthAdmission(input: {
  readonly taskIdentity: TaskIdentityContext
  readonly witness: ContextTaskProvision
  readonly acceptedAt: string
}) {
  return Effect.gen(function* () {
    const declaration = input.witness.declaration
    const taskIdentity = normalizedTaskIdentity(input.taskIdentity)
    const replayDigest = yield* taskSeatBirthHash(
      "outer.context-law-task-seat-birth.replay.v1",
      declaration.taskId,
      canonicalJson(taskIdentity),
      input.witness.witnessDigest,
      input.acceptedAt,
    )
    return yield* Schema.decodeUnknownEffect(
      ContextLawTaskSeatBirthAdmissionSchema,
      { onExcessProperty: "error" },
    )({
      schemaVersion: CONTEXT_LAW_TASK_SEAT_BIRTH_ADMISSION_SCHEMA_VERSION,
      taskId: declaration.taskId,
      taskIdentity,
      ownerPrincipal: declaration.owner,
      ownerContext: declaration.owner,
      actingPrincipal: declaration.actor,
      admissionFingerprint: declaration.admissionFingerprint,
      acceptedAt: input.acceptedAt,
      replayKey: `task-seat-birth:sha256:${replayDigest}`,
      space: {
        scope: {
          kind: "space",
          space: { kind: "space", spaceId: declaration.spaceId },
        },
        lawFrontier: declaration.lawFrontier,
        spaceRecoveryAuthority: declaration.recoveryAuthority,
        provisionWitness: input.witness,
      },
    })
  })
}
