import { TaskPlaceBindingSchema } from "@outer/gate/contracts/place"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  RuntimePackChildEnvironmentDeclarationListSchema,
  RuntimePackGrantOwnerSchema,
  RuntimePackRequirementProjectionSchema,
} from "@outer/gate/contracts/runtime-packs"
import { Schema } from "effect"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

export const RuntimePackSurfaceOperationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("runtime_pack_operation_open"),
    ownerPrincipal: OwnerPrincipalRefSchema,
    owner: RuntimePackGrantOwnerSchema,
    requirements: Schema.Array(RuntimePackRequirementProjectionSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(256),
    ),
    trigger: Schema.Literals([
      "computer-boot",
      "composition-change",
      "bundle-lifecycle",
      "policy-change",
      "attestation-change",
      "revocation",
      "operation-admission",
      "repair",
      "reconcile",
    ]),
    state: Schema.optional(Schema.Literals(["live", "recovery"])),
    childEnvironment: Schema.optional(
      RuntimePackChildEnvironmentDeclarationListSchema,
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("runtime_pack_operation_call"),
    taskPlaceBinding: Schema.optional(TaskPlaceBindingSchema),
    ownerPrincipal: OwnerPrincipalRefSchema,
    owner: RuntimePackGrantOwnerSchema,
    operationLeaseRef: NonEmptyString,
    brokerRequestId: NonEmptyString,
    operation: Schema.Literals([
      "execute",
      "openSession",
      "writeSession",
      "pollSession",
      "signalSession",
      "closeSession",
      "locate",
    ]),
    request: Schema.Unknown,
  }),
  Schema.Struct({
    kind: Schema.Literal("runtime_pack_operation_release"),
    ownerPrincipal: OwnerPrincipalRefSchema,
    owner: RuntimePackGrantOwnerSchema,
    operationLeaseRef: NonEmptyString,
  }),
])
export type RuntimePackSurfaceOperation = Schema.Schema.Type<
  typeof RuntimePackSurfaceOperationSchema
>
