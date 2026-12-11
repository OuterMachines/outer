import {
  PLUGIN_API_NAME,
  PLUGIN_API_VERSION,
} from "@outer/gate/contracts/plugin-api-version"
import {
  ExecutionConfinementClassSchema,
  ExecutionWorkspaceKindSchema,
} from "@outer/gate/contracts/execution-host"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Predicate, Schema } from "effect"
import {
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { ComposerSourceContributionSchema } from "@outer/gate/contracts/composer"
import { WorkspaceIsolationOwnerSchema } from "@outer/gate/contracts/place"
import { ManagedMcpServerTargetSchema } from "@outer/gate/contracts/mcp"

import { FolderKindProviderCapabilitySchema } from "@outer/gate/contracts/folder-kind-provider"

/**
 * Plugin runtime provider contracts are driver/module ABI.
 *
 * They validate provider request, contribution, permission, and activation
 * shapes. Product registration, provider selection, and execution stay outside
 * `gate`.
 */

export const PluginArtifactRelativePathSchema =
  GatewayNonEmptyStringSchema.check(
    Schema.makeFilter((value) => {
      if (value.startsWith("/") || value.startsWith("\\")) {
        return "Artifact paths must be relative"
      }
      if (/^[A-Za-z]:[\\/]/.test(value)) {
        return "Artifact paths must be relative"
      }
      const parts = value.replace(/\\/g, "/").split("/")
      if (parts.some((part) => part === "" || part === "..")) {
        return "Artifact paths must stay inside the artifact root"
      }
      return undefined
    }),
  )

export { PLUGIN_API_NAME, PLUGIN_API_VERSION }

export const PluginRuntimeProtocolMetadataSchema = Schema.Struct({
  name: Schema.Literal(PLUGIN_API_NAME),
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
})

const pluginApiParts = (version: string) =>
  /^\d+\.\d+\.\d+$/u.test(version) ? version.split(".").map(Number) : null

export function pluginApiRefusal(input: {
  readonly plugin: string
  readonly builtFor: string
}) {
  const built = pluginApiParts(input.builtFor)
  const provided = pluginApiParts(PLUGIN_API_VERSION) ?? []
  if (built === null)
    return `${input.plugin} names plugin API ${input.builtFor}, which is not a version Outer reads, so it was not installed.`
  const [builtMajor = 0, builtMinor = 0, builtPatch = 0] = built
  const [major = 0, minor = 0, patch = 0] = provided
  if (
    builtMajor === major &&
    (builtMinor < minor || (builtMinor === minor && builtPatch <= patch))
  )
    return null
  return builtMajor < major
    ? `${input.plugin} was built for an older Outer (plugin API ${input.builtFor}); this Outer provides plugin API ${PLUGIN_API_VERSION}, so it needs a version of ${input.plugin} built for plugin API ${major}.`
    : `${input.plugin} needs Outer plugin API ${input.builtFor} or newer; this Outer provides plugin API ${PLUGIN_API_VERSION}, so update Outer first.`
}

export const PluginRuntimeProviderKindSchema = Schema.Union([
  Schema.Literal("providerAuth"),
  Schema.Literal("credentialProviderRegistry"),
  Schema.Literal("modelGraphProvider"),
  Schema.Literal("modelProvider"),
  Schema.Literal("workspace"),
  Schema.Literal("place"),
  Schema.Literal("transcription"),
  Schema.Literal("image"),
  Schema.Literal("classifier"),
  Schema.Literal("passwordSource"),
  Schema.Literal("processor"),
  Schema.Literal("evidenceSearchProvider"),
  Schema.Literal("managedApp"),
  Schema.Literal("managedMcp"),
  Schema.Literal("provider"),
])
const PluginRuntimeServicesProviderIdSchema = GatewayNonEmptyStringSchema

export const PluginRuntimeProviderTargetSchema = Schema.Struct({
  kind: PluginRuntimeProviderKindSchema,
  providerId: PluginRuntimeServicesProviderIdSchema,
})

export const PluginRuntimeLifecycleOperationSchema = Schema.Literals([
  "definition",
  "resolveState",
  "start",
  "stop",
])

export const PluginRuntimeLifecycleDefinitionRequestSchema = Schema.Void

// Provider-owned descriptor metadata exposed by the plugin-runtime lifecycle
// seam. Callers may store or display it, but must not treat it as a protocol
// operation payload.
export const PluginRuntimeLifecycleDefinitionResponseSchema =
  GatewayRecordSchema
const PluginRuntimeServicesSpaceSlugSchema = GatewayNonEmptyStringSchema

export const PluginRuntimeLifecycleResolveStateRequestSchema = Schema.Struct({
  kind: GatewayNonEmptyStringSchema,
  id: GatewayNonEmptyStringSchema,
  spaceSlug: PluginRuntimeServicesSpaceSlugSchema,
})

export const PluginRuntimeLifecycleResolveStateResponseSchema = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
})

export const PluginRuntimeLifecycleStartRequestSchema = Schema.Void
export const PluginRuntimeLifecycleStartResponseSchema = Schema.Struct({
  started: Schema.Boolean,
})

export const PluginRuntimeLifecycleStopRequestSchema = Schema.Void
export const PluginRuntimeLifecycleStopResponseSchema = Schema.Struct({
  stopped: Schema.Boolean,
})

// Opaque diagnostic data returned by plugin runtimes. It is never interpreted
// as a service operation payload.
const PluginRuntimeProtocolErrorDataSchema = Schema.Unknown

// Opaque call-tool input. Tool argument schemas are carried by the tool
// capability protocol, not by the plugin-runtime transport envelope.
const PluginRuntimeProtocolToolInputSchema = Schema.Unknown

// Protocol operation request payloads are decoded at the distro runtime
// boundary after resolving the target provider's protocol ref.
const PluginRuntimeProtocolOperationInputSchema = Schema.Unknown

// Protocol operation response payloads are decoded at the distro runtime
// boundary before they are returned to product runtime providers.
const PluginRuntimeProtocolOperationResultSchema = Schema.Unknown

// Plugin-runtime lifecycle provider calls use the named lifecycle schemas above;
// these opaque transport slots are only envelopes until the runtime boundary.

// Stream frames carry provider-owned event payloads; operation RPC payloads on
// streams still pass through protocol-specific runtime handlers.
const PluginRuntimeProtocolStreamPayloadSchema = Schema.Unknown

export const PluginRuntimeProtocolErrorSchema = Schema.Struct({
  message: GatewayNonEmptyStringSchema,
  code: Schema.optional(GatewayNonEmptyStringSchema),
  data: Schema.optional(PluginRuntimeProtocolErrorDataSchema),
})

const PluginRuntimeServicesOptionalStreamIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const PluginRuntimeServicesOptionalResponseDeadlineAtMsSchema = Schema.optional(
  Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
)

export const PluginRuntimeProviderOperationRequestParamsSchema = Schema.Struct({
  pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
  target: PluginRuntimeProviderTargetSchema,
  operation: GatewayNonEmptyStringSchema,
  input: Schema.optional(PluginRuntimeProtocolOperationInputSchema),
  streamId: PluginRuntimeServicesOptionalStreamIdSchema,
  responseDeadlineAtMs: PluginRuntimeServicesOptionalResponseDeadlineAtMsSchema,
  context: GatewayRecordSchema,
})

export const PluginRuntimePluginRequestParamsSchema = Schema.Struct({
  pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
  context: GatewayRecordSchema,
})

export const PluginPermissionSchema = GatewayNonEmptyStringSchema.check(
  Schema.isPattern(/^[a-z][a-z0-9._:-]*$/),
)

export const PluginActivationEventSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    /^on[A-Z][A-Za-z0-9_.:-]*$/.test(value)
      ? undefined
      : "Activation events must look like onEventName[:qualifier]",
  ),
)

export const PluginScopePolicySchema = Schema.Union([
  Schema.Literal("gateway-scoped"),
  Schema.Literal("user-scoped"),
  Schema.Literal("space-scoped"),
  Schema.Literal("run-scoped"),
  Schema.Literal("ephemeral-call"),
])

const TOOL_UI_RENDERER_CACHE_KEY_PATTERN = /^[a-f0-9]{16,64}$/
const TOOL_UI_RENDERER_KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
const PLUGIN_PROVIDER_CAPABILITY_TYPE_VALUES = [
  "auth_handler",
  "classifier_service",
  "command",
  "composer_source",
  "credential_provider_registry",
  "database_table",
  "dictation_service",
  "place",
  "evidence_search_provider",
  "execution_surface",
  "http_route",
  "image_service",
  "managed_app",
  "managed_app_server",
  "managed_mcp_server",
  "metadata",
  "model_access_provider",
  "model_catalog",
  "model_graph_provider",
  "model_provider",
  "password_source",
  "price_table",
  "processor",
  "folder_kind_provider",
  "role",
  "skill",
  "space_import",
  "space_module",
  "tool",
  "tool_ui",
  "transcription_service",
  "workspace_provider",
] as const
export const PluginProviderCapabilityTypeSchema = Schema.Literals(
  PLUGIN_PROVIDER_CAPABILITY_TYPE_VALUES,
)
export type PluginProviderCapabilityType = Schema.Schema.Type<
  typeof PluginProviderCapabilityTypeSchema
>
const PLUGIN_PROVIDER_CAPABILITY_TYPES: ReadonlySet<GatewayUnknownValue> =
  new Set(PLUGIN_PROVIDER_CAPABILITY_TYPE_VALUES)
function isToolUiRendererProtocolRef(value: GatewayUnknownValue): boolean {
  return (
    Predicate.isObject(value) &&
    value.id === "outer.tool-ui-renderer" &&
    value.version === "1.0.0" &&
    (value.range === undefined || value.range === "^1.0.0")
  )
}

function isToolUiRendererEntry(value: GatewayUnknownValue): value is {
  readonly rendererKey: string
} {
  return (
    Predicate.isObject(value) &&
    Predicate.isString(value.rendererKey) &&
    TOOL_UI_RENDERER_KEY_PATTERN.test(value.rendererKey) &&
    (value.description === undefined ||
      (Predicate.isString(value.description) &&
        value.description.trim().length > 0))
  )
}

function isValidToolUiRendererFacet(provide: GatewayRecord): boolean {
  if (
    provide.schemaVersion !== 1 ||
    !isToolUiRendererProtocolRef(provide.protocol) ||
    typeof provide.browserEntry !== "string" ||
    provide.browserEntry.trim().length === 0 ||
    typeof provide.compiledEntry !== "string" ||
    provide.compiledEntry.trim().length === 0 ||
    typeof provide.cacheKey !== "string" ||
    !TOOL_UI_RENDERER_CACHE_KEY_PATTERN.test(provide.cacheKey) ||
    !Array.isArray(provide.renderers) ||
    provide.renderers.length === 0 ||
    !provide.renderers.every(isToolUiRendererEntry)
  ) {
    return false
  }
  const rendererKeys = provide.renderers.map((renderer) => renderer.rendererKey)
  return new Set(rendererKeys).size === rendererKeys.length
}

export const PluginProviderCapabilitySchema = GatewayRecordSchema.check(
  Schema.makeFilter((value) => {
    // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
    const record = value as GatewayRecord
    if (record.type === "service") {
      return "Retired service provider capabilities are not supported. Declare protocol-specific capabilities instead."
    }
    if (record.type === ["memory", "provider"].join("_")) {
      return "Retired Memory provider capabilities are not supported. Declare evidence_search_provider instead."
    }
    if (!PLUGIN_PROVIDER_CAPABILITY_TYPES.has(record.type)) {
      return "Provider capability type is not admitted by the current plugin runtime contract."
    }
    if (
      record.type === "composer_source" &&
      !Schema.is(ComposerSourceContributionSchema)(record)
    ) {
      return "Composer source capabilities must satisfy the complete composer contribution schema."
    }
    if (
      record.type === "folder_kind_provider" &&
      !Schema.is(FolderKindProviderCapabilitySchema)(record)
    ) {
      return "Folder kind provider capabilities must satisfy the complete trusted Folder kind contribution schema."
    }

    if (record.type === "workspace_provider") {
      if (
        typeof record.providerId !== "string" ||
        record.providerId.trim().length === 0 ||
        !Array.isArray(record.workspaceKinds) ||
        record.workspaceKinds.length === 0 ||
        !record.workspaceKinds.every(Schema.is(ExecutionWorkspaceKindSchema)) ||
        !Array.isArray(record.compatibleConfinementClasses) ||
        record.compatibleConfinementClasses.length === 0 ||
        !record.compatibleConfinementClasses.every(
          Schema.is(ExecutionConfinementClassSchema),
        )
      ) {
        return "Workspace provider capabilities must declare workspace kinds and compatible confinement classes."
      }
    }
    if (record.type === "place") {
      if (
        typeof record.providerId !== "string" ||
        record.providerId.trim().length === 0 ||
        record.trust !== "verified_host_extension" ||
        (record.validatorFingerprint !== undefined &&
          (typeof record.validatorFingerprint !== "string" ||
            !/^sha256:[a-f0-9]{64}$/u.test(record.validatorFingerprint)))
      ) {
        return "Execution-cell host capabilities require a provider id, verified host extension and a well-formed validator fingerprint when one is declared."
      }
    }
    return undefined
  }),
)

export const PluginProviderContributionSchema = Schema.StructWithRest(
  Schema.Struct({
    providerId: PluginRuntimeServicesProviderIdSchema,
    capabilities: Schema.Array(PluginProviderCapabilitySchema),
    activationEvents: Schema.Array(PluginActivationEventSchema),
    scopePolicy: PluginScopePolicySchema,
    idlePolicy: GatewayRecordSchema,
    permissions: Schema.Array(PluginPermissionSchema),
    restartPolicy: GatewayRecordSchema,
  }),
  [GatewayRecordSchema],
).check(
  Schema.makeFilter((value) => {
    // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
    const record = value as GatewayRecord
    if (Predicate.isObject(record.settings) && "schema" in record.settings) {
      return "Plugin provider settings must only include static descriptor metadata such as form; schemas stay in provider implementation code"
    }
    if (Array.isArray(record.provides)) {
      return "Retired provider provides facets are not supported. Declare capabilities instead."
    }
    const capabilities = Array.isArray(record.capabilities)
      ? record.capabilities.filter(Predicate.isObject)
      : []
    if (
      capabilities.some(
        (provide) =>
          provide.type === "metadata" &&
          provide.metadata &&
          typeof provide.metadata === "object" &&
          !Array.isArray(provide.metadata) &&
          "settings" in provide.metadata,
      )
    ) {
      return "Plugin providers must not duplicate settings inside metadata facets"
    }
    if (capabilities.some((provide) => provide.type === "callable_export")) {
      return "Legacy callable_export provider capabilities are not supported. Use space_import instead."
    }
    const invalidSpaceImport = capabilities.find(
      (provide) =>
        provide.type === "space_import" &&
        (typeof provide.module !== "string" ||
          provide.module.trim().length === 0 ||
          typeof provide.exportName !== "string" ||
          provide.exportName.trim().length === 0),
    )
    if (invalidSpaceImport) {
      return "Space import provider capabilities must declare module and exportName"
    }
    const invalidManagedMcp = capabilities.find((provide) => {
      if (provide.type !== "managed_mcp_server") return false
      const hasIdentity =
        typeof provide.serverId === "string" &&
        provide.serverId.trim().length > 0 &&
        typeof provide.name === "string" &&
        provide.name.trim().length > 0
      if (!hasIdentity) return true
      if (provide.transport === "in_gateway") return false
      const transport =
        provide.transport === "streamable_http" ? "streamable_http" : "stdio"
      if (transport === "streamable_http") {
        return typeof provide.url !== "string" || !provide.url.trim()
      }
      return (
        provide.targets !== undefined &&
        !Schema.is(Schema.Array(ManagedMcpServerTargetSchema))(provide.targets)
      )
    })
    if (invalidManagedMcp) {
      return "Managed MCP provider capabilities must declare serverId, name, and either targets that each name a target and its compiled entry, a streamable_http url, or the in_gateway transport"
    }
    const invalidModelCatalog = capabilities.find(
      (provide) =>
        provide.type === "model_catalog" &&
        (typeof provide.catalogId !== "string" ||
          provide.catalogId.trim().length === 0),
    )
    if (invalidModelCatalog) {
      return "Model catalog capabilities must declare catalogId"
    }
    const invalidPriceTable = capabilities.find(
      (provide) =>
        provide.type === "price_table" &&
        (typeof provide.tableId !== "string" ||
          provide.tableId.trim().length === 0 ||
          typeof provide.path !== "string" ||
          provide.path.trim().length === 0),
    )
    if (invalidPriceTable) {
      return "Price table capabilities must declare tableId and path"
    }
    const invalidModelAccessProvider = capabilities.find(
      (provide) =>
        provide.type === "model_access_provider" &&
        (typeof provide.providerId !== "string" ||
          provide.providerId.trim().length === 0),
    )
    if (invalidModelAccessProvider) {
      return "Model access provider capabilities must declare providerId"
    }
    const invalidModelGraphProvider = capabilities.find(
      (provide) =>
        provide.type === "model_graph_provider" &&
        (typeof provide.providerId !== "string" ||
          provide.providerId.trim().length === 0),
    )
    if (invalidModelGraphProvider) {
      return "Model graph provider capabilities must declare providerId"
    }
    const invalidModelProvider = capabilities.find(
      (provide) =>
        provide.type === "model_provider" &&
        (typeof provide.providerId !== "string" ||
          provide.providerId.trim().length === 0),
    )
    if (invalidModelProvider) {
      return "Model provider capabilities must declare providerId"
    }
    const invalidWorkspaceProvider = capabilities.find(
      (provide) =>
        provide.type === "workspace_provider" &&
        (typeof provide.providerId !== "string" ||
          provide.providerId.trim().length === 0 ||
          !Schema.is(WorkspaceIsolationOwnerSchema)(
            provide.workspaceIsolationOwner,
          ) ||
          !Array.isArray(provide.workspaceKinds) ||
          provide.workspaceKinds.length === 0 ||
          !Array.isArray(provide.compatibleConfinementClasses) ||
          provide.compatibleConfinementClasses.length === 0),
    )
    if (invalidWorkspaceProvider) {
      return "Workspace providers must declare providerId, workspaceIsolationOwner, workspaceKinds, and compatibleConfinementClasses"
    }
    const invalidPlace = capabilities.find(
      (provide) =>
        provide.type === "place" &&
        (typeof provide.providerId !== "string" ||
          provide.providerId.trim().length === 0 ||
          provide.trust !== "verified_host_extension" ||
          (provide.validatorFingerprint !== undefined &&
            (typeof provide.validatorFingerprint !== "string" ||
              !/^sha256:[a-f0-9]{64}$/u.test(provide.validatorFingerprint)))),
    )
    if (invalidPlace) {
      return "Execution-cell hosts must declare verified trust and a well-formed validator fingerprint when one is declared"
    }
    const invalidEvidenceSearchProvider = capabilities.find(
      (provide) =>
        provide.type === "evidence_search_provider" &&
        (typeof provide.providerId !== "string" ||
          provide.providerId.trim().length === 0),
    )
    if (invalidEvidenceSearchProvider) {
      return "Evidence Search provider capabilities must declare providerId"
    }
    const invalidManagedApp = capabilities.find(
      (provide) =>
        provide.type === "managed_app_server" &&
        (typeof provide.appId !== "string" ||
          provide.appId.trim().length === 0) &&
        (typeof provide.serverId !== "string" ||
          provide.serverId.trim().length === 0),
    )
    if (invalidManagedApp) {
      return "Managed app provider capabilities must declare appId or serverId"
    }
    const invalidDictationService = capabilities.find(
      (provide) =>
        provide.type === "dictation_service" &&
        (typeof provide.dictationServiceId !== "string" ||
          provide.dictationServiceId.trim().length === 0),
    )
    if (invalidDictationService) {
      return "Dictation provider capabilities must declare dictationServiceId"
    }
    const invalidTranscriptionService = capabilities.find(
      (provide) =>
        provide.type === "transcription_service" &&
        (typeof provide.transcriptionServiceId !== "string" ||
          provide.transcriptionServiceId.trim().length === 0),
    )
    if (invalidTranscriptionService) {
      return "Transcription provider capabilities must declare transcriptionServiceId"
    }
    const invalidImageService = capabilities.find(
      (provide) =>
        provide.type === "image_service" &&
        (typeof provide.imageServiceId !== "string" ||
          provide.imageServiceId.trim().length === 0),
    )
    if (invalidImageService) {
      return "Image provider capabilities must declare imageServiceId"
    }
    const invalidClassifierService = capabilities.find(
      (provide) =>
        provide.type === "classifier_service" &&
        (typeof provide.classifierServiceId !== "string" ||
          provide.classifierServiceId.trim().length === 0),
    )
    if (invalidClassifierService) {
      return "Classifier provider capabilities must declare classifierServiceId"
    }
    const invalidPasswordSource = capabilities.find(
      (provide) =>
        provide.type === "password_source" &&
        (typeof provide.passwordSourceId !== "string" ||
          provide.passwordSourceId.trim().length === 0),
    )
    if (invalidPasswordSource) {
      return "Password source provider capabilities must declare passwordSourceId"
    }
    const invalidToolUi = capabilities.find(
      (provide) =>
        provide.type === "tool_ui" && !isValidToolUiRendererFacet(provide),
    )
    if (invalidToolUi) {
      return "Tool UI provider capabilities must declare outer.tool-ui-renderer protocol, entry integrity, and unique renderer keys"
    }
    const invalidDatabaseTable = capabilities.find(
      (provide) =>
        provide.type === "database_table" &&
        (typeof provide.tableId !== "string" ||
          provide.tableId.trim().length === 0 ||
          typeof provide.tableName !== "string" ||
          provide.tableName.trim().length === 0),
    )
    if (invalidDatabaseTable) {
      return "Database table provider capabilities must declare tableId and tableName"
    }
    if (
      !Array.isArray(record.activationEvents) ||
      !record.activationEvents.every(
        (event) =>
          typeof event === "string" && /^on[A-Z][A-Za-z0-9_.:-]*$/.test(event),
      )
    ) {
      return "Plugin providers must declare activation events"
    }
    if (
      typeof record.scopePolicy !== "string" ||
      ![
        "gateway-scoped",
        "user-scoped",
        "space-scoped",
        "run-scoped",
        "ephemeral-call",
      ].includes(record.scopePolicy)
    ) {
      return "Plugin providers must declare a valid scope policy"
    }
    if (!record.idlePolicy || typeof record.idlePolicy !== "object") {
      return "Plugin providers must declare an idle policy"
    }
    if (
      !Array.isArray(record.permissions) ||
      !record.permissions.every(
        (permission) =>
          typeof permission === "string" &&
          /^[a-z][a-z0-9._:-]*$/.test(permission),
      )
    ) {
      return "Plugin providers must declare permissions"
    }
    if (!record.restartPolicy || typeof record.restartPolicy !== "object") {
      return "Plugin providers must declare a restart policy"
    }
    return undefined
  }),
)
const PluginRuntimeServicesActionIdSchema = GatewayNonEmptyStringSchema
const PluginRuntimeServicesOptionalHandleIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const PluginRuntimeServicesRpcIdSchema = GatewayNonEmptyStringSchema
const PluginRuntimeServicesStreamIdSchema = GatewayNonEmptyStringSchema
const PluginRuntimeServicesToolIdSchema = GatewayNonEmptyStringSchema

export const PluginRuntimeProtocolRequestSchema = Schema.Union([
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("activate"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      activationEvent: PluginActivationEventSchema,
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("deactivate"),
    params: Schema.optional(PluginRuntimePluginRequestParamsSchema),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("callTool"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      toolId: PluginRuntimeServicesToolIdSchema,
      input: PluginRuntimeProtocolToolInputSchema,
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("handleEvent"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      event: GatewayRecordSchema,
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("resolveProvider"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      target: PluginRuntimeProviderTargetSchema,
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("callProviderOperation"),
    params: PluginRuntimeProviderOperationRequestParamsSchema,
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("openProviderStream"),
    params: PluginRuntimeProviderOperationRequestParamsSchema,
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("providerStreamRpcResult"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      streamId: PluginRuntimeServicesStreamIdSchema,
      rpcId: PluginRuntimeServicesRpcIdSchema,
      ok: Schema.Boolean,
      result: Schema.optional(PluginRuntimeProtocolOperationResultSchema),
      error: Schema.optional(PluginRuntimeProtocolErrorSchema),
      context: Schema.optional(GatewayRecordSchema),
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("providerStreamInput"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      streamId: PluginRuntimeServicesStreamIdSchema,
      input: PluginRuntimeProtocolOperationInputSchema,
      responseDeadlineAtMs:
        PluginRuntimeServicesOptionalResponseDeadlineAtMsSchema,
      context: Schema.optional(GatewayRecordSchema),
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("closeProviderStream"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      streamId: PluginRuntimeServicesStreamIdSchema,
      context: Schema.optional(GatewayRecordSchema),
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("disposeProvider"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      target: PluginRuntimeProviderTargetSchema,
      handleId: PluginRuntimeServicesOptionalHandleIdSchema,
      context: Schema.optional(GatewayRecordSchema),
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("configure"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      settings: Schema.NullOr(GatewayRecordSchema),
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("runUserAction"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      actionId: PluginRuntimeServicesActionIdSchema,
      input: Schema.optional(PluginRuntimeProtocolOperationInputSchema),
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("setup"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      step: Schema.Literals(["check", "start", "complete"]),
      input: Schema.optional(PluginRuntimeProtocolOperationInputSchema),
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("computerSetup"),
    params: Schema.Struct({
      pluginKey: Schema.optional(GatewayNonEmptyStringSchema),
      step: Schema.Literals(["check", "run", "remove", "progress"]),
      context: GatewayRecordSchema,
    }),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    method: Schema.Literal("status"),
    params: Schema.optional(PluginRuntimePluginRequestParamsSchema),
  }),
])

export const PluginRuntimeProtocolResponseSchema = Schema.Union([
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    kind: Schema.optional(Schema.Literal("response")),
    ok: Schema.Literal(true),
    result: Schema.optional(PluginRuntimeProtocolOperationResultSchema),
  }),
  Schema.Struct({
    id: GatewayNonEmptyStringSchema,
    kind: Schema.optional(Schema.Literal("response")),
    ok: Schema.Literal(false),
    error: PluginRuntimeProtocolErrorSchema,
  }),
])

export const PluginRuntimeProtocolStreamFrameSchema = Schema.Struct({
  kind: Schema.Literal("stream"),
  streamId: PluginRuntimeServicesStreamIdSchema,
  seq: Schema.Number,
  event: Schema.Union([
    Schema.Literal("next"),
    Schema.Literal("error"),
    Schema.Literal("complete"),
  ]),
  payload: Schema.optional(PluginRuntimeProtocolStreamPayloadSchema),
  error: Schema.optional(PluginRuntimeProtocolErrorSchema),
})

export type PluginRuntimeProtocolRequest = Schema.Schema.Type<
  typeof PluginRuntimeProtocolRequestSchema
>
export type PluginRuntimeProtocolProviderTarget = Schema.Schema.Type<
  typeof PluginRuntimeProviderTargetSchema
>
export type PluginRuntimeLifecycleOperation = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleOperationSchema
>
export type PluginRuntimeLifecycleDefinitionRequest = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleDefinitionRequestSchema
>
export type PluginRuntimeLifecycleDefinitionResponse = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleDefinitionResponseSchema
>
export type PluginRuntimeLifecycleResolveStateRequest = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleResolveStateRequestSchema
>
export type PluginRuntimeLifecycleResolveStateResponse = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleResolveStateResponseSchema
>
export type PluginRuntimeLifecycleStartRequest = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleStartRequestSchema
>
export type PluginRuntimeLifecycleStartResponse = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleStartResponseSchema
>
export type PluginRuntimeLifecycleStopRequest = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleStopRequestSchema
>
export type PluginRuntimeLifecycleStopResponse = Schema.Schema.Type<
  typeof PluginRuntimeLifecycleStopResponseSchema
>
export type PluginRuntimeProtocolResponse = Schema.Schema.Type<
  typeof PluginRuntimeProtocolResponseSchema
>
export type PluginRuntimeProtocolStreamFrame = Schema.Schema.Type<
  typeof PluginRuntimeProtocolStreamFrameSchema
>
