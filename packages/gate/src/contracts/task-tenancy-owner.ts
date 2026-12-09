import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import {
  type TaskRef,
  TaskRefSchema,
  taskRefsEqual,
} from "@outer/gate/contracts/task-refs"
import { type Effect, Context as EffectContext, Schema } from "effect"

export const TASK_TENANCY_OWNER_SCHEMA_VERSION =
  "task-tenancy-owner.v1" as const

const TaskTenancyOwnerNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

export const TaskTenancyOwnerBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TENANCY_OWNER_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
  ownerPrincipal: OwnerPrincipalRefSchema,
})
export type TaskTenancyOwnerBinding = Schema.Codec.Encoded<
  typeof TaskTenancyOwnerBindingSchema
>

export const TaskTenancyOwnerGetQuerySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TENANCY_OWNER_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
})
export type TaskTenancyOwnerGetQuery = Schema.Codec.Encoded<
  typeof TaskTenancyOwnerGetQuerySchema
>

export const TaskTenancyOwnerListQuerySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TENANCY_OWNER_SCHEMA_VERSION),
  ownerPrincipal: OwnerPrincipalRefSchema,
  spaceId: Schema.optional(Schema.String),
})
export type TaskTenancyOwnerListQuery = Schema.Codec.Encoded<
  typeof TaskTenancyOwnerListQuerySchema
>

export const TaskTenancyOwnerRootsQuerySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TENANCY_OWNER_SCHEMA_VERSION),
  rootRefs: Schema.Array(TaskRefSchema),
})
export type TaskTenancyOwnerRootsQuery = Schema.Codec.Encoded<
  typeof TaskTenancyOwnerRootsQuerySchema
>

export const TaskTenancyOwnerAssertQuerySchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TENANCY_OWNER_SCHEMA_VERSION),
  rootRef: TaskRefSchema,
  ownerPrincipal: OwnerPrincipalRefSchema,
})
export type TaskTenancyOwnerAssertQuery = Schema.Codec.Encoded<
  typeof TaskTenancyOwnerAssertQuerySchema
>

export const TaskTenancyOwnerFailureCodeSchema = Schema.Literals([
  "binding_missing",
  "binding_conflict",
  "owner_mismatch",
  "reassignment_forbidden",
  "authority_evidence_invalid",
  "persistence_failure",
])
export type TaskTenancyOwnerFailureCode = Schema.Schema.Type<
  typeof TaskTenancyOwnerFailureCodeSchema
>

export const TaskTenancyOwnerFailureSchema = Schema.Struct({
  _tag: Schema.Literal("TaskTenancyOwnerFailure"),
  code: TaskTenancyOwnerFailureCodeSchema,
  message: TaskTenancyOwnerNonEmptyStringSchema,
  rootRef: Schema.optional(TaskRefSchema),
  expectedOwnerPrincipal: Schema.optional(OwnerPrincipalRefSchema),
  actualOwnerPrincipal: Schema.optional(OwnerPrincipalRefSchema),
})
export type TaskTenancyOwnerFailure = Schema.Codec.Encoded<
  typeof TaskTenancyOwnerFailureSchema
>

function versionedDecoder<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(input: { readonly schema: S; readonly schemaName: string }) {
  return decodeUnknownSyncWithVersionGuard({
    ...input,
    supportedVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
  })
}

export const decodeTaskTenancyOwnerBinding = versionedDecoder({
  schema: TaskTenancyOwnerBindingSchema,
  schemaName: "TaskTenancyOwnerBinding",
})
export const decodeTaskTenancyOwnerGetQuery = versionedDecoder({
  schema: TaskTenancyOwnerGetQuerySchema,
  schemaName: "TaskTenancyOwnerGetQuery",
})
export const decodeTaskTenancyOwnerListQuery = versionedDecoder({
  schema: TaskTenancyOwnerListQuerySchema,
  schemaName: "TaskTenancyOwnerListQuery",
})
export const decodeTaskTenancyOwnerRootsQuery = versionedDecoder({
  schema: TaskTenancyOwnerRootsQuerySchema,
  schemaName: "TaskTenancyOwnerRootsQuery",
})
export const decodeTaskTenancyOwnerAssertQuery = versionedDecoder({
  schema: TaskTenancyOwnerAssertQuerySchema,
  schemaName: "TaskTenancyOwnerAssertQuery",
})

export type TaskTenancyOwnerQueryApi = {
  readonly get: (
    query: TaskTenancyOwnerGetQuery,
  ) => Effect.Effect<TaskTenancyOwnerBinding | null, TaskTenancyOwnerFailure>
  readonly require: (
    query: TaskTenancyOwnerGetQuery,
  ) => Effect.Effect<TaskTenancyOwnerBinding, TaskTenancyOwnerFailure>
  readonly listByOwner: (
    query: TaskTenancyOwnerListQuery,
  ) => Effect.Effect<
    ReadonlyArray<TaskTenancyOwnerBinding>,
    TaskTenancyOwnerFailure
  >
  readonly listByRoots: (
    query: TaskTenancyOwnerRootsQuery,
  ) => Effect.Effect<
    ReadonlyArray<TaskTenancyOwnerBinding>,
    TaskTenancyOwnerFailure
  >
  readonly assertOwner: (
    query: TaskTenancyOwnerAssertQuery,
  ) => Effect.Effect<TaskTenancyOwnerBinding, TaskTenancyOwnerFailure>
}

export class TaskTenancyOwnerQueryService extends EffectContext.Service<
  TaskTenancyOwnerQueryService,
  TaskTenancyOwnerQueryApi
>()("@outer/gate/TaskTenancyOwnerQueryService") {}

export type TaskTenancyOwnerAtomicParticipant = {
  readonly get: TaskTenancyOwnerQueryApi["get"]
  readonly assertOwner: TaskTenancyOwnerQueryApi["assertOwner"]
}

export type TaskTenancyOwnerAtomicParticipantFactory<Transaction> = {
  readonly forTransaction: (
    transaction: Transaction,
  ) => TaskTenancyOwnerAtomicParticipant
}

export function taskTenancyOwnerMatches(
  binding: TaskTenancyOwnerBinding,
  rootRef: TaskRef,
  ownerPrincipal: OwnerPrincipalRef,
): boolean {
  if (!taskRefsEqual(binding.rootRef, rootRef)) return false
  const actual = binding.ownerPrincipal
  if (actual.kind !== ownerPrincipal.kind) return false
  return actual.kind === "context_identity" &&
    ownerPrincipal.kind === "context_identity"
    ? actual.contextIdentityId === ownerPrincipal.contextIdentityId
    : actual.kind === "collective" && ownerPrincipal.kind === "collective"
      ? actual.collectiveContextId === ownerPrincipal.collectiveContextId
      : false
}
