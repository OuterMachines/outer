import {
  taskInspectionOpenApiPaths,
  taskInspectionOpenApiSchemas,
} from "#outer/gateway/http/openapi-task-inspection"
import {
  executionSettingsModelsParameter,
  spaceMessageOpenApiPaths,
} from "#outer/gateway/http/openapi-space-messages"
import { sharedSpacesOpenApiPaths } from "#outer/gateway/http/openapi-shared-spaces"
import { joinedPlaceOpenApiPaths } from "#outer/gateway/http/openapi-joined-places"
import { TaskGoalRevisionSchema } from "@outer/gate/contracts/root-goal"

import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"

import {
  AppComposerQueryResultSchema,
  ComposerEntryActionSchema,
  AppEvidenceInspectionResultSchema,
  AppEvidencePageResultSchema,
  AppIntakeResultSchema,
  AppUploadCancelResultSchema,
  AppUploadStatusSchema,
  AppTaskResultSchema,
  EvidenceRecordSchema,
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
  RuntimeEventEnvelopeSchema,
  RuntimeRunTerminalEventSchema,
  SpaceCapabilitiesResultSchema,
  TaskArtifactListingSchema,
  SpaceModelCatalogItemSchema,
  SpaceModelCatalogResultSchema,
  SpacePromptContextProjectionResultSchema,
  SpaceSummarySchema,
  TaskAddressRefSchema,
  TaskExportBundleSchema,
  TaskViewSchema,
} from "@outer/gate"
import { TurnOutcomeSchema } from "@outer/gate/contracts/turn-intake"

import { PersonalRootTreeProjectionSchema } from "@outer/gate/contracts/space-refs"

import { FolderSpaceRegistrationSchema } from "@outer/gate/contracts/space"
import {
  IssueFolderFetchGrantResultSchema,
  FolderLiveDiffFrameSchema,
  FolderSettledDiffFrameSchema,
  SpaceFolderKindListResultSchema,
  SpaceFolderListResultSchema,
  SpaceFolderMentionLookupResultSchema,
  SpaceFolderReceiptListResultSchema,
  SpaceFolderRestrictionSchema,
  SpaceFolderSchema,
  SpaceFolderVersionSchema,
  TaskFolderBindingSetSchema,
} from "@outer/gate/contracts/space-folders"
import {
  decodeUnifiedProductPublicContractSet,
  UNIFIED_PRODUCT_PUBLIC_CONTRACT_SET,
  UnifiedProductPublicContractSetSchema,
} from "@outer/gate/contracts/unified-product-contract-set"
import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import { GatewayUserSchema } from "@outer/gate/contracts/users-auth"

import { INVOCATION_RUNTIME_PROTOCOL_VERSION } from "@outer/invocation-runtime-protocol"
import { RESOURCE_ACCOUNTING_SCHEMA_VERSION } from "@outer/services/resource-accounting"
import { Effect, Predicate, Schema } from "effect"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { sanitizeOuterOpenApi } from "#outer/gateway/http/openapi-sanitizer"
import { openApiComponentSchemas } from "#outer/gateway/http/openapi-schema-components"
import { GATEWAY_API_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-component-schemas"
import { GATEWAY_ERROR_BODY_SCHEMAS } from "@outer/gate/contracts/gateway-error"
import { ContractRevisionRefusedBodySchema } from "@outer/gate/contracts/contract-revision"
import {
  isUnauthenticatedGatewayHttpRoute,
  rateLimitBucketForRequest,
} from "#outer/gateway/http/route-policy"
import { PAIRED_DEVICE_OPERATIONS } from "#outer/gateway/http/paired-device-operations"
import {
  GATEWAY_API_OPERATIONS,
  gatewayApiOperation,
  type GatewayApiOperationContract,
  gatewayApiResponseBinding,
} from "@outer/gate/contracts/gateway-api-operations"
import {
  fleetOpenApiPaths,
  fleetOpenApiSchemas,
  fleetPairingOpenApiPaths,
} from "#outer/gateway/http/openapi-fleet"
import { appsOpenApiPaths } from "#outer/gateway/http/openapi-apps"
import {
  peerOpenApiPaths,
  syncFaultTasksAfterParameter,
} from "#outer/gateway/http/openapi-peer"
import { shellOpenApiPaths } from "#outer/gateway/http/openapi-shell"
import { tasksOpenApiPaths } from "#outer/gateway/http/openapi-tasks"
import {
  workspaceOpenApiComponentSchemas,
  workspaceOpenApiPaths,
} from "#outer/gateway/http/openapi-workspace"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

const OUTER_OPENAPI_GENERATION_VERSIONS = {
  contracts: UNIFIED_PRODUCT_PUBLIC_CONTRACT_SET,
  invocationRuntimeProtocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
  resourceAccountingSchemaVersion: RESOURCE_ACCOUNTING_SCHEMA_VERSION,
} as const

const OuterOpenApiGenerationVersionsSchema = Schema.Struct({
  contracts: UnifiedProductPublicContractSetSchema,
  invocationRuntimeProtocolVersion: Schema.Literal(
    INVOCATION_RUNTIME_PROTOCOL_VERSION,
  ),
  resourceAccountingSchemaVersion: Schema.Literal(
    RESOURCE_ACCOUNTING_SCHEMA_VERSION,
  ),
})

const decodeGenerationVersions = Schema.decodeUnknownEffect(
  OuterOpenApiGenerationVersionsSchema,
)
const decodeOpenApiDocument = Schema.decodeUnknownEffect(
  GatewayJsonObjectSchema,
)

const RuntimeAttemptProgressPropertiesSchema = Schema.Struct({
  runId: NonEmptyStringSchema,
  threadId: Schema.optional(NonEmptyStringSchema),
  spaceSlug: Schema.optional(NonEmptyStringSchema),
  status: Schema.optional(NonEmptyStringSchema),
})

const RuntimeEventEnvelopeFolderLiveDiffSchema = Schema.Struct({
  ...RuntimeEventEnvelopeSchema.fields,
  type: Schema.Literal("folder.diff.live"),
  properties: Schema.Struct({ frame: FolderLiveDiffFrameSchema }),
})

const RuntimeEventEnvelopeFolderSettledDiffSchema = Schema.Struct({
  ...RuntimeEventEnvelopeSchema.fields,
  type: Schema.Literal("folder.diff.settled"),
  properties: Schema.Struct({ frame: FolderSettledDiffFrameSchema }),
})

function runtimeAttemptProgressEventSchema(
  type: "runtime.invocation.started" | "runtime.invocation.updated",
) {
  return Schema.Struct({
    ...RuntimeEventEnvelopeSchema.fields,
    type: Schema.Literal(type),
    properties: RuntimeAttemptProgressPropertiesSchema,
  })
}

const targetSchemas = {
  ...taskInspectionOpenApiSchemas,
  ...fleetOpenApiSchemas,
  AppComposerQueryResult: AppComposerQueryResultSchema,
  ComposerEntryAction: ComposerEntryActionSchema,
  AppEvidenceInspectionResult: AppEvidenceInspectionResultSchema,
  AppEvidencePageResult: AppEvidencePageResultSchema,
  AppIntakeResult: AppIntakeResultSchema,
  AppUploadCancelResult: AppUploadCancelResultSchema,
  AppUploadStatus: AppUploadStatusSchema,
  AppTaskResult: AppTaskResultSchema,
  GatewayUser: GatewayUserSchema,
  TurnOutcome: TurnOutcomeSchema,
  PersonalRootTreeProjection: PersonalRootTreeProjectionSchema,
  TaskArtifactListing: TaskArtifactListingSchema,
  EvidenceRecord: EvidenceRecordSchema,
  ProductPluginLifecycleMutationResult:
    ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshot: ProductPluginLifecycleSnapshotSchema,

  IssueFolderFetchGrantResult: IssueFolderFetchGrantResultSchema,

  FolderSpaceRegistration: FolderSpaceRegistrationSchema,
  SpaceFolder: SpaceFolderSchema,
  SpaceFolderKindListResult: SpaceFolderKindListResultSchema,
  SpaceFolderListResult: SpaceFolderListResultSchema,
  SpaceFolderMentionLookupResult: SpaceFolderMentionLookupResultSchema,
  SpaceFolderReceiptListResult: SpaceFolderReceiptListResultSchema,
  SpaceFolderRestriction: SpaceFolderRestrictionSchema,
  SpaceFolderVersion: SpaceFolderVersionSchema,
  TaskFolderBindingSet: TaskFolderBindingSetSchema,
  GatewayUserSpace: SpaceSummarySchema,
  Space: SpaceSummarySchema,
  RuntimeEventEnvelopeFolderLiveDiff: RuntimeEventEnvelopeFolderLiveDiffSchema,
  RuntimeEventEnvelopeFolderSettledDiff:
    RuntimeEventEnvelopeFolderSettledDiffSchema,
  RuntimeEventEnvelopeRuntimeAttemptFailedOrFinished:
    RuntimeRunTerminalEventSchema,
  RuntimeEventEnvelopeRuntimeAttemptStarted: runtimeAttemptProgressEventSchema(
    "runtime.invocation.started",
  ),
  RuntimeEventEnvelopeRuntimeAttemptUpdated: runtimeAttemptProgressEventSchema(
    "runtime.invocation.updated",
  ),
  SpaceCapabilitiesResult: SpaceCapabilitiesResultSchema,
  SpaceModelCatalogModel: SpaceModelCatalogItemSchema,
  SpaceModelCatalogResult: SpaceModelCatalogResultSchema,
  SpacePromptContextProjectionResult: SpacePromptContextProjectionResultSchema,
  TaskSnapshot: TaskSnapshotSchema,
  TaskGoalRevision: TaskGoalRevisionSchema,
  TaskAddressRef: TaskAddressRefSchema,
  TaskExportBundle: TaskExportBundleSchema,
  TaskView: TaskViewSchema,
  ...GATEWAY_API_COMPONENT_SCHEMAS,
  ...workspaceOpenApiComponentSchemas,
  ...GATEWAY_ERROR_BODY_SCHEMAS,
  OuterContractRevisionRefused: ContractRevisionRefusedBodySchema,
} as const satisfies Record<string, Schema.Top>

type OpenApiRecord = GatewayJsonObject

const isRecord = Schema.is(GatewayJsonObjectSchema)

function acceptingLifecycleDisposition(
  value: GatewayJsonValue | undefined,
): boolean {
  if (Array.isArray(value)) return value.some(acceptingLifecycleDisposition)
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, child]) => {
    if (key === "disposition" || key === "dispositionKind") {
      return !JSON.stringify(child).includes('"not":{}')
    }
    return acceptingLifecycleDisposition(child)
  })
}

function schemaRef(name: string) {
  return { $ref: `#/components/schemas/${name}` }
}

function internalDataResponseRef(name: string, nullable = false) {
  return {
    type: "object",
    properties: {
      ok: { type: "boolean", const: true },
      data: nullable
        ? { oneOf: [schemaRef(name), { type: "null" }] }
        : schemaRef(name),
    },
    required: ["ok", "data"],
    additionalProperties: false,
  }
}

function requiredJsonResponse(description: string, schema: OpenApiRecord) {
  return {
    description,
    content: { "application/json": { schema } },
  }
}

function jsonRequestBody(schema: OpenApiRecord) {
  return {
    required: true,
    content: { "application/json": { schema } },
  }
}

function pathParameter(name: string, description: string) {
  return {
    name,
    in: "path",
    required: true,
    description,
    schema: { type: "string" },
  }
}

function optionalQueryParameter(name: string, description: string) {
  return {
    name,
    in: "query",
    required: false,
    description,
    schema: { type: "string" },
  }
}

function requiredQueryParameter(name: string, description: string) {
  return {
    name,
    in: "query",
    required: true,
    description,
    schema: { type: "string" },
  }
}

const errorResponses = {
  "400": { description: "Bad request" },
  "401": { description: "Unauthorized" },
  "403": { description: "Forbidden" },
  "404": { description: "Not found" },
}

const DECLARED_ANSWER_BODIES = {
  "401": {
    "application/json": {
      schema: {
        anyOf: [
          schemaRef("OuterUnauthorizedError"),
          schemaRef("OuterRefusedResult"),
        ],
      },
    },
  },
  "403": {
    "application/json": {
      schema: {
        anyOf: [
          schemaRef("OuterForbiddenError"),
          schemaRef("OuterRefusedResult"),
          schemaRef("OuterCodedRefusal"),
        ],
      },
    },
  },
  "409": {
    "application/json": {
      schema: schemaRef("OuterConflictError"),
    },
  },
} as const

const GATEWAY_ANSWERS = {
  ...errorResponses,
  "409": { description: "Conflict" },
  "426": requiredJsonResponse(
    "OuterContractRevisionRefused",
    schemaRef("OuterContractRevisionRefused"),
  ),
  "429": { description: "Too many requests" },
  "500": { description: "Internal server error" },
  "503": { description: "Service unavailable" },
} as const

function gatewayAnswerStatuses(
  operation: GatewayApiOperationContract,
): ReadonlyArray<keyof typeof GATEWAY_ANSWERS> {
  const pathname = operation.path.replaceAll(/\{[^}]+\}/gu, "x")
  return [
    "400",
    "403",
    "404",
    "409",
    "426",
    "500",
    "503",
    ...(isUnauthenticatedGatewayHttpRoute({
      method: operation.method,
      pathname,
    })
      ? []
      : (["401"] as const)),
    ...(rateLimitBucketForRequest(operation.method, pathname) === null
      ? []
      : (["429"] as const)),
  ]
}

function pairedManagementPaths(input: {
  readonly name: "folders" | "computers" | "agents"
  readonly snapshot: string
  readonly command: string
  readonly result: string
}) {
  return {
    [`/gateway/v1/apps/${input.name}`]: {
      get: {
        tags: ["paired apps"],
        operationId: `apps.${input.name}.list`,
        summary: `List ${input.name} for an approved paired phone`,
        parameters:
          input.name === "computers" ? [syncFaultTasksAfterParameter] : [],
        responses: {
          "200": requiredJsonResponse(
            input.snapshot,
            schemaRef(input.snapshot),
          ),
          ...errorResponses,
        },
      },
    },
    [`/gateway/v1/apps/${input.name}/command`]: {
      post: {
        tags: ["paired apps"],
        operationId: `apps.${input.name}.change`,
        summary: `Manage ${input.name} with the phone's approved authority`,
        requestBody: jsonRequestBody(schemaRef(input.command)),
        responses: {
          "200": requiredJsonResponse(input.result, schemaRef(input.result)),
          ...(input.name === "folders"
            ? {
                "201": requiredJsonResponse(
                  input.result,
                  schemaRef(input.result),
                ),
              }
            : {}),
          ...errorResponses,
        },
      },
    },
  }
}

function productPluginLifecyclePaths(input: {
  readonly prefix: string
  readonly tags: ReadonlyArray<string>
  readonly operationPrefix: string
}) {
  const mutation = (
    action: "install" | "uninstall" | "enable" | "disable",
    summary: string,
  ) => ({
    [`${input.prefix}/{pluginId}/${action}`]: {
      post: {
        tags: input.tags,
        operationId: `${input.operationPrefix}.${action}`,
        summary,
        parameters: [pathParameter("pluginId", "Stable product plugin id.")],
        requestBody: jsonRequestBody(
          schemaRef("ProductPluginLifecycleCommandInput"),
        ),
        responses: {
          "200": requiredJsonResponse(
            "ProductPluginLifecycleMutationResponse",
            schemaRef("ProductPluginLifecycleMutationResponse"),
          ),
          ...errorResponses,
        },
      },
    },
  })
  return {
    [input.prefix]: {
      get: {
        tags: input.tags,
        operationId: `${input.operationPrefix}.list`,
        summary:
          "List every marketplace plugin with its location, checksum, default mark, install state and download progress",
        responses: {
          "200": requiredJsonResponse(
            "ProductPluginLifecycleSnapshotResponse",
            schemaRef("ProductPluginLifecycleSnapshotResponse"),
          ),
          ...errorResponses,
        },
      },
    },
    ...mutation(
      "install",
      "Download one marketplace plugin, check its checksum and install it",
    ),
    ...mutation("uninstall", "Remove one plugin from this computer"),
    ...mutation("enable", "Turn on one installed plugin"),
    ...mutation("disable", "Turn off one installed plugin"),
  }
}

const spaceFolderPaths = {
  "/gateway/v1/internal/space-folders/kinds": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.listKinds",
      summary: "List trusted Folder kinds",
      responses: {
        "200": requiredJsonResponse(
          "Space Folder kind catalog",
          schemaRef("InternalSpaceFolderKindListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/resources": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.resources",
      summary: "Read this Space’s authorized Versioned Folder bindings",
      parameters: [requiredQueryParameter("spaceId", "Space id.")],
      responses: {
        "200": requiredJsonResponse(
          "Read this Space’s authorized Versioned Folder bindings",
          schemaRef("InternalSpaceResourceViewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/resources/read": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.readResource",
      summary: "Read a committed file through a current Folder binding",
      requestBody: jsonRequestBody(schemaRef("BoundFolderRead")),
      responses: {
        "200": requiredJsonResponse(
          "Read a committed file through a current Folder binding",
          schemaRef("InternalBoundFolderContentResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/resources/template": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.exportTemplate",
      summary:
        "Export selected portable Space requirements and saved workflows",
      requestBody: jsonRequestBody(schemaRef("SpaceTemplateExport")),
      responses: {
        "200": requiredJsonResponse(
          "Export selected portable Space requirements and saved workflows",
          schemaRef("InternalSpaceTemplateResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/resources/plan": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.planResources",
      summary:
        "Review a change to a Space’s Folder bindings and saved workflows",
      requestBody: jsonRequestBody(schemaRef("SpaceResourceProposal")),
      responses: {
        "200": requiredJsonResponse(
          "Review a change to a Space’s Folder bindings and saved workflows",
          schemaRef("InternalSpaceResourcePlanResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/resources/deploy": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.deployResources",
      summary:
        "Apply a reviewed change to a Space’s Folder bindings and saved workflows",
      requestBody: jsonRequestBody(schemaRef("SpaceResourcePlan")),
      responses: {
        "200": requiredJsonResponse(
          "Apply a reviewed change to a Space’s Folder bindings and saved workflows",
          schemaRef("InternalSpaceResourceViewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.list",
      summary: "List Space Folders",
      parameters: [
        requiredQueryParameter("spaceId", "Space id."),
        optionalQueryParameter("includeRevoked", "Include revoked Folders."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "Space Folder list",
          schemaRef("InternalSpaceFolderListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/get": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.get",
      summary: "Get one Space Folder",
      parameters: [requiredQueryParameter("folderId", "Folder id.")],
      responses: {
        "200": requiredJsonResponse(
          "Space Folder",
          schemaRef("InternalSpaceFolderResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/head": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.head",
      summary: "Get the available Folder head",
      parameters: [requiredQueryParameter("folderId", "Folder id.")],
      responses: {
        "200": requiredJsonResponse(
          "Space Folder head",
          schemaRef("InternalSpaceFolderVersionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/version": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.getVersion",
      summary: "Get one Folder version",
      parameters: [requiredQueryParameter("versionId", "Folder version id.")],
      responses: {
        "200": requiredJsonResponse(
          "Space Folder version",
          schemaRef("InternalSpaceFolderVersionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/receipts": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.listReceipts",
      summary: "List durable Folder receipts",
      parameters: [
        requiredQueryParameter("spaceId", "Space id."),
        optionalQueryParameter("folderId", "Folder id."),
        optionalQueryParameter("taskId", "Task id."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "Space Folder receipts",
          schemaRef("InternalSpaceFolderReceiptListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mentions": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.lookupMentions",
      summary: "Resolve Folder mention handles",
      parameters: [
        requiredQueryParameter("handle", "One or more Folder handles."),
        optionalQueryParameter("spaceId", "One or more Space ids."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "Space Folder mention lookup",
          schemaRef("InternalSpaceFolderMentionLookupResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/credential-binding/configure": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.configureCredentialBinding",
      summary:
        "Configure the host credential target of an existing Folder binding",
      requestBody: jsonRequestBody(
        schemaRef("ConfigureFolderCredentialBindingInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "Configured Folder credential binding",
          schemaRef("InternalFolderCredentialBindingResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/register": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.register",
      summary: "Register a provider-backed Folder",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderRegistrationInput")),
      responses: {
        "201": requiredJsonResponse(
          "Registered Space Folder",
          schemaRef("InternalSpaceFolderResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/sharing": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.sharing",
      summary: "Get a Folder's members and attachments",
      parameters: [requiredQueryParameter("folderId", "Folder id.")],
      responses: {
        "200": requiredJsonResponse(
          "Folder members and attachments",
          schemaRef("InternalSpaceFolderSharingResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mirrors": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.mirrors.list",
      summary: "List synced local folders across your computers",
      parameters: [optionalQueryParameter("folderId", "Optional Folder id.")],
      responses: {
        "200": requiredJsonResponse(
          "Synced folders across paired computers",
          schemaRef("InternalFolderMirrorsListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mirrors/inspect": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.mirrors.inspect",
      summary:
        "Preflight-check a local path on this or another paired computer",
      requestBody: jsonRequestBody(schemaRef("FolderMirrorInspectInput")),
      responses: {
        "200": requiredJsonResponse(
          "Preflight inspection result",
          schemaRef("InternalFolderMirrorInspectResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mirrors/bind": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.mirrors.bind",
      summary:
        "Sync a Folder to a local path on this or another paired computer",
      requestBody: jsonRequestBody(schemaRef("FolderMirrorBindInput")),
      responses: {
        "200": requiredJsonResponse(
          "Bound local mirror",
          schemaRef("InternalFolderMirrorBindResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mirrors/unbind": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.mirrors.unbind",
      summary: "Stop syncing a Folder to disk without deleting local files",
      requestBody: jsonRequestBody(schemaRef("FolderMirrorUnbindInput")),
      responses: {
        "200": requiredJsonResponse(
          "Unbind result",
          schemaRef("InternalFolderMirrorUnbindResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mirrors/update": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.mirrors.update",
      summary: "Pause, resume, or change sync settings on a local mirror",
      requestBody: jsonRequestBody(schemaRef("FolderMirrorUpdateInput")),
      responses: {
        "200": requiredJsonResponse(
          "Updated local mirror",
          schemaRef("InternalFolderMirrorUpdateResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/mirrors/sync": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.mirrors.sync",
      summary: "Trigger an immediate sync for a local mirror",
      requestBody: jsonRequestBody(schemaRef("FolderMirrorSyncInput")),
      responses: {
        "200": requiredJsonResponse(
          "Synced local mirror state",
          schemaRef("InternalFolderMirrorSyncResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/authority": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.setAuthority",
      summary: "Convert a Folder between Synced (Lead) and Direct modes",
      requestBody: jsonRequestBody(schemaRef("FolderAuthoritySetInput")),
      responses: {
        "200": requiredJsonResponse(
          "Updated Folder authority and local mirror",
          schemaRef("InternalFolderAuthoritySetResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/volumes": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.listVolumes",
      summary: "List the signed-in owner’s Volumes and verified locations",
      responses: {
        "200": requiredJsonResponse(
          "Hosted and replicated Volumes",
          schemaRef("InternalVolumeListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/{folderId}/volume": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.volumes",
      summary:
        "Manage a private Volume, verify selected chunks and move its writer",
      parameters: [pathParameter("folderId", "Space Folder id.")],
      requestBody: jsonRequestBody(schemaRef("VolumeInput")),
      responses: {
        "200": requiredJsonResponse(
          "Volume data or a scoped resource failure",
          schemaRef("InternalVolumeResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/{folderId}/files/committed": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.files.committed",
      summary:
        "List a committed directory, resolve a file or read its verified bytes as the Folder owner",
      parameters: [pathParameter("folderId", "Space Folder id.")],
      requestBody: jsonRequestBody(schemaRef("CommittedFolderFilesInput")),
      responses: {
        "200": requiredJsonResponse(
          "Committed Folder data or a scoped resource failure",
          schemaRef("InternalCommittedFolderFilesResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/{folderId}/files": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.files.list",
      summary: "List files and directories inside a Space Folder",
      parameters: [
        pathParameter("folderId", "Space Folder id."),
        optionalQueryParameter(
          "spaceId",
          "Apply this Space’s current Volume access and publication permissions.",
        ),
        optionalQueryParameter(
          "pendingFrom",
          "Computer holding the selected pending version. Supply with pendingVersion.",
        ),
        optionalQueryParameter(
          "pendingVersion",
          "Version to preview read-only from the authorized writer. Supply with pendingFrom.",
        ),
        optionalQueryParameter(
          "reviewVersion",
          "A saved or accepted conflict version to review read-only as the Folder owner.",
        ),
        optionalQueryParameter("path", "Optional relative directory path."),
        optionalQueryParameter("query", "Optional recursive filename search."),
        optionalQueryParameter(
          "limit",
          "Optional maximum number of entries to return.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "Directory listing for the Folder",
          schemaRef("InternalFolderFilesListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/{folderId}/files/content": {
    get: {
      tags: ["space folders"],
      operationId: "spaceFolders.files.content",
      summary: "Stream a file's bytes from inside a Space Folder",
      parameters: [
        pathParameter("folderId", "Space Folder id."),
        optionalQueryParameter(
          "spaceId",
          "Apply this Space’s current Volume access and publication permissions.",
        ),
        optionalQueryParameter(
          "pendingFrom",
          "Computer holding the selected pending version. Supply with pendingVersion.",
        ),
        optionalQueryParameter(
          "pendingVersion",
          "Version to preview read-only from the authorized writer. Supply with pendingFrom.",
        ),
        optionalQueryParameter(
          "reviewVersion",
          "A saved or accepted conflict version to review read-only as the Folder owner.",
        ),
        optionalQueryParameter("path", "Relative path to the file."),
        optionalQueryParameter(
          "revision",
          "Require this published Volume revision at the selected path.",
        ),
        {
          name: "Range",
          in: "header",
          required: false,
          description: "One byte range of the published Volume file.",
          schema: { type: "string" },
        },
        optionalQueryParameter(
          "download",
          "Set to 1 to return an attachment Content-Disposition header.",
        ),
      ],
      responses: {
        "200": {
          description: "The file's bytes streamed for preview or download.",
          headers: {
            "Accept-Ranges": { schema: { type: "string", const: "bytes" } },
            "Content-Disposition": { schema: { type: "string" } },
            "Content-Length": { schema: { type: "integer", minimum: 0 } },
            "X-Content-Type-Options": {
              schema: { type: "string", const: "nosniff" },
            },
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        "206": {
          description:
            "Verified byte range from a single published Volume revision.",
          headers: {
            "Accept-Ranges": { schema: { type: "string", const: "bytes" } },
            "Content-Range": { schema: { type: "string" } },
            "Content-Length": { schema: { type: "integer", minimum: 1 } },
            "Content-Disposition": { schema: { type: "string" } },
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        "416": {
          description:
            "The requested range cannot be served for this Volume revision.",
          headers: {
            "Accept-Ranges": { schema: { type: "string", const: "bytes" } },
            "Content-Range": { schema: { type: "string" } },
          },
        },
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/{folderId}/files/mutate": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.files.mutate",
      summary:
        "Edit a Managed Folder or conditionally publish or delete Volume files",
      parameters: [
        pathParameter("folderId", "Space Folder id."),
        optionalQueryParameter(
          "spaceId",
          "Apply this Space’s current Volume access and publication permissions.",
        ),
        optionalQueryParameter(
          "path",
          "Target path for a streamed Volume upload.",
        ),
        optionalQueryParameter(
          "generation",
          "Current writer generation for a streamed Volume upload.",
        ),
        optionalQueryParameter(
          "expected",
          "Expected published revision, or absent to create a file.",
        ),
        optionalQueryParameter(
          "commitId",
          "Stable sha256 identifier for replaying a streamed Volume upload.",
        ),
      ],
      requestBody: {
        required: true,
        description:
          "Send JSON up to 16 MiB or stream one Volume file as octet-stream with path, generation, expected and an optional stable commitId. The default Gateway accepts requests up to 128 MiB. Larger or resumable uploads require the chunked Volume owner protocol.",
        content: {
          "application/json": { schema: schemaRef("FolderFilesMutateInput") },
          "application/octet-stream": {
            schema: { type: "string", format: "binary" },
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Updated Folder version and affected paths",
          schemaRef("InternalFolderFilesMutateResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/attach": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.attach",
      summary: "Attach a Folder to one of the acting person's Spaces",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderAttachmentInput")),
      responses: {
        "200": requiredJsonResponse(
          "Folder members and attachments",
          schemaRef("InternalSpaceFolderSharingResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/detach": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.detach",
      summary: "Detach a Folder from a Space",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderAttachmentInput")),
      responses: {
        "200": requiredJsonResponse(
          "Folder members and attachments",
          schemaRef("InternalSpaceFolderSharingResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/revoke": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.revoke",
      summary: "Revoke a Space Folder",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderRevocationInput")),
      responses: {
        "200": requiredJsonResponse(
          "Revoked Space Folder",
          schemaRef("InternalSpaceFolderResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/restrict": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.restrict",
      summary: "Restrict Folder access",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderRestrictionInput")),
      responses: {
        "201": requiredJsonResponse(
          "Space Folder restriction",
          schemaRef("InternalSpaceFolderRestrictionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/lift-restriction": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.liftRestriction",
      summary: "Lift a Folder restriction",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderRestrictionInput")),
      responses: {
        "200": requiredJsonResponse(
          "Lifted Space Folder restriction",
          schemaRef("InternalSpaceFolderRestrictionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/rename": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.renameMention",
      summary: "Rename a Folder mention handle",
      requestBody: jsonRequestBody(schemaRef("SpaceFolderMentionRenameInput")),
      responses: {
        "200": requiredJsonResponse(
          "Renamed Space Folder",
          schemaRef("InternalSpaceFolderResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/task-bindings": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.bindTask",
      summary: "Resolve and bind Folders to Task",
      requestBody: jsonRequestBody(schemaRef("TaskFolderBindingRequest")),
      responses: {
        "201": requiredJsonResponse(
          "Task Folder bindings",
          schemaRef("InternalTaskFolderBindingSetResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-folders/task-binding-proposals": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.proposeTaskBindings",
      summary: "Propose worker- or workflow-authored Task Folder bindings",
      requestBody: jsonRequestBody(schemaRef("TaskFolderBindingProposal")),
      responses: {
        "201": requiredJsonResponse(
          "Task Folder bindings or expansion request",
          schemaRef("InternalTaskFolderBindingSetResponse"),
        ),
        ...errorResponses,
      },
    },
  },

  "/gateway/v1/internal/space-folders/fetch-grants": {
    post: {
      tags: ["space folders"],
      operationId: "spaceFolders.issueFetchGrant",
      summary: "Issue a short-lived computer-scoped fetch grant",
      requestBody: jsonRequestBody(schemaRef("IssueFolderFetchGrantInput")),
      responses: {
        "201": requiredJsonResponse(
          "Folder fetch grant",
          schemaRef("InternalIssueFolderFetchGrantResponse"),
        ),
        ...errorResponses,
      },
    },
  },
}

const targetPaths = {
  ...spaceFolderPaths,
  "/gateway/v1/internal/users/me/spaces/tree": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.personalTree.get",
      summary: "Project the authenticated viewer's personal Space tree",
      responses: {
        "200": requiredJsonResponse(
          "Authenticated viewer-relative personal Space tree",
          schemaRef("InternalPersonalRootTreeProjectionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/name": {
    get: {
      tags: ["users"],
      operationId: "users.me.name.get",
      summary: "Read what Outer calls the person",
      responses: {
        "200": requiredJsonResponse(
          "The person's name from their account Space, or null",
          schemaRef("PersonName"),
        ),
        ...errorResponses,
      },
    },
    put: {
      tags: ["users"],
      operationId: "users.me.name.update",
      summary: "Set what Outer calls the person",
      requestBody: jsonRequestBody(schemaRef("PersonNameUpdateInput")),
      responses: {
        "200": requiredJsonResponse(
          "The person's name as committed to their account Space",
          schemaRef("PersonName"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/documents": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.documents.get",
      summary:
        "Read the Space's documents at the current version of its folder",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      responses: {
        "200": requiredJsonResponse(
          "The Space's documents and the people their mentions can name",
          schemaRef("InternalSpaceDocumentsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/documents/assets/{assetPath}":
    {
      get: {
        tags: ["spaces"],
        operationId: "spaces.documents.asset",
        summary:
          "Read an image file of the Space's documents at the current version of its folder, with its bytes in base64",
        parameters: [
          pathParameter("spaceSlug", "Space slug."),
          pathParameter(
            "assetPath",
            "The image's path inside the documents folder, URL-encoded as one segment.",
          ),
        ],
        responses: {
          "200": requiredJsonResponse(
            "The image's media type, digest and bytes",
            schemaRef("InternalSpaceDocumentAssetResponse"),
          ),
          ...errorResponses,
        },
      },
    },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/plugin-views": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.pluginViews.list",
      summary:
        "List the views of the Space's plugins whose file holds a document with content",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      responses: {
        "200": requiredJsonResponse(
          "Each shown plugin view's plugin, label, icon and file digest",
          schemaRef("InternalSpacePluginViewsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/plugin-views/{pluginId}": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.pluginViews.get",
      summary: "Read one plugin's view in the Space with its document",
      parameters: [
        pathParameter("spaceSlug", "Space slug."),
        pathParameter("pluginId", "The plugin whose view to read."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "The plugin's view and its outer.ui-document",
          schemaRef("InternalSpacePluginViewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/plugin-views/{pluginId}/pages/{pageId}":
    {
      get: {
        tags: ["spaces"],
        operationId: "spaces.pluginViews.pages.get",
        summary:
          "Read one page of a plugin's view in the Space with its document",
        parameters: [
          pathParameter("spaceSlug", "Space slug."),
          pathParameter(
            "pluginId",
            "The plugin whose view the page belongs to.",
          ),
          pathParameter("pageId", "The page to read."),
        ],
        responses: {
          "200": requiredJsonResponse(
            "The view's page and its outer.ui-document",
            schemaRef("InternalSpacePluginViewPageResponse"),
          ),
          ...errorResponses,
        },
      },
    },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/instructions": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.instructions.get",
      summary: "Read the Space's instructions at its current rules version",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      responses: {
        "200": requiredJsonResponse(
          "The Space's instructions and the rules version they were read at",
          schemaRef("InternalSpaceInstructionsResponse"),
        ),
        ...errorResponses,
      },
    },
    put: {
      tags: ["spaces"],
      operationId: "spaces.instructions.update",
      summary:
        "Change the Space's instructions as the person's own rules change",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      requestBody: jsonRequestBody(schemaRef("SpaceInstructionsUpdateInput")),
      responses: {
        "200": requiredJsonResponse(
          "The Space's instructions at the rules version the change committed",
          schemaRef("InternalSpaceInstructionsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  ...productPluginLifecyclePaths({
    prefix: "/gateway/v1/internal/users/me/product-plugins",
    tags: ["product plugins"],
    operationPrefix: "productPlugins",
  }),
  "/gateway/v1/internal/users/me/product-plugins/downloads": {
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.downloads",
      summary:
        "Start background downloads of marketplace plugins, or retry ones that kept failing",
      requestBody: jsonRequestBody(schemaRef("ProductPluginDownloadsInput")),
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginLifecycleSnapshotResponse",
          schemaRef("ProductPluginLifecycleSnapshotResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/updates": {
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.updates",
      summary:
        "Update installed plugins, or all of them, to the newest builds the marketplace lists for this Gateway",
      requestBody: jsonRequestBody(schemaRef("ProductPluginUpdatesInput")),
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginLifecycleSnapshotResponse",
          schemaRef("ProductPluginLifecycleSnapshotResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/{pluginId}/edit-copy": {
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.editCopy",
      summary: "Make a copy of a plugin that Tasks in a Space can edit",
      parameters: [pathParameter("pluginId", "Stable product plugin id.")],
      requestBody: jsonRequestBody(schemaRef("ProductPluginEditCopyInput")),
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginEditCopyResult",
          schemaRef("ProductPluginEditCopyResult"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/rollback": {
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.rollback",
      summary:
        "Go back to the earlier build of a marketplace plugin that this computer holds",
      requestBody: jsonRequestBody(schemaRef("ProductPluginRollbackInput")),
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginLifecycleSnapshotResponse",
          schemaRef("ProductPluginLifecycleSnapshotResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/names": {
    get: {
      tags: ["product plugins"],
      operationId: "productPlugins.names",
      summary:
        "List every app this Outer offers by id and name, installed or not",
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginNames",
          schemaRef("ProductPluginNames"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/update-history": {
    get: {
      tags: ["product plugins"],
      operationId: "productPlugins.updateHistory",
      summary: "Read the update passes this Outer's computers ran",
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginUpdateHistory",
          schemaRef("ProductPluginUpdateHistory"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/marketplaces": {
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.marketplaces.change",
      summary: "Add or remove a plugin marketplace",
      requestBody: jsonRequestBody(
        schemaRef("ProductPluginMarketplaceCommand"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginLifecycleSnapshotResponse",
          schemaRef("ProductPluginLifecycleSnapshotResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/marketplaces/refresh": {
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.marketplaces.refresh",
      summary: "Read every plugin marketplace again now",
      responses: {
        "200": requiredJsonResponse(
          "ProductPluginLifecycleSnapshotResponse",
          schemaRef("ProductPluginLifecycleSnapshotResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/product-plugins/folders": {
    get: {
      tags: ["product plugins"],
      operationId: "productPlugins.folders.list",
      summary: "List local plugin folders and their available plugins",
      responses: {
        "200": requiredJsonResponse(
          "Local plugin folders",
          schemaRef("PluginFoldersResponse"),
        ),
        ...errorResponses,
      },
    },
    post: {
      tags: ["product plugins"],
      operationId: "productPlugins.folders.change",
      summary:
        "Add or remove a local plugin folder, or install a selected local plugin",
      requestBody: jsonRequestBody(schemaRef("PluginFolderCommand")),
      responses: {
        "200": requiredJsonResponse(
          "Local plugin folders",
          schemaRef("PluginFoldersResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  ...productPluginLifecyclePaths({
    prefix: "/gateway/v1/apps/product-plugins",
    tags: ["paired apps"],
    operationPrefix: "apps.appProductPlugins",
  }),
  ...pairedManagementPaths({
    name: "agents",
    snapshot: "AppAgentsSnapshotResponse",
    command: "AppAgentCommand",
    result: "AppAgentsSnapshotResponse",
  }),
  ...pairedManagementPaths({
    name: "folders",
    snapshot: "AppFoldersSnapshotResponse",
    command: "AppFolderCommand",
    result: "AppFolderCommandResponse",
  }),
  ...pairedManagementPaths({
    name: "computers",
    snapshot: "AppComputersSnapshotResponse",
    command: "AppComputerCommand",
    result: "AppComputerCommandResponse",
  }),
  "/gateway/v1/apps/served-ports/resolve": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.servedPorts.resolve",
      summary:
        "What a port a Task opened is for this app now, from the computer it is connected through",
      requestBody: jsonRequestBody(schemaRef("ServedPortRef")),
      responses: {
        "200": requiredJsonResponse(
          "ServedPortView",
          schemaRef("ServedPortView"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/composer/query": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.pairedComposer.query",
      summary: "Query the paired-app Composer registry",
      requestBody: jsonRequestBody(schemaRef("AppComposerQueryInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppComposerQueryResponse",
          schemaRef("AppComposerQueryResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/uploads": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.appUploads.start",
      summary: "Start or resume one bounded paired-app upload",
      requestBody: jsonRequestBody(schemaRef("AppUploadStartInput")),
      responses: {
        "201": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
        "507": { description: "The Space's storage lacks room for the upload" },
      },
    },
  },
  "/gateway/v1/apps/uploads/{uploadId}/chunks": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.appUploads.append",
      summary: "Append or replay one bounded upload chunk",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("AppUploadChunkInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/uploads/{uploadId}/complete": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.appUploads.complete",
      summary: "Complete one paired-app upload and obtain a stable reference",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("AppUploadCompleteInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/uploads/{uploadId}/cancel": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.appUploads.cancel",
      summary: "Cancel one paired-app upload without existence disclosure",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("AppUploadCancelInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadCancelResponse",
          schemaRef("AppUploadCancelResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/fleet-session/exchange": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.fleet-session.exchange",
      summary:
        "Exchange a signed device proof or managed workload credential for a computer-local session",
      security: [],
      requestBody: jsonRequestBody(schemaRef("FleetSessionExchangeRequest")),
      responses: {
        "200": requiredJsonResponse(
          "FleetSessionExchangeResponse",
          schemaRef("FleetSessionExchangeResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/intake": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.appIntake.submit",
      summary: "Send a paired-app turn to a root or answer a request",
      requestBody: jsonRequestBody(schemaRef("AppIntakeInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppIntakeResponse",
          schemaRef("AppIntakeResponse"),
        ),
        "201": requiredJsonResponse(
          "AppIntakeResponse",
          schemaRef("AppIntakeResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/authorizations": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appTask.authorizations",
      summary:
        "Read bounded person-addressed authorizations, and their legal interaction replies, for a Task and the Tasks under it",
      parameters: [
        pathParameter(
          "taskId",
          "Id of any Task you can read; the answer covers that Task and the Tasks under it.",
        ),
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        },
        {
          name: "cursor",
          in: "query",
          schema: { type: "string" },
          description:
            "JSON cursor returned by the previous page; refresh after a 409.",
        },
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskAuthorizationPage",
          schemaRef("TaskAuthorizationPageResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/passwords": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.passwords.save",
      summary: "apps.passwords.save",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("PasswordTokenSaveCommand"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse("Result", schemaRef("PasswordEntry")),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/devices": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.devices.list",
      summary: "apps.devices.list",
      parameters: [],
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayUserAppConnectionsList"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/devices/sign-ins": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.devices.signIns",
      summary: "apps.devices.signIns",
      parameters: [],
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayUserAccessTokensList"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/devices/clients/{id}/revoke": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.devices.revokeClient",
      summary: "apps.devices.revokeClient",
      parameters: [pathParameter("id", "Device ID")],
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayUserAppConnectionRevoke"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/devices/sign-ins/{id}/revoke": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.devices.revokeSignIn",
      summary: "apps.devices.revokeSignIn",
      parameters: [pathParameter("id", "Device ID")],
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayUserAccessTokenRevoke"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.spaces.create",
      summary: "apps.spaces.create",
      parameters: [],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayUserSpaceCreateInput"),
          },
        },
      },
      responses: {
        "201": requiredJsonResponse(
          "Result",
          schemaRef("GatewayUserSpaceResponse"),
        ),
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayUserSpaceResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/config-drafts": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.configDrafts.submit",
      summary: "apps.configDrafts.submit",
      parameters: [],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("AppConfigDraftSubmitInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("ConfigDraftSubmittedResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/folders/create": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.folders.create",
      summary: "apps.folders.create",
      parameters: [],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: schemaRef("AppFolderCreateInput") },
        },
      },
      responses: {
        "201": requiredJsonResponse(
          "Result",
          schemaRef("AppFolderCommandResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/device-pairings": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.devicePairings.create",
      summary: "apps.devicePairings.create",
      parameters: [],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: schemaRef("DevicePairingCreateBody") },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayDevicePairingCreated"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/device-pairings/{pairingId}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.devicePairings.get",
      summary: "apps.devicePairings.get",
      parameters: [pathParameter("pairingId", "Pairing ID")],
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("GatewayDevicePairingState"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/retention": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.retention",
      summary: "apps.spaces.retention",
      parameters: [pathParameter("slug", "Space slug")],
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("SpaceRetentionStatus"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/retention/deletion-preview": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.spaces.deletionPreview",
      summary: "apps.spaces.deletionPreview",
      parameters: [pathParameter("slug", "Space slug")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("RetentionDeletionPreviewInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Result",
          schemaRef("SpaceRetentionPreview"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/retention/delete-space": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.spaces.delete",
      summary: "apps.spaces.delete",
      parameters: [pathParameter("slug", "Space slug")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("RetentionDeleteSpaceInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse("Result", schemaRef("RetentionJob")),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.providers.list",
      summary: "list provider connection",
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthProvidersList"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers/{providerId}/api-key": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.providers.connectApiKey",
      summary: "connectApiKey provider connection",
      parameters: [pathParameter("providerId", "Provider ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayProviderAuthApiKeyInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthMutationResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers/{providerId}/token": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.providers.connectToken",
      summary: "connectToken provider connection",
      parameters: [pathParameter("providerId", "Provider ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayProviderAuthTokenInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthMutationResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers/{providerId}/disconnect": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.providers.disconnect",
      summary: "disconnect provider connection",
      parameters: [pathParameter("providerId", "Provider ID")],
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthMutationResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers/{providerId}/oauth/authorize": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.providers.authorize",
      summary: "authorize provider connection",
      parameters: [pathParameter("providerId", "Provider ID")],
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthStepResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers/{providerId}/oauth/callback": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.providers.reply",
      summary: "reply provider connection",
      parameters: [pathParameter("providerId", "Provider ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayProviderAuthOAuthCallbackInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthStepResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/providers/{providerId}/oauth/cancel": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.providers.cancel",
      summary: "cancel provider connection",
      parameters: [pathParameter("providerId", "Provider ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayProviderAuthOAuthCancelInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Provider connection",
          schemaRef("GatewayProviderAuthMutationResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/plugins": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.plugins.list",
      summary: "list plugin account settings",
      responses: {
        "200": requiredJsonResponse(
          "Plugin settings",
          schemaRef("GatewayUserPluginsListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/plugins/spaces/{spaceSlug}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.plugins.space.get",
      summary:
        "Read the plugins on in a Space that have an account or settings to set for it, with the values the Space keeps, as a paired app",
      parameters: [pathParameter("spaceSlug", "The Space's slug.")],
      responses: {
        "200": requiredJsonResponse(
          "GatewaySpacePluginsResponse",
          schemaRef("GatewaySpacePluginsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/plugins/{pluginId}/accounts": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.plugins.accounts.change",
      summary:
        "Add one of the person's accounts to a plugin by one of its ways, repair, rename, remove or make one the default, or choose the account a Space uses, as the person's paired app",
      parameters: [pathParameter("pluginId", "The installed plugin's id.")],
      requestBody: jsonRequestBody(
        schemaRef("GatewayUserPluginAccountsChangeInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayUserPluginAccountsChangeResponse",
          schemaRef("GatewayUserPluginAccountsChangeResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/plugins/{pluginId}/settings": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.plugins.settings",
      summary: "settings plugin account settings",
      parameters: [pathParameter("pluginId", "Plugin ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayUserPluginSettingsInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Plugin settings",
          schemaRef("GatewayUserPluginSettingsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/plugins/{pluginId}/setup": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.plugins.setup",
      summary: "setup plugin account settings",
      parameters: [pathParameter("pluginId", "Plugin ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayUserPluginSetupStartInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Plugin settings",
          schemaRef("GatewayUserPluginSetupStartResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/plugins/{pluginId}/pair": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.plugins.pair",
      summary: "pair plugin account settings",
      parameters: [pathParameter("pluginId", "Plugin ID")],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("GatewayUserPluginPairInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Plugin settings",
          schemaRef("GatewayUserPluginPairResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/profile": {
    patch: {
      tags: ["paired apps"],
      operationId: "apps.spaces.profile.update",
      summary: "Update the authorized Space's profile",
      parameters: [pathParameter("slug", "Space slug")],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: schemaRef("AppSpaceProfilePatch") },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Space profile",
          schemaRef("GatewayUserSpaceResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/execution-settings": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.spaces.executionSettings.update",
      summary: "Update the authorized Space's execution settings",
      parameters: [
        pathParameter("slug", "Space slug"),
        executionSettingsModelsParameter,
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("AppSpaceExecutionSettingsInput"),
          },
        },
      },
      responses: {
        "200": requiredJsonResponse(
          "Space execution settings",
          schemaRef("GatewaySpaceMessageActionResponse"),
        ),
        ...errorResponses,
      },
    },
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.executionSettings",
      summary: "Read the authorized Space's execution settings",
      parameters: [
        pathParameter("slug", "Space slug"),
        executionSettingsModelsParameter,
      ],
      responses: {
        "200": requiredJsonResponse(
          "Space execution settings",
          schemaRef("GatewaySpaceMessageActionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/folders": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.folders",
      summary: "List the authorized Space's folders and local copies",
      parameters: [pathParameter("slug", "Space slug")],
      responses: {
        "200": requiredJsonResponse(
          "Space folders",
          schemaRef("AppSpaceFoldersResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/tasks": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.tasks",
      summary: "Read visible work in the authorized Space",
      parameters: [pathParameter("slug", "Space slug")],
      responses: {
        "200": requiredJsonResponse(
          "Space tasks",
          schemaRef("GatewayTaskListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/documents": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.documents",
      summary: "Read the authorized Space's documents",
      parameters: [pathParameter("slug", "Space slug")],
      responses: {
        "200": requiredJsonResponse(
          "Space documents",
          schemaRef("InternalSpaceDocumentsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/documents/assets/{assetPath}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.documentAsset",
      summary: "Read an image in the authorized Space's documents",
      parameters: [
        pathParameter("slug", "Space slug"),
        pathParameter("assetPath", "Image path, URL-encoded as one segment"),
      ],
      responses: {
        "200": requiredJsonResponse(
          "Document image",
          schemaRef("InternalSpaceDocumentAssetResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/spaces/{slug}/conversation": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.spaces.conversation",
      summary: "Read the authorized Space conversation",
      parameters: [pathParameter("slug", "Space slug")],
      responses: {
        "200": requiredJsonResponse(
          "SpaceConversation",
          schemaRef("SpaceConversation"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/reactions": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.appTask.react",
      summary: "Add or remove the paired person's message reaction",
      parameters: [pathParameter("taskId", "Conversation Task id")],
      requestBody: jsonRequestBody(schemaRef("ConversationReactionInput")),
      responses: {
        "200": requiredJsonResponse(
          "TaskTranscript",
          schemaRef("TaskTranscript"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/transcript": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appTask.transcript",
      summary: "Read the authorized Task thread",
      parameters: [
        pathParameter("taskId", "Task id"),
        optionalQueryParameter(
          "after",
          "The cursor an earlier read of this thread returned: what came since it, and again each earlier item whose view changed since, such as a turn since taken or a message since delivered to its channel.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskTranscript",
          schemaRef("TaskTranscript"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/snapshot": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appTask.snapshot",
      summary:
        "Read the command snapshot of a Task and the Tasks under it, with its Task tree's heads",
      parameters: [
        pathParameter(
          "taskId",
          "Id of any Task you can read; the snapshot's subject is that Task.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "AppTaskSnapshotResponse",
          schemaRef("AppTaskSnapshotResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/space-thread/snapshots": {
    post: {
      tags: ["space thread"],
      operationId: "internal.spaceThread.snapshot",
      summary:
        "Project the viewer-fenced Main, Space, or root Task thread snapshot with anchored folds, counts, and delivery state",
      requestBody: jsonRequestBody(schemaRef("SpaceThreadSnapshotInput")),
      responses: {
        ...errorResponses,
        "200": requiredJsonResponse(
          "SpaceThreadSnapshot",
          schemaRef("SpaceThreadSnapshotResponse"),
        ),
      },
    },
  },
  "/gateway/v1/internal/space-thread/started-runs": {
    post: {
      tags: ["space thread"],
      operationId: "internal.spaceThread.startedRuns",
      summary:
        "Fold the Tasks a conversation started since a time into the runs its started-Task cards show between the given messages",
      requestBody: jsonRequestBody(schemaRef("SpaceThreadStartedRunsInput")),
      responses: {
        ...errorResponses,
        "200": requiredJsonResponse(
          "SpaceThreadStartedRuns",
          schemaRef("SpaceThreadStartedRunsResponse"),
        ),
      },
    },
  },
  "/gateway/v1/internal/space-thread/ask-answers": {
    post: {
      tags: ["space thread"],
      operationId: "internal.spaceThread.answerAsk",
      summary:
        "Answer a child-root Task ask from the Main, Space, or root Task tier it rendered at; the answer is written once in the child Task",
      requestBody: jsonRequestBody(schemaRef("SpaceThreadAskAnswerInput")),
      responses: {
        ...errorResponses,
        "200": requiredJsonResponse(
          "SpaceThreadAskAnswer",
          schemaRef("SpaceThreadAskAnswerResponse"),
        ),
      },
    },
  },
  "/gateway/v1/internal/space-thread/config-drafts": {
    post: {
      tags: ["space thread"],
      operationId: "internal.spaceThread.submitConfigDraft",
      summary:
        "Submit a drafted change the person edited on its card: the Gateway applies it as the person and answers the card",
      requestBody: jsonRequestBody(
        schemaRef("SpaceThreadConfigDraftSubmitInput"),
      ),
      responses: {
        ...errorResponses,
        "200": requiredJsonResponse(
          "ConfigDraftSubmitted",
          schemaRef("ConfigDraftSubmittedResponse"),
        ),
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appTask.get",
      summary: "Inspect paired-app Task",
      parameters: [pathParameter("taskId", "Task id.")],
      responses: {
        "200": requiredJsonResponse(
          "AppTaskResponse",
          schemaRef("AppTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/evidence": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appEvidence.list",
      summary: "Page paired-app Task Evidence",
      parameters: [
        pathParameter("taskId", "Task id."),
        optionalQueryParameter(
          "limit",
          "Maximum page size, from 1 through 100.",
        ),
        optionalQueryParameter("cursor", "Opaque Evidence page cursor."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "AppEvidencePageResponse",
          schemaRef("AppEvidencePageResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/evidence/{evidenceId}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appEvidence.inspect",
      summary: "Inspect Task-scoped paired-app Evidence",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("evidenceId", "Evidence id."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "AppEvidenceInspectionResponse",
          schemaRef("AppEvidenceInspectionResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/entries/{entryId}/files/{sha256}": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appMessageFile.content",
      summary:
        "Read the bytes of a file a message carries: one a person attached to a turn or one a Task sent with a message",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter(
          "entryId",
          "The turn's or sent message's Journal entry id.",
        ),
        pathParameter(
          "sha256",
          "The file's sha256 digest, as its record names it.",
        ),
      ],
      responses: {
        "200": {
          description:
            "The file's bytes, served as a download to a person who may read the entry that names it.",
          headers: {
            "Content-Disposition": { schema: { type: "string" } },
            "Content-Length": { schema: { type: "integer", minimum: 0 } },
            "X-Content-Type-Options": {
              schema: { type: "string", const: "nosniff" },
            },
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/evidence/{evidenceId}/content": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.appEvidence.content",
      summary: "Read authorized paired-app Evidence artifact content",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("evidenceId", "Evidence id."),
      ],
      responses: {
        "200": {
          description: "Bounded verified Evidence artifact bytes.",
          headers: {
            "Content-Disposition": { schema: { type: "string" } },
            "Content-Length": { schema: { type: "integer", minimum: 0 } },
            "X-Content-Type-Options": {
              schema: { type: "string", const: "nosniff" },
            },
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...errorResponses,
        "416": {
          description:
            "The content is served whole; a Range request is refused",
          headers: {
            "Accept-Ranges": { schema: { type: "string", const: "none" } },
          },
        },
      },
    },
  },
  "/gateway/v1/internal/turns": {
    post: {
      tags: ["turns"],
      operationId: "turns.submit",
      summary: "Send a turn to a Space or a Task",
      requestBody: jsonRequestBody(schemaRef("Turn")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTurnResponse",
          schemaRef("GatewayTurnResponse"),
        ),
        "201": requiredJsonResponse(
          "GatewayTurnResponse",
          schemaRef("GatewayTurnResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/uploads": {
    post: {
      tags: ["turns"],
      operationId: "uploads.hold",
      summary: "Hold a file for the person's next turn in a Space",
      requestBody: jsonRequestBody(schemaRef("OwnerUploadInput")),
      responses: {
        "200": requiredJsonResponse(
          "OwnerUploadResponse",
          schemaRef("OwnerUploadResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/folder-uploads/{uploadId}": {
    post: {
      tags: ["turns"],
      operationId: "folderUploads.step",
      summary:
        "Send a folder or files from the person's device, in parts, to one of their computers and make it a new folder there",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("FolderUploadInput")),
      responses: {
        "200": requiredJsonResponse(
          "FolderUploadResponse",
          schemaRef("FolderUploadResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/uploads/{uploadId}": {
    post: {
      tags: ["turns"],
      operationId: "uploads.start",
      summary:
        "Start or resume a file sent in parts for the person's next turn in a Space",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("OwnerUploadStartInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
      },
    },
    get: {
      tags: ["turns"],
      operationId: "uploads.status",
      summary: "Read how much of a file sent in parts has arrived",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      responses: {
        "200": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/uploads/{uploadId}/chunks": {
    post: {
      tags: ["turns"],
      operationId: "uploads.append",
      summary: "Append or replay one part of a file sent in parts",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("AppUploadChunkInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/uploads/{uploadId}/complete": {
    post: {
      tags: ["turns"],
      operationId: "uploads.complete",
      summary:
        "Check a file sent in parts against its digest and obtain its reference",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("AppUploadCompleteInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadStatusResponse",
          schemaRef("AppUploadStatusResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/uploads/{uploadId}/cancel": {
    post: {
      tags: ["turns"],
      operationId: "uploads.cancel",
      summary: "Cancel a file sent in parts and drop what arrived",
      parameters: [pathParameter("uploadId", "Stable upload id.")],
      requestBody: jsonRequestBody(schemaRef("AppUploadCancelInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppUploadCancelResponse",
          schemaRef("AppUploadCancelResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/authorizations": {
    get: {
      tags: ["task"],
      operationId: "task.authorizations",
      summary:
        "Read bounded person-addressed authorizations, and their legal interaction replies, for a Task and the Tasks under it",
      parameters: [
        pathParameter(
          "taskId",
          "Id of any Task you can read; the answer covers that Task and the Tasks under it.",
        ),
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        },
        {
          name: "cursor",
          in: "query",
          schema: { type: "string" },
          description:
            "JSON cursor returned by the previous page; refresh after a 409.",
        },
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskAuthorizationPage",
          schemaRef("TaskAuthorizationPageResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/interruptions": {
    get: {
      tags: ["task"],
      operationId: "task.interruptions",
      summary:
        "Read the evidence-backed owner-interruption history for a Task and the Tasks under it",
      parameters: [
        pathParameter(
          "taskId",
          "Id of any Task you can read; the answer covers that Task and the Tasks under it.",
        ),
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        },
        {
          name: "cursor",
          in: "query",
          schema: { type: "string" },
          description:
            "JSON cursor returned by the previous page; refresh after a 409.",
        },
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskInterruptionPage",
          schemaRef("TaskInterruptionPageResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/snapshot": {
    get: {
      tags: ["task"],
      operationId: "task.snapshot",
      summary:
        "Read the command snapshot of a Task and the Tasks under it, with its Task tree's heads",
      parameters: [
        pathParameter(
          "taskId",
          "Id of any Task you can read; the snapshot's subject is that Task.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskCommandSnapshot",
          schemaRef("TaskCommandSnapshot"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/command": {
    post: {
      tags: ["task"],
      operationId: "task.command",
      summary:
        "Execute a typed Task command on a Task or a Task under it; a command that acts on the whole Task tree takes the tree's root",
      parameters: [
        pathParameter(
          "taskId",
          "Id of the Task the command acts on or one above it; the tree's root for a command that acts on the whole Task tree.",
        ),
      ],
      requestBody: jsonRequestBody(schemaRef("TaskCommand")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskCommandResponse",
          schemaRef("GatewayTaskCommandResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskCommandResponse",
          schemaRef("GatewayTaskCommandResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/reactions": {
    post: {
      tags: ["task"],
      operationId: "task.react",
      summary:
        "Add or remove the authenticated person's reaction to a message in a Task's thread",
      parameters: [
        pathParameter(
          "taskId",
          "Id of the Task whose thread holds the message: a root Task for its conversation, or any Task below it for that Task's own thread.",
        ),
      ],
      requestBody: jsonRequestBody(schemaRef("ConversationReactionInput")),
      responses: {
        "200": requiredJsonResponse(
          "TaskTranscript",
          schemaRef("TaskTranscript"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/transcript": {
    get: {
      tags: ["task"],
      operationId: "task.transcript",
      summary:
        "Read a Task's thread: the person's turns to it and the messages sent into it, the threads hanging off it with their reply counts, and a cursor for reading only what is new",
      parameters: [
        pathParameter("taskId", "Task id or short id."),
        optionalQueryParameter(
          "after",
          "The cursor an earlier read of this thread returned: what came since it, and again each earlier item whose view changed since, such as a turn since taken or a message since delivered to its channel.",
        ),
        optionalQueryParameter(
          "before",
          "The earlier cursor an earlier read of this thread returned: the items just before the ones that read held. It is not given with after.",
        ),
        optionalQueryParameter(
          "limit",
          "How many items to read without after, from 1 to 500; 100 when it is not given.",
        ),
        optionalQueryParameter(
          "threads",
          "anchored: the threads hanging off the turns the read returns only, instead of every thread; task.threads reads others by id.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskTranscript",
          schemaRef("TaskTranscript"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/outputs": {
    get: {
      tags: ["task"],
      operationId: "task.outputs",
      summary:
        "Read a Task's outputs a page at a time, newest first, for the outputs older than the ones task.get shows",
      parameters: [
        pathParameter("taskId", "Task id or short id."),
        optionalQueryParameter(
          "before",
          "The earlier cursor an earlier page returned: the outputs just before the ones it held.",
        ),
        optionalQueryParameter(
          "limit",
          "How many outputs to read, from 1 to 200; 20 when it is not given.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskOutputsPage",
          schemaRef("TaskOutputsPage"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/attempts": {
    get: {
      tags: ["task"],
      operationId: "task.attempts",
      summary:
        "Read a Task's Attempts a page at a time, newest first, for the Attempts older than the ones task.get shows",
      parameters: [
        pathParameter("taskId", "Task id or short id."),
        optionalQueryParameter(
          "before",
          "The earlier cursor an earlier page returned: the Attempts just before the ones it held.",
        ),
        optionalQueryParameter(
          "limit",
          "How many Attempts to read, from 1 to 200; 20 when it is not given.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskAttemptsPage",
          schemaRef("TaskAttemptsPage"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/attempts/{attemptId}": {
    get: {
      tags: ["task"],
      operationId: "task.attempt",
      summary:
        "Find the Task an Attempt belongs to, so an Attempt id in a message can open its Task",
      parameters: [pathParameter("attemptId", "Attempt id, attempt:<uuid>.")],
      responses: {
        "200": requiredJsonResponse(
          "AttemptTaskResponse",
          schemaRef("AttemptTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/files/{sha256}": {
    get: {
      tags: ["task"],
      operationId: "task.messageFile",
      summary:
        "Read a file on one of a Task's messages, such as an image the person attached, with its bytes in base64",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("sha256", "The file's content address, sha256:<hex>."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskMessageFileContentResponse",
          schemaRef("TaskMessageFileContentResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/files/{sha256}/content": {
    get: {
      tags: ["task"],
      operationId: "task.messageFileContent",
      summary:
        "Download a file on one of a Task's messages as its bytes, at any size",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("sha256", "The file's content address, sha256:<hex>."),
      ],
      responses: {
        "200": {
          description:
            "The file's bytes, streamed as a download to a person who may read the Task.",
          headers: {
            "Content-Disposition": { schema: { type: "string" } },
            "Content-Length": { schema: { type: "integer", minimum: 0 } },
            "X-Content-Type-Options": {
              schema: { type: "string", const: "nosniff" },
            },
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/files/{sha256}/diff": {
    get: {
      tags: ["task"],
      operationId: "task.messageFileDiff",
      summary:
        "List the files a diff on one of a Task's messages changes, with their counts and without their changes, so a viewer can read each file's changes on its own",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("sha256", "The diff's content address, sha256:<hex>."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskMessageFileDiffResponse",
          schemaRef("TaskMessageFileDiffResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/files/{sha256}/diff/{index}": {
    get: {
      tags: ["task"],
      operationId: "task.messageFileDiffPart",
      summary:
        "Read one file's changes from a diff on one of a Task's messages, by its place in task.messageFileDiff's list",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("sha256", "The diff's content address, sha256:<hex>."),
        pathParameter(
          "index",
          "The file's place in task.messageFileDiff's list, from 0.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskMessageFileDiffPartResponse",
          schemaRef("TaskMessageFileDiffPartResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/files/{sha256}/playback": {
    post: {
      tags: ["task"],
      operationId: "task.messageFilePlayback",
      summary:
        "Get a short-lived address a video or audio element can play a file on one of a Task's messages from, with byte ranges and no bearer",
      parameters: [
        pathParameter("taskId", "Task id."),
        pathParameter("sha256", "The file's content address, sha256:<hex>."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "TaskMessageFilePlaybackResponse",
          schemaRef("TaskMessageFilePlaybackResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/goal-revisions": {
    get: {
      tags: ["task"],
      operationId: "task.goalRevisions",
      summary: "Read a Task's immutable Goal revisions",
      parameters: [pathParameter("taskId", "Id of any Task you can read.")],
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskGoalHistoryResponse",
          schemaRef("GatewayTaskGoalHistoryResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/command": {
    post: {
      tags: ["task"],
      operationId: "apps.appTask.command",
      summary:
        "Execute a typed Task command, or a turn, stop, cancel or settle, on a Task or a Task under it, at the computer that holds the root Task or the addressed Task; a command that acts on the whole Task tree takes the tree's root",
      parameters: [
        pathParameter(
          "taskId",
          "Id of the Task the command acts on or one above it; the tree's root for a command that acts on the whole Task tree.",
        ),
      ],
      requestBody: jsonRequestBody(schemaRef("AppTaskCommandInput")),
      responses: {
        "200": requiredJsonResponse(
          "AppTaskCommandResult",
          schemaRef("AppTaskCommandResult"),
        ),
        "202": requiredJsonResponse(
          "AppTaskCommandResult",
          schemaRef("AppTaskCommandResult"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/summaries": {
    get: {
      tags: ["task"],
      operationId: "task.listSummaries",
      summary: "List Task summaries",
      description:
        "The same Tasks as the Task list, each with only its identity, place, status and Attempts, and no goal, turns or outputs.",
      parameters: [
        optionalQueryParameter("spaceSlug", "Filter Tasks by Space."),
        optionalQueryParameter(
          "parent",
          "Pass none to list only Tasks with no parent.",
        ),
        optionalQueryParameter(
          "status",
          "List only Tasks with this status, such as running.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskSummaryListResponse",
          schemaRef("GatewayTaskSummaryListResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks": {
    get: {
      tags: ["task"],
      operationId: "task.list",
      summary: "List Task",
      parameters: [
        optionalQueryParameter("spaceSlug", "Filter Tasks by Space."),
        optionalQueryParameter(
          "parent",
          "Pass none to list only Tasks with no parent.",
        ),
        optionalQueryParameter(
          "status",
          "List only Tasks with this status, such as running.",
        ),
        optionalQueryParameter(
          "attempts",
          "newest, the default, lists each Task's newest Attempt; all lists every Attempt of each Task.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskListResponse",
          schemaRef("GatewayTaskListResponse"),
        ),
        ...errorResponses,
      },
    },
    post: {
      tags: ["task"],
      operationId: "task.create",
      summary:
        "Create Tasks: one or more trees of Tasks in one Space, as new roots or under an existing Task, admitted together or refused together",
      requestBody: jsonRequestBody(schemaRef("TaskCreate")),
      responses: {
        "201": requiredJsonResponse(
          "GatewayTaskCreateResponse",
          schemaRef("GatewayTaskCreateResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}": {
    get: {
      tags: ["task"],
      operationId: "task.get",
      summary: "Get Task",
      parameters: [
        pathParameter("taskId", "Task id."),
        optionalQueryParameter("spaceSlug", "Authorize within this Space."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/auth/invites": {
    post: {
      tags: ["auth"],
      operationId: "gatewayAuth.invites.create",
      summary:
        "Make a one-time invite that creates one member account on this Outer: its code works once within 24 hours, and only an admin can make one",
      requestBody: jsonRequestBody(
        schemaRef("GatewayAccountInviteCreateInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayAccountInviteCreated",
          schemaRef("GatewayAccountInviteCreated"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/device-pairings": {
    post: {
      tags: ["user apps"],
      operationId: "users.me.devicePairings.create",
      summary:
        "Make a one-time pairing that connects a client or adds a computer: its code works once within ten minutes and replaces any unused pairing of the same kind, and the device that uses it is admitted at once with full access",
      requestBody: jsonRequestBody(schemaRef("DevicePairingCreateBody")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayDevicePairingCreated",
          schemaRef("GatewayDevicePairingCreated"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/device-pairings/{pairingId}": {
    get: {
      tags: ["user apps"],
      operationId: "users.me.devicePairings.get",
      summary:
        "Read whether one of your pairings is still waiting, was used and by which device, or ended",
      parameters: [pathParameter("pairingId", "The pairing's id.")],
      responses: {
        "200": requiredJsonResponse(
          "GatewayDevicePairingState",
          schemaRef("GatewayDevicePairingState"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/plugins/{pluginId}/pair": {
    post: {
      tags: ["user plugins"],
      operationId: "users.me.plugins.pair",
      summary:
        "Link one of your own accounts on a channel by running the plugin's pairing action, written to your own settings of that plugin",
      parameters: [pathParameter("pluginId", "The channel plugin's id.")],
      requestBody: jsonRequestBody(schemaRef("GatewayUserPluginPairInput")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayUserPluginPairResponse",
          schemaRef("GatewayUserPluginPairResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/plugins/{pluginId}/settings": {
    put: {
      tags: ["user plugins"],
      operationId: "users.me.plugins.settings.update",
      summary:
        "Change your settings of a plugin you installed; a sensitive field such as an API key is held as a secret in your account",
      parameters: [pathParameter("pluginId", "The installed plugin's id.")],
      requestBody: jsonRequestBody(schemaRef("GatewayUserPluginSettingsInput")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayUserPluginSettingsResponse",
          schemaRef("GatewayUserPluginSettingsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/plugins/{pluginId}/accounts": {
    post: {
      tags: ["user plugins"],
      operationId: "users.me.plugins.accounts.change",
      summary:
        "Add one of your accounts to a plugin by one of its ways, repair, rename, remove or make one the default, or choose the account a Space of yours uses",
      parameters: [pathParameter("pluginId", "The installed plugin's id.")],
      requestBody: jsonRequestBody(
        schemaRef("GatewayUserPluginAccountsChangeInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayUserPluginAccountsChangeResponse",
          schemaRef("GatewayUserPluginAccountsChangeResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/plugins/spaces/{spaceSlug}": {
    get: {
      tags: ["user plugins"],
      operationId: "users.me.plugins.space.get",
      summary:
        "Read the plugins on in a Space that have an account or settings to set for it, with the values its space.json holds; only the Space's owner may change them, and a member reads them",
      parameters: [pathParameter("spaceSlug", "The Space's slug.")],
      responses: {
        "200": requiredJsonResponse(
          "GatewaySpacePluginsResponse",
          schemaRef("GatewaySpacePluginsResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/computer-setup": {
    get: {
      tags: ["user plugins"],
      operationId: "users.me.computerSetup.get",
      summary:
        "Every plugin you installed that a computer is set up for, and how it stands on each of your computers.",
      responses: {
        "200": requiredJsonResponse(
          "GatewayComputerSetupOverviewResponse",
          schemaRef("GatewayComputerSetupOverviewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/computer-setup/{pluginId}": {
    post: {
      tags: ["user plugins"],
      operationId: "users.me.computerSetup.change",
      summary:
        "Set a plugin up on a computer, take it off one, try a failed setup again, or choose whether later computers set it up by themselves.",
      parameters: [pathParameter("pluginId", "The installed plugin's id.")],
      requestBody: jsonRequestBody(
        schemaRef("GatewayComputerSetupChangeInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayComputerSetupOverviewResponse",
          schemaRef("GatewayComputerSetupOverviewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/computer-setup/{pluginId}/password": {
    post: {
      tags: ["user plugins"],
      operationId: "users.me.computerSetup.password",
      summary:
        "Give a computer its administrator password, used once for the root steps waiting on it and never stored.",
      parameters: [pathParameter("pluginId", "The installed plugin's id.")],
      requestBody: jsonRequestBody(
        schemaRef("GatewayComputerSetupPasswordInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayComputerSetupOverviewResponse",
          schemaRef("GatewayComputerSetupOverviewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/computer-storage/{computerId}": {
    get: {
      tags: ["user plugins"],
      operationId: "users.me.computerStorage.get",
      summary:
        "How much disk space Outer takes on one of your computers, split into Tasks, Spaces, Outer and its runtime, and caches and logs.",
      parameters: [
        pathParameter("computerId", "The computer's id."),
        optionalQueryParameter(
          "refresh",
          "true measures again instead of answering with a measurement from the last few minutes.",
        ),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayComputerStorageReportResponse",
          schemaRef("GatewayComputerStorageReportResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/network-options/{computerId}": {
    get: {
      tags: ["computer"],
      operationId: "users.me.networkOptions.get",
      summary:
        "The ways one of your computers is reached: each network option, whether it is on, where it stands and the addresses it gives the computer.",
      parameters: [pathParameter("computerId", "The computer's id.")],
      responses: {
        "200": requiredJsonResponse(
          "GatewayNetworkOptionsViewResponse",
          schemaRef("GatewayNetworkOptionsViewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/network-options/{computerId}/{optionId}": {
    post: {
      tags: ["computer"],
      operationId: "users.me.networkOptions.change",
      summary:
        "Turn one of a computer's network options on or off, change its settings or run one of its actions, at once and with no restart.",
      parameters: [
        pathParameter("computerId", "The computer's id."),
        pathParameter(
          "optionId",
          "The network option's id, the id of the plugin that supplies it.",
        ),
      ],
      requestBody: jsonRequestBody(
        schemaRef("GatewayNetworkOptionChangeInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayNetworkOptionsViewResponse",
          schemaRef("GatewayNetworkOptionsViewResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/plugins/{pluginId}/setup": {
    post: {
      tags: ["user plugins"],
      operationId: "users.me.plugins.setup.start",
      summary:
        "Start setting up a plugin you installed, such as signing in to its account; the result names a page to open when setup needs you there",
      parameters: [pathParameter("pluginId", "The installed plugin's id.")],
      requestBody: jsonRequestBody(
        schemaRef("GatewayUserPluginSetupStartInput"),
      ),
      responses: {
        "200": requiredJsonResponse(
          "GatewayUserPluginSetupStartResponse",
          schemaRef("GatewayUserPluginSetupStartResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/apps/tasks/{taskId}/attempts/{attemptId}/media": {
    post: {
      tags: ["apps"],
      operationId: "apps.appCalls.media",
      summary: "Join an authorized running call from a paired device",
      parameters: [
        pathParameter("taskId", "The call's Task id."),
        pathParameter("attemptId", "The call's running Attempt id."),
      ],
      requestBody: jsonRequestBody(schemaRef("CallMediaOffer")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayCallMediaAnswerResponse",
          schemaRef("GatewayCallMediaAnswerResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/attempts/{attemptId}/media": {
    post: {
      tags: ["task"],
      operationId: "task.callMedia",
      summary:
        "Join a running call: send the device's WebRTC offer and receive the provider's answer",
      parameters: [
        pathParameter("taskId", "The call's Task id."),
        pathParameter("attemptId", "The call's running Attempt id."),
      ],
      requestBody: jsonRequestBody(schemaRef("CallMediaOffer")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayCallMediaAnswerResponse",
          schemaRef("GatewayCallMediaAnswerResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/turn": {
    post: {
      tags: ["task"],
      operationId: "task.turn",
      summary:
        "Send a turn in a Task's thread: it steers the thread's open Task while it runs and resumes it when it is stopped or waiting, is refused as thread_resolved when the thread is resolved, and with reopen starts a Task that continues the thread; 202 while the computer holding the Task has not decided it yet",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      requestBody: jsonRequestBody(schemaRef("TaskTurnRequest")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/stop": {
    post: {
      tags: ["task"],
      operationId: "task.stop",
      summary:
        "Stop a Task and the running Tasks under it until a turn resumes it; 202 while the computer holding the Task has not decided it yet",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      requestBody: jsonRequestBody(schemaRef("TaskControlRequest")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/cancel": {
    post: {
      tags: ["task"],
      operationId: "task.cancel",
      summary:
        "Cancel a Task and the Tasks under it, detached ones too but not a detached recurring Task or what is under it; 202 while the computer holding the Task has not decided it yet",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      requestBody: jsonRequestBody(schemaRef("TaskControlRequest")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/jobs/{receiptId}/cancel": {
    post: {
      tags: ["task"],
      operationId: "task.cancelJob",
      summary:
        "Stop this Task’s compute job by its original receipt. The Task and its other work stay open. A pending stop returns 202.",
      parameters: [
        pathParameter("taskId", "Task id or short id."),
        pathParameter("receiptId", "Original compute job receipt id."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/settle": {
    post: {
      tags: ["task"],
      operationId: "task.settle",
      summary:
        "Settle a Task as its person: a done Task settles with the result of its last turn, and a running one is first stopped with the running Tasks under it; the done Tasks under it settle with it and its thread is resolved; 202 while the computer holding the Task has not decided it yet",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      requestBody: jsonRequestBody(schemaRef("TaskControlRequest")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/idle-compaction": {
    get: {
      tags: ["task"],
      operationId: "task.idleCompaction.get",
      summary:
        "Read when Outer compacts a Task's long conversation between turns: on_return (the default), before_expiry or never, and whether that is set on the Task, comes from its Space as the Space's standing conversation, or is the default",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      responses: {
        "200": requiredJsonResponse(
          "TaskIdleCompaction",
          schemaRef("TaskIdleCompaction"),
        ),
        ...errorResponses,
      },
    },
    put: {
      tags: ["task"],
      operationId: "task.idleCompaction.set",
      summary:
        "Set when Outer compacts a Task's long conversation between turns, as its person; refused with set_by_space for a Space's standing conversation, whose mode is its Space's idle compaction setting, and with seat_not_held when another computer holds the Task",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      requestBody: jsonRequestBody(schemaRef("TaskIdleCompactionRequest")),
      responses: {
        "200": requiredJsonResponse(
          "TaskIdleCompaction",
          schemaRef("TaskIdleCompaction"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/end-wait": {
    post: {
      tags: ["task"],
      operationId: "task.endWait",
      summary:
        "Stop a Task waiting on one trigger as its person: the trigger with that key is removed, as update_task remove_trigger removes it, and when it was the last trigger of the wait the wait has ended and the Task's next Attempt starts with a turn saying the person ended it, naming that trigger; refused with no_wait when the Task waits on no trigger, trigger_not_found when it holds no trigger with that key and seat_not_held when another computer holds it",
      parameters: [pathParameter("taskId", "Task id or short id.")],
      requestBody: jsonRequestBody(schemaRef("TaskEndWaitRequest")),
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        "202": requiredJsonResponse(
          "GatewayTaskResponse",
          schemaRef("GatewayTaskResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/export": {
    get: {
      tags: ["task"],
      operationId: "task.export",
      summary: "Read Task export",
      parameters: [
        pathParameter("taskId", "Task id."),
        optionalQueryParameter("spaceSlug", "Authorize within this Space."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayTaskExportResponse",
          schemaRef("GatewayTaskExportResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/evidence": {
    get: {
      tags: ["evidence"],
      operationId: "evidence.list",
      summary: "List Task evidence",
      parameters: [
        optionalQueryParameter("taskId", "Task id."),
        optionalQueryParameter("spaceSlug", "Authorize within this Space."),
        optionalQueryParameter("kind", "Evidence kind."),
        optionalQueryParameter("q", "Evidence search query."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "GatewayEvidenceBundleResponse",
          schemaRef("GatewayEvidenceBundleResponse"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/environment": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.environment.get",
      summary: "Inspect Space environment",
      parameters: [
        pathParameter("spaceSlug", "Space slug."),
        optionalQueryParameter("taskId", "Optional Task authority context."),
      ],
      responses: {
        "200": requiredJsonResponse(
          "SpaceEnvironmentInspectionResult",
          schemaRef("SpaceEnvironmentInspectionResult"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/evidence-search": {
    get: {
      tags: ["evidence search"],
      operationId: "spaces.evidenceSearch.status",
      summary: "Get Space Evidence Search status",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      responses: {
        "200": requiredJsonResponse(
          "SpaceEvidenceSearchStatus",
          schemaRef("SpaceEvidenceSearchStatus"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/retention": {
    get: {
      tags: ["space retention"],
      operationId: "spaces.retention.status",
      summary: "Get Space retention status",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      responses: {
        "200": requiredJsonResponse(
          "SpaceRetentionStatus",
          schemaRef("SpaceRetentionStatus"),
        ),
        ...errorResponses,
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/retention/deletion-preview":
    {
      post: {
        tags: ["space retention"],
        operationId: "spaces.retention.deletionPreview",
        summary: "Preview Space deletion",
        parameters: [pathParameter("spaceSlug", "Space slug.")],
        requestBody: jsonRequestBody(
          schemaRef("RetentionDeletionPreviewInput"),
        ),
        responses: {
          "200": requiredJsonResponse(
            "SpaceRetentionPreview",
            schemaRef("SpaceRetentionPreview"),
          ),
          ...errorResponses,
        },
      },
    },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/retention/delete-space": {
    post: {
      tags: ["space retention"],
      operationId: "spaces.retention.deleteSpace",
      summary: "Delete Space through retention",
      parameters: [pathParameter("spaceSlug", "Space slug.")],
      requestBody: jsonRequestBody(schemaRef("RetentionDeleteSpaceInput")),
      responses: {
        "200": requiredJsonResponse("RetentionJob", schemaRef("RetentionJob")),
        ...errorResponses,
      },
    },
  },
} as const satisfies Record<string, OpenApiRecord>

const targetRuntimeEventSchemaRefs = [
  schemaRef("RuntimeEventEnvelopeRuntimeAttemptStarted"),
  schemaRef("RuntimeEventEnvelopeRuntimeAttemptUpdated"),
  schemaRef("RuntimeEventEnvelopeRuntimeAttemptFailedOrFinished"),
  schemaRef("RuntimeEventEnvelopeFolderLiveDiff"),
  schemaRef("RuntimeEventEnvelopeFolderSettledDiff"),
]

const targetRuntimeEventRefNames = new Set(
  targetRuntimeEventSchemaRefs.map((ref) => ref.$ref),
)

function targetRuntimeEventUnion(schemas: OpenApiRecord) {
  const existing = schemas.GatewayInternalRuntimeEventEnvelope
  const anyOf =
    isRecord(existing) && Array.isArray(existing.anyOf) ? existing.anyOf : []
  return {
    anyOf: [
      ...anyOf.filter(
        (item) =>
          !isRecord(item) ||
          !Predicate.isString(item.$ref) ||
          !targetRuntimeEventRefNames.has(item.$ref),
      ),
      ...targetRuntimeEventSchemaRefs,
    ],
  }
}

class OuterOpenApiTargetError extends Schema.TaggedError<OuterOpenApiTargetError>()(
  "OuterOpenApiTargetError",
  { message: Schema.String },
) {}

function targetComponents(input: GatewayJsonValue | undefined) {
  const components = isRecord(input) ? input : {}
  const sourceSchemas = Object.fromEntries(
    Object.entries(
      isRecord(components.schemas) ? components.schemas : {},
    ).filter(([name]) => name !== "GatewayTaskPromptInput"),
  )
  const encodedSchemas = {
    ...sourceSchemas,
    ...openApiComponentSchemas(targetSchemas),
  }
  return Effect.gen(function* () {
    const schemas = yield* Schema.decodeUnknownEffect(GatewayJsonObjectSchema)(
      encodedSchemas,
    ).pipe(
      Effect.mapError(
        () =>
          new OuterOpenApiTargetError({
            message: "Outer OpenAPI component schemas must encode as JSON.",
          }),
      ),
    )

    return {
      ...components,
      schemas: {
        ...schemas,

        GatewayInternalRuntimeEventEnvelope: targetRuntimeEventUnion(schemas),
      },
    }
  })
}

function addTargetTags(input: GatewayJsonValue | undefined) {
  const tags = Array.isArray(input) ? input : []
  const additions = [
    [
      "paired apps",
      "Least-privilege paired-app root Task, Task, and Evidence routes.",
    ],
    ["turns", "Turns sent to a Main, Space or Task root."],
    ["task", "Task read, snapshot, command, transcript and export routes."],
    ["evidence", "Durable Task Evidence query routes."],
    ["spaces", "Space environment and instructions routes."],
    [
      "space folders",
      "Provider-backed Folder control and computer-clone routes.",
    ],
    ["space retention", "Space retention routes."],
    ["computer", "This computer's own settings."],
    ["webhooks", "The person's webhook endpoints."],
    ["computers", "This person's computers and their pairing."],
    ["product plugins", "Product-owned plugin lifecycle review routes."],
  ] as const
  const result = [...tags]
  for (const [name, description] of additions) {
    if (!result.some((tag) => isRecord(tag) && tag.name === name)) {
      result.push({ name, description })
    }
  }
  return result
}

function targetSourcePaths(input: GatewayJsonValue | undefined) {
  return Object.fromEntries(
    Object.entries(isRecord(input) ? input : {}).filter(
      ([path]) => path !== "/gateway/v1/internal/tasks/{taskId}/prompt",
    ),
  )
}

function outerOpenApiTargetSurfaceIssue(
  input: GatewayJsonObject,
): string | undefined {
  const paths = isRecord(input.paths) ? input.paths : {}
  for (const requiredPath of [
    "/gateway/v1/internal/users/me/spaces/tree",
    "/gateway/v1/internal/users/me/product-plugins",
    "/gateway/v1/internal/users/me/product-plugins/{pluginId}/install",
    "/gateway/v1/internal/users/me/product-plugins/{pluginId}/uninstall",
    "/gateway/v1/internal/users/me/product-plugins/{pluginId}/enable",
    "/gateway/v1/internal/users/me/product-plugins/{pluginId}/disable",
    "/gateway/v1/apps/product-plugins",
    "/gateway/v1/apps/product-plugins/{pluginId}/install",
    "/gateway/v1/apps/product-plugins/{pluginId}/uninstall",
    "/gateway/v1/apps/product-plugins/{pluginId}/enable",
    "/gateway/v1/apps/product-plugins/{pluginId}/disable",
    "/gateway/v1/apps/fleet-session/exchange",
    "/gateway/v1/apps/intake",
    "/gateway/v1/apps/uploads",
    "/gateway/v1/apps/uploads/{uploadId}/chunks",
    "/gateway/v1/apps/uploads/{uploadId}/complete",
    "/gateway/v1/apps/uploads/{uploadId}/cancel",
    "/gateway/v1/apps/tasks/{taskId}",
    "/gateway/v1/apps/tasks/{taskId}/snapshot",
    "/gateway/v1/apps/tasks/{taskId}/command",
    "/gateway/v1/apps/tasks/{taskId}/evidence",
    "/gateway/v1/apps/tasks/{taskId}/evidence/{evidenceId}",
    "/gateway/v1/apps/tasks/{taskId}/evidence/{evidenceId}/content",
  ]) {
    if (!(requiredPath in paths)) {
      return `Outer OpenAPI is missing paired-app path ${requiredPath}.`
    }
  }
  const forbiddenPaths = [
    "/gateway/v1/apps/agent/wait",
    "/gateway/v1/internal/agent/wait",
    "/gateway/v1/internal/tasks/home/prompt",
    "/gateway/v1/internal/tasks/prompt",
    "/gateway/v1/internal/tasks/ingress",
    "/gateway/v1/internal/users/me/spaces/{spaceSlug}/tasks/{taskId}/run",
  ]
  for (const path of forbiddenPaths) {
    if (path in paths) return `Outer OpenAPI exposes ${path}.`
  }
  for (const path of Object.keys(paths)) {
    if (/\/workflows(?:\/|$)/.test(path)) {
      return `Outer OpenAPI exposes retired Workflow route ${path}.`
    }
  }
  const taskExport = paths["/gateway/v1/internal/tasks/{taskId}/export"]
  if (isRecord(taskExport) && "post" in taskExport) {
    return "Outer OpenAPI exposes direct Task export mutation."
  }
  const schemas =
    isRecord(input.components) && isRecord(input.components.schemas)
      ? input.components.schemas
      : {}
  const taskSnapshot = schemas.TaskSnapshot
  const snapshotProperties =
    isRecord(taskSnapshot) && isRecord(taskSnapshot.properties)
      ? taskSnapshot.properties
      : {}
  for (const forbidden of [
    "intent",
    "objective",
    "taskRefs",
    "taskBranchEdges",
    "currentTaskRef",
    "archiveState",
    "identity",
  ]) {
    if (forbidden in snapshotProperties)
      return `TaskSnapshot exposes retired writable root Task field ${forbidden}.`
  }
  if ("RootRecord" in schemas)
    return "RootRecord is a retired mutable root Task contract."
  const appIntake = JSON.stringify(schemas.AppIntakeInput)
  if (/"(?:tenantId|personId|executionContext)"/.test(appIntake)) {
    return "AppIntakeInput exposes client-authored execution authority."
  }
  for (const name of ["GatewayTaskCommandResponse", "GatewayTaskResponse"]) {
    if (acceptingLifecycleDisposition(schemas[name])) {
      return `${name} accepts retired lifecycle disposition.`
    }
  }
  return undefined
}

function successJsonSchema(
  operation: GatewayJsonValue | undefined,
): GatewayJsonValue | undefined {
  if (!isRecord(operation) || !isRecord(operation.responses)) return undefined
  for (const [status, response] of Object.entries(operation.responses)) {
    if (!status.startsWith("2") || !isRecord(response)) continue
    const content = isRecord(response.content) ? response.content : {}
    const json = content["application/json"]
    if (isRecord(json) && json.schema !== undefined) return json.schema
  }
  return undefined
}

function isSchemaRef(schema: GatewayJsonValue | undefined, name: string) {
  return (
    isRecord(schema) &&
    schema.$ref === `#/components/schemas/${name}` &&
    Object.keys(schema).length === 1
  )
}

/**
 * Every retained route answers `{ ok: true, data }`; a registry operation
 * whose response is bound as a data-kind component (the Gate schema owns the
 * `data` member, not the envelope) is documented as that envelope around the
 * component, which is the single rule the trusted-plugin client decodes by
 * (`gatewayApiResponseBinding`). Envelope-kind and unbound components keep
 * their bare `$ref` because they already describe the whole body.
 */
function documentedResponseIssue(
  operation: GatewayApiOperationContract,
  projected: GatewayJsonObject,
): string | undefined {
  const binding = gatewayApiResponseBinding(operation)
  if (binding.kind === "none") return undefined
  const schema = successJsonSchema(projected)
  if (binding.kind === "data") {
    const data =
      isRecord(schema) && isRecord(schema.properties)
        ? schema.properties.data
        : undefined
    return isRecord(schema) &&
      isRecord(schema.properties) &&
      isRecord(schema.properties.ok) &&
      schema.properties.ok.const === true &&
      isSchemaRef(data, binding.component)
      ? undefined
      : `Outer OpenAPI documents ${operation.operationId} outside the { ok, data: ${binding.component} } envelope its data-bound component requires.`
  }
  return isSchemaRef(schema, binding.component)
    ? undefined
    : `Outer OpenAPI documents ${operation.operationId} outside its ${binding.component} response component.`
}

/**
 * Rewrites the bare `$ref` success response of every data-bound registry
 * operation into the `{ ok: true, data: $ref }` envelope the route serves,
 * so the committed artifact and generated SDK describe the wire body.
 */
function recordMember(
  value: GatewayJsonValue | undefined,
  key: string,
): GatewayJsonObject | undefined {
  if (!isRecord(value)) return undefined
  const member = value[key]
  return isRecord(member) ? member : undefined
}

function projectGatewayApiDataEnvelopes(input: GatewayJsonObject) {
  return Effect.gen(function* () {
    const paths = { ...input }
    for (const operation of GATEWAY_API_OPERATIONS) {
      const binding = gatewayApiResponseBinding(operation)
      if (binding.kind !== "data") continue
      const method = operation.method.toLowerCase()
      const item = recordMember(paths, operation.path)
      const projected = recordMember(item, method)
      const responses = recordMember(projected, "responses")
      const statuses =
        responses === undefined
          ? []
          : Object.keys(responses).filter((candidate) =>
              candidate.startsWith("2"),
            )
      const enveloped: Record<string, GatewayJsonValue> = {}
      for (const status of statuses) {
        const success = recordMember(responses, status)
        const content = recordMember(success, "content")
        const json = recordMember(content, "application/json")
        if (
          success === undefined ||
          content === undefined ||
          json === undefined ||
          !isSchemaRef(json.schema, binding.component)
        ) {
          return yield* new OuterOpenApiTargetError({
            message: `Outer OpenAPI source must document every ${operation.operationId} success status with a bare $ref to ${binding.component} for the data envelope projection.`,
          })
        }
        enveloped[status] = {
          ...success,
          content: {
            ...content,
            "application/json": {
              ...json,
              schema: internalDataResponseRef(binding.component),
            },
          },
        }
      }
      if (
        item === undefined ||
        projected === undefined ||
        responses === undefined ||
        statuses.length === 0
      ) {
        return yield* new OuterOpenApiTargetError({
          message: `Outer OpenAPI source must document ${operation.operationId} with a bare success $ref to ${binding.component} for the data envelope projection.`,
        })
      }
      paths[operation.path] = {
        ...item,
        [method]: {
          ...projected,
          responses: { ...responses, ...enveloped },
        },
      }
    }
    return paths
  })
}

function declareGatewayAnswers(input: GatewayJsonObject) {
  const paths = { ...input }
  for (const operation of GATEWAY_API_OPERATIONS) {
    const method = operation.method.toLowerCase()
    const item = recordMember(paths, operation.path)
    const projected = recordMember(item, method)
    const responses = recordMember(projected, "responses")
    if (
      item === undefined ||
      projected === undefined ||
      responses === undefined
    )
      continue
    const declared = { ...responses }
    for (const status of gatewayAnswerStatuses(operation))
      declared[status] ??= GATEWAY_ANSWERS[status]
    for (const status of ["401", "403", "409"] as const) {
      const answer = recordMember(declared, status)
      if (answer !== undefined && answer.content === undefined)
        declared[status] = {
          ...answer,
          content: DECLARED_ANSWER_BODIES[status],
        }
    }
    paths[operation.path] = {
      ...item,
      [method]: {
        ...projected,
        responses: Object.fromEntries(
          Object.entries(declared).sort(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
      },
    }
  }
  return paths
}

/**
 * The Gate operation registry (PRC-API-100) is the identity every OpenAPI
 * projection must agree with: each registry operation is served at its
 * method/path under its operation id with its named request/response
 * components documented in the shape its response binding decodes, and the
 * artifact exposes no operation outside the registry.
 */
function gatewayApiRegistryProjectionIssue(
  input: GatewayJsonObject,
): string | undefined {
  const paths = isRecord(input.paths) ? input.paths : {}
  const schemas =
    isRecord(input.components) && isRecord(input.components.schemas)
      ? input.components.schemas
      : {}
  const served = new Set<string>()
  for (const [path, item] of Object.entries(paths)) {
    if (!isRecord(item)) continue
    for (const method of Object.keys(item)) {
      served.add(`${method.toUpperCase()} ${path}`)
    }
  }
  const registered = new Set<string>()
  for (const operation of GATEWAY_API_OPERATIONS) {
    const key = `${operation.method} ${operation.path}`
    registered.add(key)
    const item = paths[operation.path]
    const projected = isRecord(item)
      ? item[operation.method.toLowerCase()]
      : undefined
    if (!isRecord(projected)) {
      return `Outer OpenAPI does not project registry operation ${operation.operationId} at ${key}.`
    }
    if (projected.operationId !== operation.operationId) {
      return `Outer OpenAPI projects ${key} as ${messageFromUnknown(projected.operationId)} instead of ${operation.operationId}.`
    }
    for (const identity of [operation.request, operation.response]) {
      if (identity.kind === "component" && !(identity.component in schemas)) {
        return `Outer OpenAPI lacks component ${identity.component} named by ${operation.operationId}.`
      }
    }
    const documented = documentedResponseIssue(operation, projected)
    if (documented !== undefined) return documented
  }
  for (const key of served) {
    if (!registered.has(key)) {
      return `Outer OpenAPI exposes ${key}, which is not a registry operation.`
    }
  }
  return undefined
}

/**
 * Refuses a fully generated Outer OpenAPI document whose operation inventory
 * differs from the Gate operation registry. Applied by the generator script
 * and the artifact verifier to the real document (target-only fixtures in
 * tests carry no source paths and are exempt by construction).
 */
export function assertGatewayApiRegistryProjection(input: unknown) {
  return Schema.decodeUnknownEffect(GatewayJsonObjectSchema)(input).pipe(
    Effect.flatMap((openApi) => {
      const issue = gatewayApiRegistryProjectionIssue(openApi)
      return issue === undefined
        ? Effect.void
        : new OuterOpenApiTargetError({ message: issue })
    }),
  )
}

function assertOuterOpenApiTargetSurface(input: unknown) {
  return Schema.decodeUnknownEffect(GatewayJsonObjectSchema)(input).pipe(
    Effect.flatMap((openApi) => {
      const issue = outerOpenApiTargetSurfaceIssue(openApi)
      return issue === undefined
        ? Effect.void
        : new OuterOpenApiTargetError({ message: issue })
    }),
  )
}

function mergedOpenApiPaths(layers: ReadonlyArray<GatewayJsonObject>) {
  return Effect.gen(function* () {
    const merged: Record<string, GatewayJsonObject> = {}
    for (const paths of layers) {
      for (const [path, item] of Object.entries(paths)) {
        const operations = yield* decodeOpenApiDocument(item)
        const existing = merged[path] ?? {}
        for (const method of Object.keys(operations)) {
          if (method in existing)
            return yield* new OuterOpenApiTargetError({
              message: `Outer OpenAPI defines ${method.toUpperCase()} ${path} twice.`,
            })
        }
        merged[path] = { ...existing, ...operations }
      }
    }
    for (const operation of GATEWAY_API_OPERATIONS) {
      const equivalent = deviceOperationById.get(operation.operationId)
      if (equivalent === undefined) continue
      const original = gatewayApiOperation(equivalent)
      const method = operation.method.toLowerCase()
      const source = recordMember(
        merged[original.path],
        original.method.toLowerCase(),
      )
      if (
        !source ||
        source.operationId !== original.operationId ||
        merged[operation.path]?.[method]
      )
        return yield* new OuterOpenApiTargetError({
          message: `Unable to project ${operation.operationId} from ${original.operationId}.`,
        })
      merged[operation.path] = {
        ...merged[operation.path],
        [method]: {
          ...source,
          tags: ["paired apps"],
          operationId: operation.operationId,
        },
      }
    }
    return merged
  })
}

const deviceOperationById = new Map<
  string,
  GatewayApiOperationContract["operationId"]
>(Object.entries(PAIRED_DEVICE_OPERATIONS))

export function generateOuterOpenApi(input: {
  readonly source: unknown
  readonly versions?: unknown
}) {
  return Effect.gen(function* () {
    const versions = yield* decodeGenerationVersions(
      input.versions ?? OUTER_OPENAPI_GENERATION_VERSIONS,
      { onExcessProperty: "error" },
    )
    yield* decodeUnifiedProductPublicContractSet(versions.contracts)
    const source = yield* decodeOpenApiDocument(
      sanitizeOuterOpenApi(input.source),
    )
    const paths = targetSourcePaths(source.paths)
    const openApi = {
      ...source,
      paths: declareGatewayAnswers(
        yield* projectGatewayApiDataEnvelopes(
          yield* fleetOpenApiPaths(
            yield* mergedOpenApiPaths(
              yield* Effect.forEach(
                [
                  {
                    ...paths,
                    ...targetPaths,
                    ...spaceMessageOpenApiPaths,
                    ...sharedSpacesOpenApiPaths,
                    ...joinedPlaceOpenApiPaths,
                    ...taskInspectionOpenApiPaths,
                    ...fleetPairingOpenApiPaths,
                  },
                  appsOpenApiPaths,
                  peerOpenApiPaths,
                  shellOpenApiPaths,
                  tasksOpenApiPaths,
                  workspaceOpenApiPaths,
                ],
                (layer) => decodeOpenApiDocument(layer),
              ),
            ),
          ),
        ),
      ),
      components: yield* targetComponents(source.components),
      tags: addTargetTags(source.tags),
      "x-outer-contract-versions": versions,
    }
    yield* assertOuterOpenApiTargetSurface(openApi)
    return openApi
  })
}
