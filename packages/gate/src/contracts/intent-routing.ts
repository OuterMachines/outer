import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { TargetShareSpaceRefSchema } from "#target-share-space-ref.js"
import { Schema } from "effect"

export const INTENT_ROUTING_AUTHORITY_SCHEMA_VERSION =
  "intent-routing-authority.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const IntentRoutingAuthorityVersionField = {
  schemaVersion: Schema.Literal(INTENT_ROUTING_AUTHORITY_SCHEMA_VERSION),
} as const

// This is the canonical AuthoringAddressRef wire shape. It stays local to the
// carrier schema so the lower-level routing contract does not import the
// higher-level thread contract that already depends on Task placement.
const AuthoringAddressRefWireSchema = Schema.Struct({
  kind: Schema.Literal("authoring_address"),
  authoringAddressId: GatewayNonEmptyStringSchema.pipe(
    Schema.brand("AuthoringAddressId"),
  ),
})

export const DirectTaskIntentRoutingAuthoritySchema = Schema.Struct({
  ...IntentRoutingAuthorityVersionField,
  kind: Schema.Literal("direct_root"),
  rootRef: TaskRefSchema,
})

export const ExistingAuthoredSubmissionRoutingAuthoritySchema = Schema.Struct({
  ...IntentRoutingAuthorityVersionField,
  kind: Schema.Literal("existing_task"),
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
})

export const AuthoringAddressIntentRoutingAuthoritySchema = Schema.Struct({
  ...IntentRoutingAuthorityVersionField,
  kind: Schema.Literal("authoring_address"),
  authoringAddressRef: AuthoringAddressRefWireSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
})

export const IntentRoutingAuthoritySchema = Schema.Union([
  DirectTaskIntentRoutingAuthoritySchema,
  ExistingAuthoredSubmissionRoutingAuthoritySchema,
  AuthoringAddressIntentRoutingAuthoritySchema,
]).annotate({ identifier: "IntentRoutingAuthority" })
export type IntentRoutingAuthority = Schema.Schema.Type<
  typeof IntentRoutingAuthoritySchema
>

const ExistingTaskOrAddressIntentRoutingAuthoritySchema = Schema.Union([
  ExistingAuthoredSubmissionRoutingAuthoritySchema,
  AuthoringAddressIntentRoutingAuthoritySchema,
])

function authorityRootMismatch(
  rootId: string,
  authority: IntentRoutingAuthority,
): string | undefined {
  return authority.rootRef.taskId === rootId
    ? undefined
    : "Routing authority root Task identity does not match its carrier."
}

function authorityTaskMismatch(
  taskId: string,
  authority: Schema.Schema.Type<
    typeof ExistingTaskOrAddressIntentRoutingAuthoritySchema
  >,
): string | undefined {
  return authority.taskRef.taskId === taskId
    ? undefined
    : "Routing authority Task identity does not match its carrier."
}

const IntentRoutingScopeSharedFields = {
  ownerPrincipal: ContextIdentityRefSchema,
} as const

export const SpaceIntentRoutingScopeSchema = Schema.Struct({
  ...IntentRoutingScopeSharedFields,
  ownerPrincipal: OwnerPrincipalRefSchema,
  kind: Schema.Literal("space"),
  spaceRef: TargetShareSpaceRefSchema,
})

export const TaskIntentRoutingScopeSchema = Schema.Struct({
  ...IntentRoutingScopeSharedFields,
  kind: Schema.Literal("root"),
  spaceRef: TargetShareSpaceRefSchema,
  rootRef: TaskRefSchema,
  routingAuthority: IntentRoutingAuthoritySchema,
}).check(
  Schema.makeFilter((scope) =>
    authorityRootMismatch(scope.rootRef.taskId, scope.routingAuthority),
  ),
)

export const AuthoredSubmissionRoutingScopeSchema = Schema.Struct({
  ...IntentRoutingScopeSharedFields,
  kind: Schema.Literal("task"),
  spaceRef: TargetShareSpaceRefSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  routingAuthority: ExistingTaskOrAddressIntentRoutingAuthoritySchema,
}).check(
  Schema.makeFilter(
    (scope) =>
      authorityRootMismatch(scope.rootRef.taskId, scope.routingAuthority) ??
      authorityTaskMismatch(scope.taskRef.taskId, scope.routingAuthority),
  ),
)

const InteractionIntentRoutingScopeInteractionIdSchema = NonEmptyStringSchema

export const InteractionIntentRoutingScopeSchema = Schema.Struct({
  ...IntentRoutingScopeSharedFields,
  kind: Schema.Literal("interaction"),
  spaceRef: TargetShareSpaceRefSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  interactionId: InteractionIntentRoutingScopeInteractionIdSchema,
  routingAuthority: ExistingTaskOrAddressIntentRoutingAuthoritySchema,
}).check(
  Schema.makeFilter((scope) => {
    return (
      authorityRootMismatch(scope.rootRef.taskId, scope.routingAuthority) ??
      authorityTaskMismatch(scope.taskRef.taskId, scope.routingAuthority)
    )
  }),
)

const IntentOptionSelectionResponseOptionIdSchema = NonEmptyStringSchema

export const IntentOptionSelectionResponseSchema = Schema.Struct({
  kind: Schema.Literal("option_selection"),
  optionId: IntentOptionSelectionResponseOptionIdSchema,
  message: Schema.optional(NonEmptyStringSchema),
})

export const IntentStructuredInteractionResponseSchema = Schema.Struct({
  kind: Schema.Literal("structured"),
  value: JsonRecordSchema,
})

export const IntentFreeFormInteractionResponseSchema = Schema.Struct({
  kind: Schema.Literal("free_form"),
  text: NonEmptyStringSchema,
})

export const IntentInteractionResponseSchema = Schema.Union([
  IntentOptionSelectionResponseSchema,
  IntentStructuredInteractionResponseSchema,
  IntentFreeFormInteractionResponseSchema,
])
export type IntentInteractionResponse = Schema.Codec.Encoded<
  typeof IntentInteractionResponseSchema
>

export const IntentCreateTaskDirectiveSchema = Schema.Struct({
  kind: Schema.Literal("create_task"),
  spaceRef: TargetShareSpaceRefSchema,
})

export const IntentRouteToTaskDirectiveSchema = Schema.Struct({
  kind: Schema.Literal("route_to_root"),
  rootRef: TaskRefSchema,
  routingAuthority: IntentRoutingAuthoritySchema,
}).check(
  Schema.makeFilter((directive) =>
    authorityRootMismatch(directive.rootRef.taskId, directive.routingAuthority),
  ),
)

export const IntentBranchTaskDirectiveSchema = Schema.Struct({
  kind: Schema.Literal("branch_task"),
  rootRef: TaskRefSchema,
  parentTaskRef: TaskRefSchema,
  relation: Schema.Literals(["branch", "follow_up"]),
  routingAuthority: ExistingTaskOrAddressIntentRoutingAuthoritySchema,
}).check(
  Schema.makeFilter(
    (directive) =>
      authorityRootMismatch(
        directive.rootRef.taskId,
        directive.routingAuthority,
      ) ??
      authorityTaskMismatch(
        directive.parentTaskRef.taskId,
        directive.routingAuthority,
      ),
  ),
)

const IntentResumeInteractionDirectiveInteractionIdSchema = NonEmptyStringSchema

export const IntentResumeInteractionDirectiveSchema = Schema.Struct({
  kind: Schema.Literal("resume_interaction"),
  interactionId: IntentResumeInteractionDirectiveInteractionIdSchema,
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
  routingAuthority: ExistingTaskOrAddressIntentRoutingAuthoritySchema,
  response: IntentInteractionResponseSchema,
}).check(
  Schema.makeFilter(
    (directive) =>
      authorityRootMismatch(
        directive.rootRef.taskId,
        directive.routingAuthority,
      ) ??
      authorityTaskMismatch(
        directive.taskRef.taskId,
        directive.routingAuthority,
      ),
  ),
)

export const IntentRouteDirectiveSchema = Schema.Union([
  IntentCreateTaskDirectiveSchema,
  IntentRouteToTaskDirectiveSchema,
  IntentBranchTaskDirectiveSchema,
  IntentResumeInteractionDirectiveSchema,
]).annotate({ identifier: "IntentRouteDirective" })
export type IntentRouteDirective = Schema.Codec.Encoded<
  typeof IntentRouteDirectiveSchema
>

export const UserIntentRoutingSelectionSchema = Schema.Struct({
  kind: Schema.Literal("user"),
  directive: IntentRouteDirectiveSchema,
})

export const AutomaticIntentRoutingSelectionSchema = Schema.Struct({
  kind: Schema.Literal("automatic"),
})

export const IntentRoutingSelectionSchema = Schema.Union([
  UserIntentRoutingSelectionSchema,
  AutomaticIntentRoutingSelectionSchema,
])
export type IntentRoutingSelection = Schema.Codec.Encoded<
  typeof IntentRoutingSelectionSchema
>
