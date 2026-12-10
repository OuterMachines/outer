import {
  SpaceCallableInventorySchema,
  SpaceModuleCallableAdmissionReplaceMutationSchema,
} from "@outer/gate/contracts/callable-admission"
import type { GatewayRecord } from "#common.js"
import {
  SpacePlaceAttachmentSchema,
  SpacePlacesSchema,
} from "@outer/gate/contracts/space-places"
import {
  PlaceIdSchema,
  TaskPlaceRequestEntrySchema,
} from "@outer/gate/contracts/place"
import { ManagerComputersSchema } from "@outer/gate/contracts/manager-computers"
import { FolderInstructionsMaxBytesSchema } from "@outer/gate/contracts/folder-instructions"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import {
  SpaceExecutionCatalogSchema,
  SpaceExecutionDefaultsSchema,
  ExecutionSelectionTupleSchema,
} from "@outer/gate/contracts/execution-selection"
import { PersonalRootTreeProjectionSchema } from "@outer/gate/contracts/space-refs"
import { SpaceSharedRoomSummarySchema } from "@outer/gate/contracts/shared-spaces"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  type RetentionDeleteSpaceInput,
  type RetentionDeletionPreviewInput,
  type RetentionJob,
  SpaceRetentionPolicySchema,
  type SpaceRetentionPreview,
  type SpaceRetentionStatus,
} from "@outer/gate/contracts/retention"
import { Context as EffectContext, Schema } from "effect"
import type { GatewayServiceEffect } from "#common.js"
import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
  GatewayRecordSchema,
} from "#common.js"

import {
  McpPromptDefinitionSchema,
  McpResourceDefinitionSchema,
  McpServerCapabilitiesSchema,
  McpToolDefinitionSchema,
} from "#mcp.js"
import {
  PreparedSkillEntrySchema,
  PreparedSkillRegistryDiagnosticSchema,
} from "#prepared-skill.js"

/**
 * Space contracts describe the namespace ABI.
 *
 * They expose space records, settings, and effective projections. Space
 * composition, capability projection, and runner materialization live in distro.
 */

const SpaceNullableStringSchema = Schema.NullOr(Schema.String)
const SpacesOptionalPluginIdSchema = Schema.optional(SpaceNullableStringSchema)
const SpacesOptionalProviderIdSchema = Schema.optional(
  SpaceNullableStringSchema,
)
const SpacesOptionalServiceIdSchema = Schema.optional(SpaceNullableStringSchema)

export const SpaceAccessVisibilitySchema = Schema.Literals([
  "private",
  "collective-internal",
  "shared",
])
export type SpaceAccessVisibility = Schema.Schema.Type<
  typeof SpaceAccessVisibilitySchema
>

export const SpaceSandboxSummarySchema = Schema.Struct({
  status: Schema.String,
  serviceId: SpacesOptionalServiceIdSchema,
  pluginKey: Schema.optional(SpaceNullableStringSchema),
  pluginId: SpacesOptionalPluginIdSchema,
  providerId: SpacesOptionalProviderIdSchema,
  displayName: Schema.optional(SpaceNullableStringSchema),
  available: Schema.optional(Schema.Boolean),
  reason: Schema.optional(SpaceNullableStringSchema),
})
const SpacesSpaceSlugSchema = GatewayNonEmptyStringSchema
const SpacesActiveThreadIdSchema = SpaceNullableStringSchema
const SpacesSlugSchema = GatewayNonEmptyStringSchema

export const SpaceWorkspaceSummarySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("managed"),
  }),
  Schema.Struct({
    kind: Schema.Literal("explicit"),
    path: GatewayNonEmptyStringSchema,
  }),
])
export type SpaceWorkspaceSummary = Schema.Schema.Type<
  typeof SpaceWorkspaceSummarySchema
>

export const SpaceSpeakerIdentitySchema = Schema.Struct({
  name: Schema.NullOr(GatewayNonEmptyStringSchema),
  avatar: Schema.NullOr(Schema.String),
})

export const SpaceIdentityPatchSchema = Schema.Struct({
  displayName: Schema.optional(GatewayNonEmptyStringSchema),
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
  speakerIdentity: Schema.optional(SpaceSpeakerIdentitySchema),
})

export const SpaceSummarySchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  ownerPrincipal: OwnerPrincipalRefSchema,
  slug: SpacesSlugSchema,
  displayName: Schema.String,
  description: SpaceNullableStringSchema,
  spaceAvatar: Schema.optional(SpaceNullableStringSchema),
  speakerIdentity: Schema.optional(SpaceSpeakerIdentitySchema),
  spaceColor: Schema.optional(SpaceNullableStringSchema),
  workspaceMode: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.optional(Schema.String),
  activeThreadId: SpacesActiveThreadIdSchema,
  workspace: SpaceWorkspaceSummarySchema,
  sandbox: SpaceSandboxSummarySchema,
  workspaceProviderId: Schema.optional(
    Schema.NullOr(GatewayNonEmptyStringSchema),
  ),
  places: Schema.optional(Schema.NullOr(SpacePlacesSchema)),
  sharedRoom: Schema.optional(SpaceSharedRoomSummarySchema),
})

/**
 * Stable owner authority for one Space operation. The local authentication ID
 * is only the binding input; `actingPrincipal` is the product identity and the
 * two values must be verified against the normalized context binding before
 * Space state is read or changed.
 */
export const SpaceOperationContextSchema = Schema.Struct({
  actingPrincipal: ContextIdentityRefSchema,
  madeByAppConnectionId: Schema.optional(GatewayNonEmptyStringSchema),
  actingAttemptId: Schema.optional(GatewayNonEmptyStringSchema),
})

export const SpaceModelDescriptorSchema = Schema.Struct({
  providerID: GatewayNonEmptyStringSchema,
  modelID: GatewayNonEmptyStringSchema,
})

const SpacesOptionalSlugSchema = Schema.optional(GatewayNonEmptyStringSchema)

export const SpaceCreateInputSchema = Schema.Struct({
  slug: SpacesOptionalSlugSchema,
  displayName: Schema.optional(GatewayNonEmptyStringSchema),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceMode: Schema.optional(Schema.String),
  workingDirectory: Schema.optional(Schema.NullOr(Schema.String)),
  settings: GatewayOptionalRecordSchema,
  parentSpaceId: Schema.optional(GatewayNonEmptyStringSchema),
  agentPlugins: Schema.optional(
    Schema.Array(GatewayNonEmptyStringSchema).annotate({
      description:
        "Product plugins to enable in the new Space as it is made, beside the default ones: each must be one the product offers that provides a harness, a model access provider or a credential registry. Any other id refuses the create and no Space is made. Without a harness among them the Space takes no Task that needs one until a harness is enabled in it.",
    }),
  ),
  spacePlugins: Schema.optional(
    Schema.Array(GatewayNonEmptyStringSchema).annotate({
      description:
        "The Space plugins the new Space starts with, in place of the product's default ones: each must be one the product offers in the Space role. Any other id refuses the create and no Space is made. Left out, the Space starts with the product's default Space plugins.",
    }),
  ),
  agentId: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The person's agent the new Space uses: its harnesses, models, default, approval, voice and dictation. An id the person has no agent for refuses the create.",
  }),
})

export const SpaceUpdateInputSchema = Schema.Struct({
  ...SpaceIdentityPatchSchema.fields,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceMode: Schema.optional(Schema.String),
  workingDirectory: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(SpaceModelDescriptorSchema)),
  settings: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
})
const SpacesOptionalSpaceSlugSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const SpaceModelCatalogInputSchema = Schema.Struct({
  spaceSlug: SpacesOptionalSpaceSlugSchema,
})

export const SpacePolicySelectionSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  disabled: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
}).check(
  Schema.makeFilter((policy) => {
    const enabled = new Set(policy.enabled ?? [])
    for (const disabled of policy.disabled ?? []) {
      if (enabled.has(disabled)) {
        return `Space policy cannot both enable and disable "${disabled}".`
      }
    }
    return undefined
  }),
)

const SpacesOptionalServiceRefSchema = Schema.optional(GatewayRecordSchema)
const SpacesServiceIdSchema = GatewayNonEmptyStringSchema

export const SpaceModuleServiceUpsertMutationSchema = Schema.Struct({
  type: Schema.Literal("service.upsert"),
  serviceId: SpacesServiceIdSchema,
  settings: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
  serviceRef: SpacesOptionalServiceRefSchema,
})

export const SpaceModuleServiceRemoveMutationSchema = Schema.Struct({
  type: Schema.Literal("service.remove"),
  serviceId: SpacesServiceIdSchema,
})

export const SpaceModuleServiceSettingsSetMutationSchema = Schema.Struct({
  type: Schema.Literal("service.settings.set"),
  serviceId: SpacesServiceIdSchema,
  settings: Schema.NullOr(GatewayRecordSchema),
  serviceRef: SpacesOptionalServiceRefSchema,
})

const SpacesWorkflowIdSchema = GatewayNonEmptyStringSchema

/**
 * Declares a stable Space intent for a saved workflow program. The host supplies
 * the callable input contract so callers cannot smuggle executable authority
 * through an untyped declaration mutation.
 */
export const SpaceModuleWorkflowIntentSetMutationSchema = Schema.Struct({
  type: Schema.Literal("workflow.intent.set"),
  intentName: GatewayNonEmptyStringSchema,
  workflowId: SpacesWorkflowIdSchema,
  displayName: Schema.optional(GatewayNonEmptyStringSchema),
  description: Schema.optional(Schema.String),
  inputTemplate: Schema.optional(GatewayRecordSchema),
})
export const SpaceModuleRuntimeModelSetMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.model.set"),
  model: Schema.NullOr(SpaceModelDescriptorSchema),
})

export const SpaceModuleRuntimeModelBindingsSetMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.modelBindings.set"),
  modelBindings: Schema.Array(SpaceModelDescriptorSchema),
})
const SpacesNullableProcessorIdSchema = Schema.NullOr(
  GatewayNonEmptyStringSchema,
)

export const SpaceModuleRuntimeProcessorSetMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.processor.set"),
  processorId: SpacesNullableProcessorIdSchema,
})

export const SpaceModuleRuntimeProcessorsSetMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.processors.set"),
  processors: Schema.Array(GatewayNonEmptyStringSchema),
})

const SpacesNullablePlaceProviderIdSchema = Schema.NullOr(
  GatewayNonEmptyStringSchema,
)

export const SpaceModuleRuntimePlaceProviderSetMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.workspaceProvider.set"),
  workspaceProviderId: SpacesNullablePlaceProviderIdSchema,
})

export const SpaceModuleRuntimePlaceAttachMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.places.attach"),
  placeId: SpacePlaceAttachmentSchema.fields.placeId,
  computer: Schema.optional(GatewayNonEmptyStringSchema),
  network: SpacePlaceAttachmentSchema.fields.network,
  vmSize: SpacePlaceAttachmentSchema.fields.vmSize,
  vmDiskBytes: SpacePlaceAttachmentSchema.fields.vmDiskBytes,
  vmCount: SpacePlaceAttachmentSchema.fields.vmCount,
  setupScript: SpacePlaceAttachmentSchema.fields.setupScript,
  folders: SpacePlaceAttachmentSchema.fields.folders,
  toolServersOff: SpacePlaceAttachmentSchema.fields.toolServersOff,
})

export const SpaceModuleRuntimePlaceDetachMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.places.detach"),
  placeId: SpacePlaceAttachmentSchema.fields.placeId,
  computer: Schema.optional(GatewayNonEmptyStringSchema),
})

const SpaceModulePlaceOrderSchema = Schema.Array(TaskPlaceRequestEntrySchema)

export const SpaceModuleRuntimePlaceOrderSetMutationSchema = Schema.Struct({
  type: Schema.Literal("runtime.places.order.set"),
  agents: Schema.optional(SpaceModulePlaceOrderSchema),
  programs: Schema.optional(SpaceModulePlaceOrderSchema),
})

export const SpaceModuleFolderPrewarmSetMutationSchema = Schema.Struct({
  type: Schema.Literal("folders.prewarm.set"),
  folderId: SpaceFolderIdSchema,
  prewarm: Schema.NullOr(Schema.Boolean),
  placeId: Schema.optional(PlaceIdSchema),
  computer: Schema.optional(ComputerIdSchema),
})

export const SpaceModuleFolderInstructionsSetMutationSchema = Schema.Struct({
  type: Schema.Literal("folders.instructions.set"),
  maxBytes: Schema.NullOr(FolderInstructionsMaxBytesSchema),
})

export const SpaceModuleIdleCompactionSetMutationSchema = Schema.Struct({
  type: Schema.Literal("conversations.idle_compaction.set"),
  enabled: Schema.NullOr(Schema.Boolean),
})

export const SpaceModuleRuntimeManagerComputersSetMutationSchema =
  Schema.Struct({
    type: Schema.Literal("runtime.managerComputers.set"),
    managerComputers: ManagerComputersSchema,
  })

const SpacesNullableEvidenceSearchProviderIdSchema = Schema.NullOr(
  GatewayNonEmptyStringSchema,
)

export const SpaceModuleRuntimeEvidenceSearchProviderSetMutationSchema =
  Schema.Struct({
    type: Schema.Literal("runtime.evidenceSearchProvider.set"),
    evidenceSearchProviderId: SpacesNullableEvidenceSearchProviderIdSchema,
  })

const SpacesSkillIdSchema = GatewayNonEmptyStringSchema

export const SpaceModuleSkillPolicySetMutationSchema = Schema.Struct({
  type: Schema.Literal("skill.policy.set"),
  skillId: SpacesSkillIdSchema,
  enabled: Schema.Boolean,
})

export const SpaceModuleSkillPolicyClearMutationSchema = Schema.Struct({
  type: Schema.Literal("skill.policy.clear"),
  skillId: SpacesSkillIdSchema,
})

export const SpaceModuleSkillPolicyReplaceMutationSchema = Schema.Struct({
  type: Schema.Literal("skill.policy.replace"),
  policy: SpacePolicySelectionSchema,
})

const SpacesProviderIdSchema = GatewayNonEmptyStringSchema

export const SpaceModuleRetentionSetMutationSchema = Schema.Struct({
  type: Schema.Literal("retention.set"),
  policy: SpaceRetentionPolicySchema,
})

export const SpaceModuleExecutionDefaultsSetMutationSchema = Schema.Struct({
  type: Schema.Literal("execution.defaults.set"),
  defaults: SpaceExecutionDefaultsSchema,
})
export const SpaceModuleExecutionDefaultsClearMutationSchema = Schema.Struct({
  type: Schema.Literal("execution.defaults.clear"),
})
export const SpaceDelegatedConsequenceSchema = Schema.Literals([
  "reversible",
  "consequential",
  "irreversible",
])
export type SpaceDelegatedConsequence = Schema.Schema.Type<
  typeof SpaceDelegatedConsequenceSchema
>

export const SpaceModuleMutationSchema = Schema.Union([
  SpaceModuleExecutionDefaultsSetMutationSchema,
  SpaceModuleExecutionDefaultsClearMutationSchema,
  SpaceModuleCallableAdmissionReplaceMutationSchema,
  SpaceModuleServiceUpsertMutationSchema,
  SpaceModuleServiceRemoveMutationSchema,
  SpaceModuleServiceSettingsSetMutationSchema,
  SpaceModuleWorkflowIntentSetMutationSchema,
  SpaceModuleRuntimeModelSetMutationSchema,
  SpaceModuleRuntimeModelBindingsSetMutationSchema,
  SpaceModuleRuntimeProcessorSetMutationSchema,
  SpaceModuleRuntimeProcessorsSetMutationSchema,
  SpaceModuleRuntimePlaceProviderSetMutationSchema,
  SpaceModuleRuntimePlaceAttachMutationSchema,
  SpaceModuleRuntimePlaceDetachMutationSchema,
  SpaceModuleRuntimePlaceOrderSetMutationSchema,
  SpaceModuleRuntimeManagerComputersSetMutationSchema,
  SpaceModuleFolderPrewarmSetMutationSchema,
  SpaceModuleFolderInstructionsSetMutationSchema,
  SpaceModuleIdleCompactionSetMutationSchema,
  SpaceModuleRuntimeEvidenceSearchProviderSetMutationSchema,
  SpaceModuleSkillPolicySetMutationSchema,
  SpaceModuleSkillPolicyClearMutationSchema,
  SpaceModuleSkillPolicyReplaceMutationSchema,
  SpaceModuleRetentionSetMutationSchema,
])
const SpacesOptionalNullableSubmittedByAttemptIdSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)

export const SpaceModuleMutationsInputSchema = Schema.Struct({
  mutations: Schema.Array(SpaceModuleMutationSchema),
  submittedByAttemptId: SpacesOptionalNullableSubmittedByAttemptIdSchema,
})

export const SpaceCompileDiagnosticSchema = Schema.Struct({
  severity: Schema.Literals(["info", "warning", "error"]),
  code: GatewayNonEmptyStringSchema,
  message: GatewayNonEmptyStringSchema,
  path: Schema.optional(Schema.String),
  details: Schema.optional(GatewayRecordSchema),
})

export const OUTER_REQUIRES_NEWER_REASON = "requires_newer_outer" as const

export function requiresNewerOuterDiagnostic(input: {
  readonly subject: string
  readonly field: string
  readonly receivedVersion: string | number
  readonly supportedVersion: string | number
  readonly path?: string
  readonly message?: string
  readonly details?: GatewayRecord
}): SpaceCompileDiagnostic {
  return {
    severity: "error",
    code: "space_requirement.unsatisfied",
    message:
      input.message ??
      `${input.subject} ${input.field} ${input.receivedVersion} requires a newer Outer.`,
    ...(input.path ? { path: input.path } : {}),
    details: {
      reason: OUTER_REQUIRES_NEWER_REASON,
      subject: input.subject,
      field: input.field,
      receivedVersion: input.receivedVersion,
      supportedVersion: input.supportedVersion,
      ...input.details,
    },
  }
}

export const SpaceModuleMutationResultSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  moduleHash: Schema.NullOr(GatewayNonEmptyStringSchema),
  applied: Schema.Boolean,
  changed: Schema.Boolean,
  diagnostics: Schema.Array(SpaceCompileDiagnosticSchema),
})
const SpacesPersonIdSchema = GatewayNonEmptyStringSchema

export const SpaceEnabledBindingInputSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  enabled: Schema.Boolean,
})
const SpacesContributionIdSchema = GatewayNonEmptyStringSchema

export const SpaceContributionBindingInputSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  contributionId: SpacesContributionIdSchema,
  enabled: Schema.Boolean,
  refreshRuntime: Schema.optional(Schema.Boolean),
  settings: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  ),
})

export const SpaceSkillBindingInputSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  skillId: SpacesSkillIdSchema,
  enabled: Schema.Boolean,
})

export const SpaceMcpTaskServerInputSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
})
const SpacesServerIdSchema = GatewayNonEmptyStringSchema

export const SpaceListResultSchema = Schema.Struct({
  spaces: Schema.Array(SpaceSummarySchema),
  diagnostics: Schema.optional(Schema.Array(SpaceCompileDiagnosticSchema)),
})

export const SpacePersonalTreeResultSchema =
  PersonalRootTreeProjectionSchema.annotate({
    identifier: "SpacePersonalTreeResult",
  })
export type SpacePersonalTreeResult = Schema.Schema.Type<
  typeof SpacePersonalTreeResultSchema
>

export const SpaceResultSchema = Schema.Struct({
  space: Schema.NullOr(SpaceSummarySchema),
  diagnostics: Schema.optional(Schema.Array(SpaceCompileDiagnosticSchema)),
})
const SpacesAccessProviderIdSchema = GatewayNonEmptyStringSchema
const SpacesRouteIdSchema = GatewayNonEmptyStringSchema
const SpacesModelRouteRefSchema = Schema.Struct({
  kind: Schema.Literal("model_route"),
  accessProviderId: SpacesAccessProviderIdSchema,
  routeId: SpacesRouteIdSchema,
})
const SpacesOptionalModelIdSchema = Schema.optional(GatewayNonEmptyStringSchema)
const SpacesOptionalNativeModelIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const SpaceModelCatalogItemSchema = Schema.Struct({
  accessProviderId: SpacesAccessProviderIdSchema,
  routeId: SpacesRouteIdSchema,
  modelId: SpacesOptionalModelIdSchema,
  nativeModelId: SpacesOptionalNativeModelIdSchema,
  displayName: GatewayNonEmptyStringSchema,
  modelRouteRef: SpacesModelRouteRefSchema,
  availability: Schema.Literals(["available", "unavailable"]),
  unavailableReason: Schema.optional(GatewayNonEmptyStringSchema),
  variants: Schema.Array(GatewayNonEmptyStringSchema),
  speedTiers: Schema.Array(GatewayNonEmptyStringSchema),
  limit: Schema.NullOr(GatewayRecordSchema),
})
export const SpaceModelCatalogResultSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  models: Schema.Array(SpaceModelCatalogItemSchema),
})

const SpacesVariant2ServiceIdSchema = Schema.optional(Schema.String)

export const SpaceEffectiveAccessRootSchema = Schema.Struct({
  hostPath: GatewayNonEmptyStringSchema,
  kind: Schema.String,
  source: Schema.optional(Schema.String),
  readonly: Schema.Boolean,
})
const SpacesOptionalSurfaceIdSchema = Schema.optional(Schema.String)
const SpacesVariant2ProviderIdSchema = Schema.optional(Schema.String)

export const SpaceProviderSummarySchema = Schema.Struct({
  status: Schema.String,
  serviceId: SpacesVariant2ServiceIdSchema,
  providerId: SpacesVariant2ProviderIdSchema,
  surfaceId: SpacesOptionalSurfaceIdSchema,
  displayName: Schema.optional(Schema.String),
  available: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String),
})
export const SpaceCapabilitiesResultSchema = Schema.Struct({
  callableInventory: SpaceCallableInventorySchema,
  spaceSlug: SpacesSpaceSlugSchema,
  effectiveAccessRoots: Schema.Array(SpaceEffectiveAccessRootSchema),
  evidenceSearchProvider: SpaceProviderSummarySchema,
  sandbox: SpaceSandboxSummarySchema,
  executionSurface: SpaceProviderSummarySchema,
}).annotate({ identifier: "SpaceCapabilitiesResult" })

export const SpacePromptContextBaseProjectionSchema = Schema.Struct({
  space: Schema.NullOr(SpaceSummarySchema),
  modelCatalog: SpaceModelCatalogResultSchema,
  capabilities: SpaceCapabilitiesResultSchema,
})

export const SpaceExecutionSelectionPolicyProjectionSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    admission: Schema.Literal("compatibility_only"),
    catalog: SpaceExecutionCatalogSchema,
    spaceDefault: Schema.Union([
      Schema.Struct({
        state: Schema.Literal("available"),
        execution: ExecutionSelectionTupleSchema,
      }),
      Schema.Struct({
        state: Schema.Literal("unavailable"),
        reason: Schema.Literals([
          "no_connected_processor",
          "default_unavailable",
        ]),
      }),
    ]),
  }),
  Schema.Struct({
    state: Schema.Literal("unavailable"),
    reason: Schema.Literals([
      "rules_missing",
      "rules_invalid",
      "rules_unreadable",
    ]),
  }),
])
export const SpacePromptContextProjectionResultSchema = Schema.Struct({
  ...SpacePromptContextBaseProjectionSchema.fields,
  executionSelectionPolicy: SpaceExecutionSelectionPolicyProjectionSchema,
})

export const SpaceEvidenceSearchReadinessSchema = Schema.Literals([
  "disabled",
  "ready",
  "unavailable",
])

export const SpaceEvidenceSearchFailureSchema = Schema.Struct({
  code: GatewayNonEmptyStringSchema,
  message: GatewayNonEmptyStringSchema,
  retryable: Schema.Boolean,
})
const SpacesNullableProviderIdSchema = Schema.NullOr(
  GatewayNonEmptyStringSchema,
)
const SpacesSearchCountSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const SpaceEvidenceSearchStatusSchema = Schema.Struct({
  personId: SpacesPersonIdSchema,
  spaceSlug: SpacesSpaceSlugSchema,
  providerId: SpacesNullableProviderIdSchema,
  readiness: SpaceEvidenceSearchReadinessSchema,
  documentCount: SpacesSearchCountSchema,
  failure: Schema.NullOr(SpaceEvidenceSearchFailureSchema),
})

export const SpaceInstallableCompositionItemSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  displayName: Schema.String,
  description: Schema.String,
  image: SpaceNullableStringSchema,
  enabled: Schema.Boolean,
  source: Schema.Literals(["default", "binding"]),
  installed: Schema.Boolean,
  packageSourceType: Schema.String,
  settings: Schema.NullOr(GatewayRecordSchema),
  disableModelInvocation: Schema.Boolean,
  preparedIdentity: PreparedSkillEntrySchema.fields.identity,
  preparedOwner: PreparedSkillEntrySchema.fields.owner,
  preparedBundle: PreparedSkillEntrySchema.fields.bundle,
  documentContentAddress:
    PreparedSkillEntrySchema.fields.document.fields.contentAddress,
  currentFingerprint: PreparedSkillEntrySchema.fields.integrityFingerprint,
  bundleFingerprint: GatewayNonEmptyStringSchema,
  registryRevision: GatewayNonEmptyStringSchema,
  diagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema),
  queuedForProcessorRun: Schema.optional(Schema.Boolean),
})
const SpacesOptionalPlaceProviderIdSchema = Schema.optional(
  SpaceNullableStringSchema,
)
const SpacesOptionalEvidenceSearchProviderIdSchema = Schema.optional(
  SpaceNullableStringSchema,
)
const SpacesOptionalExecutionSurfaceIdSchema = Schema.optional(
  SpaceNullableStringSchema,
)
const SpacesOptionalManagedMcpServerIdsSchema = Schema.optional(
  Schema.Array(Schema.String),
)
const SpacesPluginIdSchema = SpaceNullableStringSchema
const SpacesVariant2TranscriptionServiceIdSchema = Schema.optional(
  SpaceNullableStringSchema,
)

export const SpaceContributionCompositionItemSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  displayName: Schema.String,
  description: Schema.String,
  image: SpaceNullableStringSchema,
  enabled: Schema.Boolean,
  source: Schema.String,
  installed: Schema.Boolean,
  globallyActive: Schema.Boolean,
  originKind: Schema.String,
  pluginId: SpacesPluginIdSchema,
  pluginDisplayName: SpaceNullableStringSchema,
  packageSourceType: Schema.String,
  settings: Schema.NullOr(GatewayRecordSchema),
  settingsForm: Schema.NullOr(GatewayRecordSchema),
  queuedForProcessorRun: Schema.optional(Schema.Boolean),
  managedMcpServerIds: SpacesOptionalManagedMcpServerIdsSchema,
  workingWords: Schema.optional(Schema.Array(Schema.String)),
  workingWordsMode: Schema.optional(Schema.Literals(["append", "replace"])),
  taskTrees: Schema.optional(Schema.NullOr(Schema.Array(GatewayRecordSchema))),
  skills: Schema.optional(Schema.NullOr(Schema.Array(GatewayRecordSchema))),
  workspaceProviderId: SpacesOptionalPlaceProviderIdSchema,
  sandboxSelected: Schema.optional(Schema.Boolean),
  sandboxAvailabilityStatus: Schema.optional(Schema.String),
  sandboxAvailable: Schema.optional(Schema.Boolean),
  sandboxUnavailableReason: Schema.optional(Schema.String),
  evidenceSearchProviderId: SpacesOptionalEvidenceSearchProviderIdSchema,
  evidenceSearchSelected: Schema.optional(Schema.Boolean),
  evidenceSearchAvailabilityStatus: Schema.optional(Schema.String),
  evidenceSearchAvailable: Schema.optional(Schema.Boolean),
  evidenceSearchUnavailableReason: Schema.optional(Schema.String),
  executionSurfaceId: SpacesOptionalExecutionSurfaceIdSchema,
  executionSurfaceSelected: Schema.optional(Schema.Boolean),
  executionSurfaceAvailabilityStatus: Schema.optional(Schema.String),
  executionSurfaceAvailable: Schema.optional(Schema.Boolean),
  executionSurfaceUnavailableReason: Schema.optional(Schema.String),
  transcriptionServiceId: SpacesVariant2TranscriptionServiceIdSchema,
  runtimeMetadata: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
  compiledEntry: Schema.optional(Schema.String),
  sandboxCompiledEntry: Schema.optional(SpaceNullableStringSchema),
  managedPackageRoot: Schema.optional(Schema.String),
})

export const SpaceProviderRuntimeConfigSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  enabled: Schema.Boolean,
  settings: Schema.NullOr(GatewayRecordSchema),
})
const SpacesArrayProviderIdsSchema = Schema.Array(GatewayNonEmptyStringSchema)

export const SpaceProviderRuntimeBindingsInputSchema = Schema.Struct({
  providerIds: SpacesArrayProviderIdsSchema,
})
const SpacesOptionalServiceIdsSchema = Schema.optional(
  Schema.Array(GatewayNonEmptyStringSchema),
)

export const SpaceServiceFacetDemandInputSchema = Schema.Struct({
  serviceIds: SpacesOptionalServiceIdsSchema,
  facetTypes: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  lifecycleScopes: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  spaceSlug: SpacesOptionalSpaceSlugSchema,
})

export const SpaceProviderRuntimeBindingSpaceSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  enabled: Schema.Boolean,
  settings: Schema.NullOr(GatewayRecordSchema),
  accessRoots: Schema.Array(SpaceEffectiveAccessRootSchema),
})

export const SpaceProviderRuntimeBindingSchema = Schema.Struct({
  providerId: SpacesProviderIdSchema,
  spaces: Schema.Array(SpaceProviderRuntimeBindingSpaceSchema),
})

export const SpaceProviderRuntimeBindingsResultSchema = Schema.Struct({
  providers: Schema.Array(SpaceProviderRuntimeBindingSchema),
})
const SpacesFacetIdSchema = GatewayNonEmptyStringSchema
const SpacesVariant2PluginIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const SpaceServiceFacetDemandSchema = Schema.Struct({
  personId: SpacesPersonIdSchema,
  spaceSlug: SpacesSpaceSlugSchema,
  serviceId: SpacesServiceIdSchema,
  pluginId: SpacesVariant2PluginIdSchema,
  facetType: GatewayNonEmptyStringSchema,
  facetId: SpacesFacetIdSchema,
  lifecycleScope: GatewayNonEmptyStringSchema,
  settingsHash: GatewayNonEmptyStringSchema,
  artifactFingerprint: Schema.optional(GatewayNonEmptyStringSchema),
  settings: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
  facet: GatewayRecordSchema,
})

export const SpaceServiceFacetDemandResultSchema = Schema.Struct({
  demands: Schema.Array(SpaceServiceFacetDemandSchema),
})

export const SpaceCompositionResultSchema = Schema.Struct({
  personId: SpacesPersonIdSchema,
  spaceSlug: SpacesSpaceSlugSchema,
  diagnostics: Schema.Array(SpaceCompileDiagnosticSchema),
  contributions: Schema.Array(SpaceContributionCompositionItemSchema),
  skills: Schema.Array(SpaceInstallableCompositionItemSchema),
  skillRegistryRevision: GatewayNonEmptyStringSchema,
  skillRegistryDiagnostics: Schema.Array(PreparedSkillRegistryDiagnosticSchema),
  spaces: Schema.Array(SpaceSummarySchema),
  serviceStatuses: Schema.Array(GatewayRecordSchema),
  providerRuntimeConfig: Schema.Array(SpaceProviderRuntimeConfigSchema),
})

export const SpaceBindingMutationResultSchema = Schema.Struct({
  updated: Schema.Boolean,
  queuedForProcessorRun: Schema.optional(Schema.Boolean),
})

export const SpaceMcpTaskServerSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  serverId: SpacesServerIdSchema,
  name: Schema.String,
  image: Schema.optional(Schema.NullOr(Schema.String)),
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
  transport: Schema.String,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  command: Schema.String,
  args: Schema.Array(Schema.String),
  env: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      value: Schema.String,
      secret: Schema.Boolean,
      configured: Schema.Boolean,
    }),
  ),
  status: Schema.String,
  runtimeState: Schema.String,
  runtimeError: Schema.optional(Schema.String),
  authUrl: Schema.optional(Schema.String).annotate({
    description:
      "Where the person signs in to the server with OAuth, while the server waits for that sign-in.",
  }),
  hidden: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
  capabilities: McpServerCapabilitiesSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  enabled: Schema.Boolean,
  settings: Schema.NullOr(GatewayRecordSchema),
  spaceSlug: SpacesSpaceSlugSchema,
})

export const SpaceMcpTaskServersResultSchema = Schema.Struct({
  personId: SpacesPersonIdSchema,
  spaceSlug: SpacesSpaceSlugSchema,
  mcpServers: Schema.Array(SpaceMcpTaskServerSchema),
})

export const SpaceMcpTaskServerResultSchema = Schema.Struct({
  mcpServer: SpaceMcpTaskServerSchema,
})

export const SpaceMcpTaskCapabilitiesResultSchema = Schema.Struct({
  spaceSlug: SpacesSpaceSlugSchema,
  tools: Schema.Array(McpToolDefinitionSchema),
  resources: Schema.Array(McpResourceDefinitionSchema),
  prompts: Schema.Array(McpPromptDefinitionSchema),
})

export type SpaceCreateInput = Schema.Schema.Type<typeof SpaceCreateInputSchema>
export type SpaceUpdateInput = Schema.Schema.Type<typeof SpaceUpdateInputSchema>
export type SpaceModelCatalogInput = Schema.Schema.Type<
  typeof SpaceModelCatalogInputSchema
>
export type SpacePolicySelection = Schema.Schema.Type<
  typeof SpacePolicySelectionSchema
>
export type SpaceModuleMutation = Schema.Schema.Type<
  typeof SpaceModuleMutationSchema
>
export type SpaceModuleMutationsInput = Schema.Schema.Type<
  typeof SpaceModuleMutationsInputSchema
>
export type SpaceCompileDiagnostic = Schema.Schema.Type<
  typeof SpaceCompileDiagnosticSchema
>
export type SpaceModuleMutationResult = Schema.Schema.Type<
  typeof SpaceModuleMutationResultSchema
>
export type SpaceContributionBindingInput = Schema.Schema.Type<
  typeof SpaceContributionBindingInputSchema
>
export type SpaceSkillBindingInput = Schema.Schema.Type<
  typeof SpaceSkillBindingInputSchema
>
export type SpaceProviderRuntimeBindingsInput = Schema.Schema.Type<
  typeof SpaceProviderRuntimeBindingsInputSchema
>
export type SpaceServiceFacetDemandInput = Schema.Schema.Type<
  typeof SpaceServiceFacetDemandInputSchema
>
export type SpaceMcpTaskServerInput = Schema.Schema.Type<
  typeof SpaceMcpTaskServerInputSchema
>
export type SpaceSummary = Schema.Schema.Type<typeof SpaceSummarySchema>
export type SpaceListResult = Schema.Schema.Type<typeof SpaceListResultSchema>
export type SpaceOperationContext = Schema.Schema.Type<
  typeof SpaceOperationContextSchema
>
export type SpaceResult = Schema.Schema.Type<typeof SpaceResultSchema>
export type SpaceModelCatalogResult = Schema.Schema.Type<
  typeof SpaceModelCatalogResultSchema
>
export type SpaceCapabilitiesResult = Schema.Schema.Type<
  typeof SpaceCapabilitiesResultSchema
>
export type SpacePromptContextProjectionResult = Schema.Schema.Type<
  typeof SpacePromptContextProjectionResultSchema
>
export type SpaceEvidenceSearchStatus = Schema.Schema.Type<
  typeof SpaceEvidenceSearchStatusSchema
>
export type SpaceCompositionResult = Schema.Schema.Type<
  typeof SpaceCompositionResultSchema
>
export type SpaceProviderRuntimeBindingsResult = Schema.Schema.Type<
  typeof SpaceProviderRuntimeBindingsResultSchema
>
export type SpaceServiceFacetDemandResult = Schema.Schema.Type<
  typeof SpaceServiceFacetDemandResultSchema
>
export type SpaceBindingMutationResult = Schema.Schema.Type<
  typeof SpaceBindingMutationResultSchema
>
export type SpaceMcpTaskServersResult = Schema.Schema.Type<
  typeof SpaceMcpTaskServersResultSchema
>
export type SpaceMcpTaskServerResult = Schema.Schema.Type<
  typeof SpaceMcpTaskServerResultSchema
>
export type SpaceMcpTaskCapabilitiesResult = Schema.Schema.Type<
  typeof SpaceMcpTaskCapabilitiesResultSchema
>

export type SpaceProjectionServiceApi = {
  readonly list: (
    context: SpaceOperationContext,
  ) => GatewayServiceEffect<SpaceListResult>
  readonly get: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpaceResult>
  readonly modelCatalog: (
    context: SpaceOperationContext,
    input: SpaceModelCatalogInput,
  ) => GatewayServiceEffect<SpaceModelCatalogResult>
  readonly promptContextProjection: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpacePromptContextProjectionResult>
  readonly capabilities: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpaceCapabilitiesResult>
  readonly composition: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpaceCompositionResult>
  readonly providerRuntimeBindings: (
    context: SpaceOperationContext,
    input: SpaceProviderRuntimeBindingsInput,
  ) => GatewayServiceEffect<SpaceProviderRuntimeBindingsResult>
  readonly serviceFacetDemand: (
    context: SpaceOperationContext,
    input: SpaceServiceFacetDemandInput,
  ) => GatewayServiceEffect<SpaceServiceFacetDemandResult>
  readonly listMcpTaskServers: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpaceMcpTaskServersResult>
  readonly listMcpTaskCapabilities: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpaceMcpTaskCapabilitiesResult>
}
export type SpaceCommandServiceApi = {
  readonly create: (
    context: SpaceOperationContext,
    input: SpaceCreateInput,
  ) => GatewayServiceEffect<SpaceResult>
  readonly update: (
    context: SpaceOperationContext,
    spaceSlug: string,
    input: SpaceUpdateInput,
  ) => GatewayServiceEffect<SpaceResult>
  readonly applyModuleMutations: (
    context: SpaceOperationContext,
    spaceSlug: string,
    input: SpaceModuleMutationsInput,
  ) => GatewayServiceEffect<SpaceModuleMutationResult>
  readonly setContributionBinding: (
    context: SpaceOperationContext,
    input: SpaceContributionBindingInput,
  ) => GatewayServiceEffect<SpaceBindingMutationResult>
  readonly setSkillBinding: (
    context: SpaceOperationContext,
    input: SpaceSkillBindingInput,
  ) => GatewayServiceEffect<SpaceBindingMutationResult>
  readonly updateMcpTaskServer: (
    context: SpaceOperationContext,
    spaceSlug: string,
    serverId: string,
    input: SpaceMcpTaskServerInput,
  ) => GatewayServiceEffect<SpaceMcpTaskServerResult>
}
export class SpaceCommandService extends EffectContext.Service<
  SpaceCommandService,
  SpaceCommandServiceApi
>()("@outer/gate/SpaceCommandService") {}

export class SpaceProjectionService extends EffectContext.Service<
  SpaceProjectionService,
  SpaceProjectionServiceApi
>()("@outer/gate/SpaceProjectionService") {}

export type SpaceRetentionServiceApi = {
  readonly runJob: (jobId: string) => GatewayServiceEffect<RetentionJob>
  readonly resumeIncomplete: () => GatewayServiceEffect<void>
  readonly sweep: () => GatewayServiceEffect<void>
  readonly status: (
    context: SpaceOperationContext,
    spaceSlug: string,
  ) => GatewayServiceEffect<SpaceRetentionStatus>
  readonly previewDeletion: (
    context: SpaceOperationContext,
    spaceSlug: string,
    input: RetentionDeletionPreviewInput,
  ) => GatewayServiceEffect<SpaceRetentionPreview>
  readonly deleteSpace: (
    context: SpaceOperationContext,
    spaceSlug: string,
    input: RetentionDeleteSpaceInput,
  ) => GatewayServiceEffect<RetentionJob>
  readonly eraseDeletedElsewhere: (
    spaceId: string,
  ) => GatewayServiceEffect<RetentionJob | null>
  readonly requestTaskDeletion: (
    context: SpaceOperationContext,
    rootId: string,
  ) => GatewayServiceEffect<RetentionJob>
  readonly checkSubtreeDeletion: (
    context: SpaceOperationContext,
    rootId: string,
    taskId: string,
  ) => GatewayServiceEffect<void>
  readonly requestSubtreeDeletion: (
    context: SpaceOperationContext,
    rootId: string,
    taskId: string,
  ) => GatewayServiceEffect<RetentionJob>
}

export class SpaceRetentionService extends EffectContext.Service<
  SpaceRetentionService,
  SpaceRetentionServiceApi
>()("@outer/gate/SpaceRetentionService") {}
