import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Predicate, Schema } from "effect"
import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
} from "@outer/gate/contracts/common"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"

/**
 * Workspace contracts describe Outer's generic access-root ABI.
 *
 * Distro owns policy, persistence, and sandbox materialization. Plugins and
 * feature packages only provide generic source/producer metadata; core
 * workspace logic must never import or special-case a concrete plugin.
 */

const WorkspaceNullableStringSchema = Schema.NullOr(Schema.String)
const WorkspaceNullableSiteRefSchema = Schema.NullOr(ComputerIdentityRefSchema)

export const WorkspaceAccessModeSchema = Schema.Literals(["read", "readwrite"])

export const WorkspaceRootRoleSchema = Schema.Literals([
  "primary",
  "additional",
  "system",
])

export const WorkspaceGrantScopeSchema = Schema.Literals([
  "space",
  "thread",
  "run",
  "service",
  "plugin",
])

export const WorkspaceGrantStatusSchema = Schema.Literals([
  "active",
  "revoked",
  "expired",
])

export const WorkspaceGrantSourceKindSchema = Schema.Literals([
  "folder_workspace",
  "runtime_declaration",
  "permission_grant",
  "thread_file_store",
  "upload",
  "continuation_artifact",
  "service_mount",
  "plugin_mount",
  "run_scoped_skill",
  "system_workspace_extra",
  "system_workspace_processor",
  "system_exchange",
])

export const WorkspaceProducerKindSchema = Schema.Literals([
  "core",
  "service",
  "plugin",
])

export const WorkspaceStrategyRefusalReasonSchema = Schema.Literals([
  "strategy_unknown",
  "strategy_ambiguous",
])
export type WorkspaceStrategyRefusalReason = Schema.Schema.Type<
  typeof WorkspaceStrategyRefusalReasonSchema
>

export const WorkspaceStrategyRefusalSchema = Schema.Struct({
  reason: WorkspaceStrategyRefusalReasonSchema,
  requested: GatewayNonEmptyStringSchema,
  available: Schema.Array(GatewayNonEmptyStringSchema),
  detail: GatewayNonEmptyStringSchema,
})
export type WorkspaceStrategyRefusal = Schema.Schema.Type<
  typeof WorkspaceStrategyRefusalSchema
>

export function workspaceStrategyRefusal(
  requested: string,
): WorkspaceStrategyRefusal {
  return {
    reason: "strategy_unknown",
    requested,
    available: [],
    detail: `"${requested}" is not a workspace strategy this build provides.`,
  }
}

export class WorkspaceStrategyRefusedError extends Error {
  readonly refusal: WorkspaceStrategyRefusal
  constructor(refusal: WorkspaceStrategyRefusal) {
    super(refusal.detail)
    this.name = "WorkspaceStrategyRefusedError"
    this.refusal = refusal
  }
}

export const WorkspaceClaimSchema = Schema.Null
export type WorkspaceClaim = Schema.Schema.Type<typeof WorkspaceClaimSchema>

export const ATTEMPT_INPUT_WORKSPACE_ISOLATION_KEY = "workspaceIsolation"

export type DeclaredWorkspaceStrategy =
  | { readonly kind: "undeclared" }
  | { readonly kind: "declared"; readonly claim: WorkspaceClaim }
  | { readonly kind: "unavailable"; readonly refusal: WorkspaceStrategyRefusal }

function renderDeclaredWorkspaceStrategy(value: GatewayUnknownValue): string {
  if (typeof value === "string")
    return value.trim() ? value : "(empty workspace strategy)"
  const rendered = (() => {
    try {
      return JSON.stringify(value) ?? String(value)
    } catch {
      return String(value)
    }
  })()
  return rendered.trim() ? rendered : "(empty workspace strategy)"
}

export function declaredWorkspaceStrategy(
  input: GatewayUnknownValue,
): DeclaredWorkspaceStrategy {
  if (!Predicate.isObject(input)) {
    return { kind: "undeclared" }
  }
  const declared = input[ATTEMPT_INPUT_WORKSPACE_ISOLATION_KEY]
  if (declared === undefined) return { kind: "undeclared" }
  if (declared === null) return { kind: "declared", claim: null }
  return {
    kind: "unavailable",
    refusal: workspaceStrategyRefusal(
      renderDeclaredWorkspaceStrategy(declared),
    ),
  }
}

const WorkspaceProducerIdSchema = WorkspaceNullableStringSchema
const WorkspaceRunIdSchema = WorkspaceNullableStringSchema
const WorkspaceSourceIdSchema = WorkspaceNullableStringSchema
const WorkspaceSpaceIdSchema = GatewayNonEmptyStringSchema
const WorkspaceThreadIdSchema = WorkspaceNullableStringSchema
const WorkspacePersonIdSchema = GatewayNonEmptyStringSchema

export const WorkspaceAccessGrantSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  personId: WorkspacePersonIdSchema,
  spaceId: WorkspaceSpaceIdSchema,
  siteRef: WorkspaceNullableSiteRefSchema,
  threadId: WorkspaceThreadIdSchema,
  runId: WorkspaceRunIdSchema,
  scope: WorkspaceGrantScopeSchema,
  rootRole: WorkspaceRootRoleSchema,
  sourceKind: WorkspaceGrantSourceKindSchema,
  sourceId: WorkspaceSourceIdSchema,
  producerKind: Schema.NullOr(WorkspaceProducerKindSchema),
  producerId: WorkspaceProducerIdSchema,
  hostPath: GatewayNonEmptyStringSchema,
  canonicalHostPath: GatewayNonEmptyStringSchema,
  targetPath: WorkspaceNullableStringSchema,
  accessMode: WorkspaceAccessModeSchema,
  permissionPattern: WorkspaceNullableStringSchema,
  restartRequired: Schema.Boolean,
  status: WorkspaceGrantStatusSchema,
  createdAt: GatewayNonEmptyStringSchema,
  updatedAt: GatewayNonEmptyStringSchema,
  expiresAt: WorkspaceNullableStringSchema,
  revokedAt: WorkspaceNullableStringSchema,
  metadata: GatewayOptionalRecordSchema,
})
const WorkspaceOptionalProducerIdSchema = Schema.optional(
  WorkspaceNullableStringSchema,
)
const WorkspaceOptionalRunIdSchema = Schema.optional(
  WorkspaceNullableStringSchema,
)
const WorkspaceOptionalSourceIdSchema = Schema.optional(
  WorkspaceNullableStringSchema,
)
const WorkspaceOptionalThreadIdSchema = Schema.optional(
  WorkspaceNullableStringSchema,
)

export const WorkspaceAccessGrantCreateInputSchema = Schema.Struct({
  id: Schema.optional(GatewayNonEmptyStringSchema),
  personId: WorkspacePersonIdSchema,
  spaceId: WorkspaceSpaceIdSchema,
  siteRef: Schema.optional(WorkspaceNullableSiteRefSchema),
  threadId: WorkspaceOptionalThreadIdSchema,
  sessionId: Schema.optional(Schema.Never),
  runId: WorkspaceOptionalRunIdSchema,
  scope: WorkspaceGrantScopeSchema,
  rootRole: WorkspaceRootRoleSchema,
  sourceKind: WorkspaceGrantSourceKindSchema,
  sourceId: WorkspaceOptionalSourceIdSchema,
  producerKind: Schema.optional(Schema.NullOr(WorkspaceProducerKindSchema)),
  producerId: WorkspaceOptionalProducerIdSchema,
  hostPath: GatewayNonEmptyStringSchema,
  targetPath: Schema.optional(WorkspaceNullableStringSchema),
  accessMode: WorkspaceAccessModeSchema,
  permissionPattern: Schema.optional(WorkspaceNullableStringSchema),
  restartRequired: Schema.optional(Schema.Boolean),
  expiresAt: Schema.optional(WorkspaceNullableStringSchema),
  metadata: GatewayOptionalRecordSchema,
})
const WorkspaceOptionalSpaceIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const WorkspaceOptionalPersonIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const WorkspaceGrantListInputSchema = Schema.Struct({
  personId: WorkspaceOptionalPersonIdSchema,
  spaceId: WorkspaceOptionalSpaceIdSchema,
  threadId: WorkspaceOptionalThreadIdSchema,
  sessionId: Schema.optional(Schema.Never),
  runId: WorkspaceOptionalRunIdSchema,
  scope: Schema.optional(WorkspaceGrantScopeSchema),
  sourceKind: Schema.optional(WorkspaceGrantSourceKindSchema),
  status: Schema.optional(WorkspaceGrantStatusSchema),
  siteRef: Schema.optional(WorkspaceNullableSiteRefSchema),
  includeExpired: Schema.optional(Schema.Boolean),
})
const WorkspaceGrantIdSchema = GatewayNonEmptyStringSchema

export const WorkspaceGrantRevokeInputSchema = Schema.Struct({
  grantId: WorkspaceGrantIdSchema,
  revokedAt: Schema.optional(GatewayNonEmptyStringSchema),
})

export const WorkspaceEffectiveAccessRootSchema = Schema.Struct({
  grantId: WorkspaceGrantIdSchema,
  personId: WorkspacePersonIdSchema,
  spaceId: WorkspaceSpaceIdSchema,
  siteRef: WorkspaceNullableSiteRefSchema,
  threadId: WorkspaceThreadIdSchema,
  runId: WorkspaceRunIdSchema,
  scope: WorkspaceGrantScopeSchema,
  rootRole: WorkspaceRootRoleSchema,
  sourceKind: WorkspaceGrantSourceKindSchema,
  sourceId: WorkspaceSourceIdSchema,
  producerKind: Schema.NullOr(WorkspaceProducerKindSchema),
  producerId: WorkspaceProducerIdSchema,
  hostPath: GatewayNonEmptyStringSchema,
  canonicalHostPath: GatewayNonEmptyStringSchema,
  targetPath: WorkspaceNullableStringSchema,
  accessMode: WorkspaceAccessModeSchema,
  readonly: Schema.Boolean,
  permissionPattern: WorkspaceNullableStringSchema,
  restartRequired: Schema.Boolean,
})

export const WorkspaceResolveInputSchema = Schema.Struct({
  personId: WorkspacePersonIdSchema,
  spaceId: WorkspaceSpaceIdSchema,
  siteRef: Schema.optional(WorkspaceNullableSiteRefSchema),
  threadId: WorkspaceOptionalThreadIdSchema,
  sessionId: Schema.optional(Schema.Never),
  runId: WorkspaceOptionalRunIdSchema,
})

export const WorkspaceEffectiveStateSchema = Schema.Struct({
  personId: WorkspacePersonIdSchema,
  spaceId: WorkspaceSpaceIdSchema,
  siteRef: WorkspaceNullableSiteRefSchema,
  threadId: WorkspaceThreadIdSchema,
  runId: WorkspaceRunIdSchema,
  executionCwd: WorkspaceNullableStringSchema,
  primaryAccessRoot: Schema.NullOr(WorkspaceEffectiveAccessRootSchema),
  accessRoots: Schema.Array(WorkspaceEffectiveAccessRootSchema),
  resolvedAt: GatewayNonEmptyStringSchema,
})

export const WorkspaceReflectionInputSchema = WorkspaceResolveInputSchema

export const WorkspaceReflectionRootSchema = Schema.Struct({
  root: WorkspaceEffectiveAccessRootSchema,
  origin: Schema.Struct({
    sourceKind: WorkspaceGrantSourceKindSchema,
    sourceId: WorkspaceSourceIdSchema,
    producerKind: Schema.NullOr(WorkspaceProducerKindSchema),
    producerId: WorkspaceProducerIdSchema,
  }),
  materialization: Schema.optional(
    Schema.Struct({
      targetPath: WorkspaceNullableStringSchema,
      readonly: Schema.Boolean,
    }),
  ),
})

export const WorkspaceReflectionSchema = Schema.Struct({
  state: WorkspaceEffectiveStateSchema,
  roots: Schema.Array(WorkspaceReflectionRootSchema),
  grants: Schema.Array(WorkspaceAccessGrantSchema),
})

export const WorkspaceDeniedAccessExplanationSchema = Schema.Struct({
  personId: WorkspacePersonIdSchema,
  spaceId: WorkspaceSpaceIdSchema,
  siteRef: WorkspaceNullableSiteRefSchema,
  threadId: WorkspaceThreadIdSchema,
  runId: WorkspaceRunIdSchema,
  requestedPath: GatewayNonEmptyStringSchema,
  reason: GatewayNonEmptyStringSchema,
  nearestRoots: Schema.Array(WorkspaceEffectiveAccessRootSchema),
})

export const WorkspaceServiceErrorSchema = Schema.Struct({
  code: Schema.Literals([
    "workspace_invalid_request",
    "workspace_invalid_path",
    "workspace_access_denied",
    "workspace_not_found",
    "workspace_storage_error",
  ]),
  message: GatewayNonEmptyStringSchema,
  details: GatewayOptionalRecordSchema,
})

export type WorkspaceAccessMode = Schema.Schema.Type<
  typeof WorkspaceAccessModeSchema
>
export type WorkspaceRootRole = Schema.Schema.Type<
  typeof WorkspaceRootRoleSchema
>
export type WorkspaceGrantScope = Schema.Schema.Type<
  typeof WorkspaceGrantScopeSchema
>
export type WorkspaceGrantStatus = Schema.Schema.Type<
  typeof WorkspaceGrantStatusSchema
>
export type WorkspaceGrantSourceKind = Schema.Schema.Type<
  typeof WorkspaceGrantSourceKindSchema
>
export type WorkspaceProducerKind = Schema.Schema.Type<
  typeof WorkspaceProducerKindSchema
>
export type WorkspaceAccessGrant = Schema.Schema.Type<
  typeof WorkspaceAccessGrantSchema
>
export type WorkspaceAccessGrantCreateInput = Schema.Schema.Type<
  typeof WorkspaceAccessGrantCreateInputSchema
>
export type WorkspaceGrantListInput = Schema.Schema.Type<
  typeof WorkspaceGrantListInputSchema
>
export type WorkspaceGrantRevokeInput = Schema.Schema.Type<
  typeof WorkspaceGrantRevokeInputSchema
>
export type WorkspaceEffectiveAccessRoot = Schema.Schema.Type<
  typeof WorkspaceEffectiveAccessRootSchema
>
export type WorkspaceResolveInput = Schema.Schema.Type<
  typeof WorkspaceResolveInputSchema
>
export type WorkspaceEffectiveState = Schema.Schema.Type<
  typeof WorkspaceEffectiveStateSchema
>
export type WorkspaceReflectionInput = Schema.Schema.Type<
  typeof WorkspaceReflectionInputSchema
>
export type WorkspaceReflectionRoot = Schema.Schema.Type<
  typeof WorkspaceReflectionRootSchema
>
export type WorkspaceReflection = Schema.Schema.Type<
  typeof WorkspaceReflectionSchema
>
export type WorkspaceDeniedAccessExplanation = Schema.Schema.Type<
  typeof WorkspaceDeniedAccessExplanationSchema
>
export type WorkspaceServiceError = Schema.Schema.Type<
  typeof WorkspaceServiceErrorSchema
>
