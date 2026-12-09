import { PersonalAttentionSurfaceSchema } from "@outer/gate/contracts/person-addressed-interaction"
import { SpaceDesignationSchema } from "@outer/gate/contracts/space-refs"
import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import {
  TaskCommandSchema,
  TaskVerbCommandSchema,
} from "@outer/gate/contracts/task-commands"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { Context as EffectContext, Schema, Struct } from "effect"
import { AppScopeSchema } from "./app-scope.js"
export { AppScopeSchema } from "./app-scope.js"
export type { AppScope } from "./app-scope.js"
import type { GatewayServiceEffect } from "./common.js"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
  GatewayStringArraySchema,
} from "./common.js"
import {
  ComposerInsertResourceActionSchema,
  ComposerInsertTextActionSchema,
  ComposerInvokeCommandActionSchema,
  ComposerSectionIdSchema,
} from "./composer.js"
import { ServedWakeSelectorSchema } from "./correlation.js"
import { EvidenceRecordSchema, EvidenceSourceSchema } from "./evidence.js"
import { FleetDevicePublicKeySchema } from "./fleet-authority.js"
import {
  FleetPairingDeliverySchema,
  FleetPairingTrustPresentationSchema,
} from "./fleet-pairing.js"
import {
  turnFields,
  TurnOutcomeSchema,
  turnPromptTextIssue,
} from "./turn-intake.js"
import { ComputerIdentityRefSchema } from "./computer-identity.js"
import { RuntimeStatusResultSchema } from "./runtime.js"
import { SpaceRulesSchema } from "./space-rules.js"
import { FleetProjectionFrontierStampSchema } from "./fleet-fact.js"
import {
  SpaceListResultSchema,
  SpaceResultSchema,
  SpaceSummarySchema,
} from "./spaces.js"
import { type GatewayUserResult, GatewayUserSchema } from "./users-auth.js"
import { TaskViewSchema } from "./task.js"
import { QuestionSchema } from "@outer/gate/contracts/question"
import { PairingCodeSchema } from "@outer/gate/contracts/device-pairing"
import {
  PasswordHolderSchema,
  PasswordKindSchema,
  PasswordScopeFields,
  PasswordSiteSchema,
  PasswordUsernameSchema,
} from "@outer/gate/contracts/passwords"

const AppNullableStringSchema = Schema.NullOr(Schema.String)
const AppTenantIdSchema = Schema.NullOr(GatewayNonEmptyStringSchema)
const AppIdSchema = GatewayNonEmptyStringSchema
const AppSpaceSlugsSchema = GatewayStringArraySchema
const AppConnectionStatusSchema = Schema.Literals(["active", "revoked"])
const AppPairRequestStatusSchema = Schema.Literals([
  "pending",
  "approved",
  "denied",
  "expired",
  "cancelled",
])

const AppsOptionalRequestedSpaceSlugsSchema = Schema.optional(
  GatewayStringArraySchema,
)

export const AppPairingCreateInputSchema = Schema.Struct({
  appId: Schema.optional(AppIdSchema),
  appName: Schema.optional(GatewayNonEmptyStringSchema),
  app: Schema.optional(GatewayRecordSchema),
  appVersion: Schema.optional(Schema.String),
  deviceName: Schema.optional(Schema.String),
  requestedScopes: Schema.optional(GatewayStringArraySchema),
  requestedSpaceSlugs: AppsOptionalRequestedSpaceSlugsSchema,
  scopes: Schema.optional(GatewayStringArraySchema),
  spaceSlugs: Schema.optional(AppSpaceSlugsSchema),
  devicePublicKey: Schema.optional(FleetDevicePublicKeySchema),
  ttlMs: Schema.optional(Schema.Number),
})
export const AppPublicPairingCreateInputSchema = Schema.Struct({
  ...AppPairingCreateInputSchema.fields,
  devicePublicKey: FleetDevicePublicKeySchema,
  code: PairingCodeSchema.annotate({
    description:
      "The code a Connect a device pairing shows, made by the person on a computer they are signed into. The app is admitted at once with full access, or refused.",
  }),
})
const AppsOptionalAppIdSchema = Schema.optional(Schema.String)
const AppsOptionalSpaceSlugsSchema = Schema.optional(GatewayStringArraySchema)
const AppsOptionalUserIdSchema = Schema.optional(Schema.String)

export const AppManagedConnectionInputSchema = Schema.Struct({
  personId: AppsOptionalUserIdSchema,
  tenantId: AppTenantIdSchema,
  appId: AppsOptionalAppIdSchema,
  name: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.NullOr(Schema.String)),
  deviceName: Schema.optional(Schema.NullOr(Schema.String)),
  scopes: Schema.optional(GatewayStringArraySchema),
  spaceSlugs: AppsOptionalSpaceSlugsSchema,
})
const AppsAppIdSchema = GatewayNonEmptyStringSchema

const AppsOptionalEventTypeIdSchema = Schema.optional(Schema.String)

export const AppRegisterEventTypeInputSchema = Schema.Struct({
  eventTypeId: AppsOptionalEventTypeIdSchema,
  eventType: Schema.optional(GatewayRecordSchema),
})
const AppsOptionalNullableAppIdSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)
const AppsOptionalNullableConnectionIdSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)
const AppsOptionalNullableExternalEventIdSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)
const AppsOptionalNullableSpaceSlugSchema = Schema.optional(
  Schema.NullOr(Schema.String),
)

export const AppIngestEventInputSchema = Schema.Struct({
  type: Schema.optional(Schema.String),
  payload: Schema.optional(GatewayRecordSchema),
  content: Schema.optional(GatewayRecordSchema),
  externalEventId: AppsOptionalNullableExternalEventIdSchema,
  metadata: Schema.optional(GatewayRecordSchema),
  servedWakeSelector: Schema.optional(ServedWakeSelectorSchema),
  spaceSlug: AppsOptionalNullableSpaceSlugSchema,
  connectionId: AppsOptionalNullableConnectionIdSchema,
  appId: AppsOptionalNullableAppIdSchema,
})

const AppNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const AppPositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const AppPositivePageLimitSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(100),
)
const AppsOptionalRootIdSchema = Schema.optional(GatewayNonEmptyStringSchema)
const AppsSpaceSlugSchema = GatewayNonEmptyStringSchema

export const AppComposerQueryInputSchema = Schema.Struct({
  spaceSlug: AppsSpaceSlugSchema,
  rootId: AppsOptionalRootIdSchema,
  query: Schema.String,
  limit: Schema.optional(AppPositivePageLimitSchema),
})

export const AppComposerUnsupportedActionSchema = Schema.Struct({
  type: Schema.Literal("unsupported"),
  actionType: GatewayNonEmptyStringSchema,
  reason: Schema.Literal("paired_client_unsupported"),
})

export const AppComposerEntryActionSchema = Schema.Union([
  ComposerInsertResourceActionSchema,
  ComposerInsertTextActionSchema,
  ComposerInvokeCommandActionSchema,
  AppComposerUnsupportedActionSchema,
])
const AppsEntryIdSchema = GatewayNonEmptyStringSchema
const AppsSourceIdSchema = GatewayNonEmptyStringSchema

export const AppComposerRegistryEntrySchema = Schema.Struct({
  sourceId: AppsSourceIdSchema,
  entryId: AppsEntryIdSchema,
  label: GatewayNonEmptyStringSchema,
  detail: Schema.optional(Schema.String),
  aliases: Schema.Array(Schema.String),
  action: AppComposerEntryActionSchema,
})

export const AppComposerSourceFailureSchema = Schema.Struct({
  sourceId: AppsSourceIdSchema,
  label: GatewayNonEmptyStringSchema,
  code: GatewayNonEmptyStringSchema,
  message: Schema.Literal("Composer source is temporarily unavailable."),
  retryable: Schema.Boolean,
})

export const AppComposerSectionSchema = Schema.Struct({
  sectionId: ComposerSectionIdSchema,
  label: GatewayNonEmptyStringSchema,
  order: Schema.Number.check(Schema.isInt(), Schema.isFinite()),
  entries: Schema.Array(AppComposerRegistryEntrySchema),
  failures: Schema.Array(AppComposerSourceFailureSchema),
})

export const AppComposerQueryResultSchema = Schema.Struct({
  spaceSlug: AppsSpaceSlugSchema,
  query: Schema.String,
  sections: Schema.Array(AppComposerSectionSchema),
})

export const APP_UPLOAD_SCHEMA_VERSION = "app-upload.v1" as const
export const APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH = 1024 * 1024
export const APP_UPLOAD_MAX_REFERENCES_PER_INTENT = 8

export const AppUploadIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
)
export const AppUploadReferenceIdSchema = Schema.String.check(
  Schema.isPattern(/^app-upload:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
)
const AppUploadSha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const UPLOAD_FILE_NAME_REFUSED_CHARACTERS = /[\u0000-\u001f\u007f/\\:*?"<>|]/u
const AppUploadFileNameSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(160),
  Schema.makeFilter((value) =>
    UPLOAD_FILE_NAME_REFUSED_CHARACTERS.test(value)
      ? "Upload file names cannot contain paths or control characters."
      : undefined,
  ),
)
export const AppUploadMediaTypeSchema = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(
    /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/,
  ),
).annotate({
  description:
    "The file's media type, lowercase and without parameters, such as image/png or application/pdf. Any type is taken.",
})

export const AppUploadStartInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  uploadId: AppUploadIdSchema,
  idempotencyKey: GatewayNonEmptyStringSchema,
  spaceSlug: AppsSpaceSlugSchema,
  fileName: AppUploadFileNameSchema,
  mediaType: AppUploadMediaTypeSchema,
  sizeBytes: AppPositiveIntegerSchema,
  expectedContentSha256: Schema.optional(AppUploadSha256Schema),
})

export const AppUploadChunkInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  chunkIndex: AppNonNegativeIntegerSchema,
  offset: AppNonNegativeIntegerSchema,
  dataBase64: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(Math.ceil(APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH / 3) * 4 + 4),
  ),
  chunkSha256: Schema.optional(AppUploadSha256Schema),
})

export const AppUploadCompleteInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  expectedContentSha256: Schema.optional(AppUploadSha256Schema),
})

export const AppUploadCancelInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
})

export const OwnerUploadInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  uploadId: AppUploadIdSchema,
  spaceId: GatewayNonEmptyStringSchema,
  fileName: AppUploadFileNameSchema,
  mediaType: AppUploadMediaTypeSchema,
  dataBase64: Schema.String.check(Schema.isMinLength(1)),
})
export type OwnerUploadInput = typeof OwnerUploadInputSchema.Type

export const OwnerUploadStartInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  spaceId: GatewayNonEmptyStringSchema,
  fileName: AppUploadFileNameSchema,
  mediaType: AppUploadMediaTypeSchema,
  sizeBytes: AppPositiveIntegerSchema,
  expectedContentSha256: Schema.optional(AppUploadSha256Schema),
})
export type OwnerUploadStartInput = typeof OwnerUploadStartInputSchema.Type

export const AppUploadCustodianSchema = ComputerIdentityRefSchema

export const AppUploadReferenceSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  reference: AppUploadReferenceIdSchema,
  uploadId: AppUploadIdSchema,
  custodian: AppUploadCustodianSchema,
  spaceSlug: AppsSpaceSlugSchema,
  fileName: AppUploadFileNameSchema,
  mediaType: AppUploadMediaTypeSchema,
  sizeBytes: AppPositiveIntegerSchema,
  contentSha256: AppUploadSha256Schema,
  completedAt: GatewayNonEmptyStringSchema,
  expiresAt: GatewayNonEmptyStringSchema,
})

export const AppUploadStateSchema = Schema.Literals(["active", "completed"])

export const AppUploadStatusSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  uploadId: AppUploadIdSchema,
  state: AppUploadStateSchema,
  custodian: AppUploadCustodianSchema,
  spaceSlug: AppsSpaceSlugSchema,
  fileName: AppUploadFileNameSchema,
  mediaType: AppUploadMediaTypeSchema,
  sizeBytes: AppPositiveIntegerSchema,
  receivedBytes: AppNonNegativeIntegerSchema,
  nextChunkIndex: AppNonNegativeIntegerSchema,
  createdAt: GatewayNonEmptyStringSchema,
  updatedAt: GatewayNonEmptyStringSchema,
  expiresAt: GatewayNonEmptyStringSchema,
  reference: Schema.optional(AppUploadReferenceSchema),
})

export const AppUploadCancelResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  cancelled: Schema.Literal(true),
  uploadId: AppUploadIdSchema,
})

export const AppUploadValidatedReferencesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_UPLOAD_SCHEMA_VERSION),
  custodian: AppUploadCustodianSchema,
  references: Schema.Array(AppUploadReferenceSchema).check(
    Schema.isMaxLength(APP_UPLOAD_MAX_REFERENCES_PER_INTENT),
  ),
})

const AppUploadReferencesSchema = Schema.Array(
  AppUploadReferenceIdSchema,
).check(
  Schema.isMaxLength(APP_UPLOAD_MAX_REFERENCES_PER_INTENT),
  Schema.makeFilter((references) =>
    new Set(references).size === references.length
      ? undefined
      : "Intent upload references must be unique.",
  ),
)

export const AppTurnInputSchema = Schema.Struct({
  ...turnFields,
  uploadReferences: Schema.optional(AppUploadReferencesSchema),
}).check(Schema.makeFilter(turnPromptTextIssue))

export const AppAnswerInputSchema = Schema.Struct({
  requestId: GatewayNonEmptyStringSchema,
  response: GatewayRecordSchema,
  uploadReferences: Schema.optional(
    Schema.Record(Schema.String, AppUploadReferencesSchema),
  ).annotate({
    description:
      "For a question's file fields: the completed uploads the person attached, by field id. The files appear in the asking Task's folder copy under .outer/files/.",
  }),
})

export const AppIntakeInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("turn"), turn: AppTurnInputSchema }),
  Schema.Struct({
    kind: Schema.Literal("answer"),
    answer: AppAnswerInputSchema,
  }),
]).annotate({ identifier: "AppIntakeInput" })

export const AppIntakeResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("turn"), outcome: TurnOutcomeSchema }),
  Schema.Struct({
    kind: Schema.Literal("answer"),
    requestId: GatewayNonEmptyStringSchema,
    taskId: GatewayNonEmptyStringSchema,
    rootId: GatewayNonEmptyStringSchema,
    replayed: Schema.Boolean,
  }),
]).annotate({ identifier: "AppIntakeResult" })

export function appIntakeResultHttpStatus(
  result: Schema.Codec.Encoded<typeof AppIntakeResultSchema>,
) {
  return result.kind === "turn" && result.outcome.kind === "task_created"
    ? (201 as const)
    : (200 as const)
}

export const AppTaskCommandInputSchema = Schema.Struct({
  command: Schema.Union([TaskCommandSchema, TaskVerbCommandSchema]),
})
export type AppTaskCommandInput = Schema.Schema.Type<
  typeof AppTaskCommandInputSchema
>
const AppsOptionalTaskIdSchema = Schema.optional(GatewayNonEmptyStringSchema)
const AppsRootIdSchema = GatewayNonEmptyStringSchema
const AppsRootRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: AppsRootIdSchema,
})

export const AppTaskCommandResultSchema = Schema.Struct({
  rootId: AppsRootIdSchema,
  rootRef: AppsRootRefSchema,
  taskId: AppsOptionalTaskIdSchema,
  taskTree: TaskSnapshotSchema,
  task: Schema.optional(TaskViewSchema),
})
  .check(
    Schema.makeFilter((projection) => {
      if (
        projection.rootId !== projection.rootRef.taskId ||
        projection.rootId !== projection.taskTree.root.rootId
      )
        return "root Task projection must bind its exact canonical Task root."
      if ((projection.taskId === undefined) !== (projection.task === undefined))
        return "A selected Task projection must include both its explicit id and view."
      if (
        projection.task &&
        (projection.task.taskId !== projection.taskId ||
          projection.task.rootRef.taskId !== projection.rootId ||
          !projection.taskTree.tasks.some(
            (task) =>
              task.taskId === projection.taskId &&
              task.goal.ref.revisionId === projection.task?.goalRef.revisionId,
          ))
      )
        return "A selected Task must bind an exact Task Goal included in the root Task graph."
      return undefined
    }),
  )
  .annotate({ identifier: "AppTaskCommandResult" })

const AppInteractionDeliverySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("app"),
  }),
  Schema.Struct({
    kind: Schema.Literal("channel"),
  }),
])

const AppInteractionPresentationOptionSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
  description: Schema.optional(Schema.String),
  style: Schema.optional(Schema.Literals(["primary", "secondary", "danger"])),
})

const AppInteractionPresentationSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  message: Schema.String,
  options: Schema.optional(
    Schema.Array(AppInteractionPresentationOptionSchema),
  ),
})

const AppInteractionCommonFieldsRootIdSchema = GatewayNonEmptyStringSchema
const AppInteractionCommonFieldsSpaceSlugSchema = GatewayNonEmptyStringSchema

const AppInteractionCommonFields = {
  id: GatewayNonEmptyStringSchema,
  rootId: AppInteractionCommonFieldsRootIdSchema,
  spaceSlug: AppInteractionCommonFieldsSpaceSlugSchema,
  createdAt: GatewayNonEmptyStringSchema,
  delivery: AppInteractionDeliverySchema,
  presentation: AppInteractionPresentationSchema,
}
const AppInteractionPermissionResolutionSchema = Schema.Struct({
  outcome: Schema.Literals(["grant", "reject"]),
  persist: Schema.optional(Schema.Literals(["none", "thread", "space"])),
  message: Schema.optional(Schema.String),
})
const AppInteractionPermissionMetadataEvidenceIdSchema =
  GatewayNonEmptyStringSchema

const AppInteractionPermissionMetadataSchema = Schema.Struct({
  expiresAt: Schema.optional(Schema.String),
  evidenceRefs: Schema.optional(
    Schema.Array(
      Schema.Struct({
        evidenceId: AppInteractionPermissionMetadataEvidenceIdSchema,
      }),
    ),
  ),
})
const AppInteractionPermissionPayloadSchema = Schema.Struct({
  permission: GatewayNonEmptyStringSchema,
  patterns: GatewayStringArraySchema,
  always: GatewayStringArraySchema,
  metadata: AppInteractionPermissionMetadataSchema,
  optionResolution: Schema.Record(
    Schema.String,
    AppInteractionPermissionResolutionSchema,
  ),
  scope: Schema.optional(Schema.String),
})
const AppInteractionElicitationPayloadServerIdSchema =
  GatewayNonEmptyStringSchema

const AppInteractionElicitationPayloadSchema = Schema.Struct({
  serverId: AppInteractionElicitationPayloadServerIdSchema,
  serverName: Schema.optional(Schema.String),
  question: QuestionSchema,
})

export const AppInteractionProjectionSchema = Schema.Union([
  Schema.Struct({
    ...AppInteractionCommonFields,
    kind: Schema.Literals(["question", "request_input", "problem"]),
    delivery: Schema.Struct({
      viewer: OwnerPrincipalRefSchema,
      personalSpaceId: GatewayNonEmptyStringSchema,
      surfaceChain: Schema.Array(PersonalAttentionSurfaceSchema),
      watch: Schema.Boolean,
      muted: Schema.Boolean,
    }),
    payload: Schema.Struct({ question: QuestionSchema }),
  }),
  Schema.Struct({
    ...AppInteractionCommonFields,
    kind: Schema.Literal("permission"),
    payload: AppInteractionPermissionPayloadSchema,
  }),
  Schema.Struct({
    ...AppInteractionCommonFields,
    kind: Schema.Literal("elicitation"),
    payload: AppInteractionElicitationPayloadSchema,
  }),
]).annotate({ identifier: "AppInteractionProjection" })

export const AppInteractionListResultSchema = Schema.Struct({
  interactions: Schema.Array(AppInteractionProjectionSchema),
}).annotate({ identifier: "AppInteractionListResult" })

export const AppPendingRequestSchema = Schema.Struct({
  requestId: GatewayNonEmptyStringSchema,
  kind: Schema.Literals(["question", "approval"]),
  taskId: GatewayNonEmptyStringSchema,
  rootId: GatewayNonEmptyStringSchema,
  spaceId: GatewayNonEmptyStringSchema,
  createdAt: GatewayNonEmptyStringSchema,
  expiresAt: Schema.NullOr(GatewayNonEmptyStringSchema),
  question: QuestionSchema,
  password: Schema.optional(
    Schema.Struct({
      site: PasswordSiteSchema,
      username: Schema.NullOr(PasswordUsernameSchema),
      kind: PasswordKindSchema,
      holders: Schema.Array(PasswordHolderSchema),
      ...PasswordScopeFields,
    }),
  ).annotate({
    description:
      "Present when this is a password request: the password is typed into the passwords answer, which puts it straight into the Space's passwords or the personal keychain, and the fields say only where it is saved.",
  }),
}).annotate({
  identifier: "AppPendingRequest",
  description:
    "One pending request addressed to the person, in the one question shape: a question an agent asked has the fields its sender listed, and an approval is one choice field named decision whose options are the answers offered (approve, deny, and always where offered). It is answered through the intake's answer with one value per field; a secret field is answered with the name it was saved under as a token for the field's site in the person's Passwords vault, after the client saves it there.",
})
export type AppPendingRequest = Schema.Schema.Type<
  typeof AppPendingRequestSchema
>

export const AppPendingRequestListResultSchema = Schema.Struct({
  requests: Schema.Array(AppPendingRequestSchema),
}).annotate({ identifier: "AppPendingRequestListResult" })
export type AppPendingRequestListResult = Schema.Schema.Type<
  typeof AppPendingRequestListResultSchema
>

export const AppTaskResultSchema = Schema.Struct({
  task: TaskViewSchema,
}).annotate({ identifier: "AppTaskResult" })

export const APP_EVIDENCE_INSPECTION_SCHEMA_VERSION =
  "app-evidence-inspection.v1" as const
export const APP_EVIDENCE_ARTIFACT_MAX_BYTE_LENGTH = 16 * 1024 * 1024

export const AppEvidenceAvailabilitySchema = Schema.Literals([
  "available",
  "pruned",
  "unavailable",
])
const AppsEvidenceIdSchema = GatewayNonEmptyStringSchema
const AppsTaskIdSchema = GatewayNonEmptyStringSchema

export const AppEvidenceAddressSchema = Schema.Struct({
  rootId: AppsRootIdSchema,
  taskId: AppsTaskIdSchema,
  evidenceId: AppsEvidenceIdSchema,
})

export const AppEvidenceSummarySchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_EVIDENCE_INSPECTION_SCHEMA_VERSION),
  address: AppEvidenceAddressSchema,
  kind: EvidenceRecordSchema.fields.kind,
  summary: GatewayNonEmptyStringSchema,
  source: Schema.Struct({
    kind: EvidenceSourceSchema.fields.kind,
    label: GatewayNonEmptyStringSchema,
  }),
  createdAt: GatewayNonEmptyStringSchema,
  availability: AppEvidenceAvailabilitySchema,
})

export const AppEvidenceArtifactSummarySchema = Schema.Struct({
  contentAddress: GatewayContentAddressSchema,
  mediaType: GatewayNonEmptyStringSchema,
  byteLength: Schema.NullOr(AppNonNegativeIntegerSchema),
  fileName: GatewayNonEmptyStringSchema,
  disposition: Schema.Literals(["inline", "attachment"]),
  downloadable: Schema.Boolean,
})
export const AppEvidenceInspectionResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(APP_EVIDENCE_INSPECTION_SCHEMA_VERSION),
  address: AppEvidenceAddressSchema,
  availability: AppEvidenceAvailabilitySchema,
  evidence: Schema.optional(AppEvidenceSummarySchema),
  artifact: Schema.optional(AppEvidenceArtifactSummarySchema),
})

export const AppEvidencePageResultSchema = Schema.Struct({
  taskId: AppsTaskIdSchema,
  evidence: Schema.Array(AppEvidenceSummarySchema),
  nextCursor: Schema.NullOr(GatewayNonEmptyStringSchema),
  total: AppNonNegativeIntegerSchema,
})

export const AppPageQuerySchema = Schema.Struct({
  limit: Schema.optional(AppPositivePageLimitSchema),
  cursor: Schema.optional(GatewayNonEmptyStringSchema),
})

const AppsArraySpaceSlugsSchema = Schema.Array(Schema.String)
const AppsArrayScopesSchema = Schema.Array(AppScopeSchema)
const AppsUserIdSchema = GatewayNonEmptyStringSchema

export const AppConnectionSchema = Schema.Struct({
  credentialAuthorityGeneration: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ),
  id: GatewayNonEmptyStringSchema,
  personId: AppsUserIdSchema,
  tenantId: AppTenantIdSchema,
  appId: AppsAppIdSchema,
  name: Schema.String,
  appVersion: AppNullableStringSchema,
  deviceName: AppNullableStringSchema,
  scopes: AppsArrayScopesSchema,
  scoped: Schema.optional(Schema.Boolean).annotate({
    description:
      "True when the connection is approved for named Spaces only, even when none of them exists any more and spaceSlugs is empty; false when it reaches every Space of the person.",
  }),
  spaceSlugs: AppsArraySpaceSlugsSchema,
  status: AppConnectionStatusSchema,
  pairedDevice: Schema.Boolean.annotate({
    description:
      "True when a device such as a phone made this connection by pairing with a code that the person approved; false for a connection an app or the person made directly.",
  }),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  revokedAt: AppNullableStringSchema,
  lastUsedAt: AppNullableStringSchema,
})
export const AppSocketConnectionSchema = AppConnectionSchema.mapFields(
  Struct.pick([
    "id",
    "personId",
    "tenantId",
    "appId",
    "name",
    "appVersion",
    "deviceName",
    "scopes",
    "spaceSlugs",
  ]),
).annotate({
  description:
    "The connection an app socket's ready frame names: who it acts for, its app, its scopes and the Spaces it reaches.",
})
export type AppSocketConnection = Schema.Schema.Type<
  typeof AppSocketConnectionSchema
>

const AppChannelOutboundAttachmentSchema = Schema.Struct({
  path: Schema.String,
  mimeType: Schema.optional(Schema.String),
  fileName: Schema.optional(Schema.String),
})

export const AppChannelOutboundMessageSchema = Schema.Struct({
  id: Schema.String,
  channelId: Schema.optional(Schema.String),
  chatJid: Schema.String,
  text: Schema.optional(Schema.String),
  replyToMessageId: Schema.optional(Schema.String),
  attachment: Schema.optional(AppChannelOutboundAttachmentSchema),
  metadata: Schema.optional(GatewayRecordSchema),
})
export type AppChannelOutboundMessage = Schema.Schema.Type<
  typeof AppChannelOutboundMessageSchema
>

export const AppChannelOutboundTypingSchema = Schema.Struct({
  id: Schema.String,
  channelId: Schema.optional(Schema.String),
  chatJid: Schema.String,
  isTyping: Schema.Boolean,
  metadata: Schema.optional(GatewayRecordSchema),
})
export type AppChannelOutboundTyping = Schema.Schema.Type<
  typeof AppChannelOutboundTypingSchema
>

export const AppChannelOutboundDraftSchema = Schema.Struct({
  id: Schema.String,
  draftId: Schema.String,
  channelId: Schema.optional(Schema.String),
  chatJid: Schema.String,
  text: Schema.String,
  replyToMessageId: Schema.optional(Schema.String),
  metadata: Schema.optional(GatewayRecordSchema),
})
export type AppChannelOutboundDraft = Schema.Schema.Type<
  typeof AppChannelOutboundDraftSchema
>

export const AppChannelOutboundAckSchema = Schema.Struct({
  acknowledged: Schema.Literal(true),
  id: Schema.String,
})

const AppsArrayApprovedSpaceSlugsSchema = Schema.Array(Schema.String)
const AppsArrayRequestedSpaceSlugsSchema = Schema.Array(Schema.String)
const AppsConnectionIdSchema = AppNullableStringSchema
const AppsVariant2UserIdSchema = AppNullableStringSchema

export const AppPairRequestSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  personId: AppsVariant2UserIdSchema,
  tenantId: AppTenantIdSchema,
  appId: AppsAppIdSchema,
  appName: Schema.String,
  appVersion: AppNullableStringSchema,
  deviceName: AppNullableStringSchema,
  devicePublicKey: FleetDevicePublicKeySchema,
  trustPresentation: FleetPairingTrustPresentationSchema,
  requestedScopes: AppsArrayScopesSchema,
  requestedSpaceSlugs: AppsArrayRequestedSpaceSlugsSchema,
  approvedScopes: AppsArrayScopesSchema,
  approvedSpaceSlugs: AppsArrayApprovedSpaceSlugsSchema,
  status: AppPairRequestStatusSchema,
  connectionId: AppsConnectionIdSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  expiresAt: Schema.String,
  resolvedAt: AppNullableStringSchema,
})
const AppsExternalEventIdSchema = AppNullableStringSchema

export const AppStoredEventSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  type: GatewayNonEmptyStringSchema,
  payload: GatewayRecordSchema,
  externalEventId: AppsExternalEventIdSchema,
  metadata: GatewayRecordSchema,
  createdAt: Schema.String,
})
const AppsVariant2AppIdSchema = AppNullableStringSchema

export const AppEventTypeSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  personId: AppsUserIdSchema,
  connectionId: AppsConnectionIdSchema,
  appId: AppsVariant2AppIdSchema,
  type: GatewayNonEmptyStringSchema,
  displayName: AppNullableStringSchema,
  description: AppNullableStringSchema,
  schema: Schema.NullOr(GatewayRecordSchema),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export const AppConnectionsResultSchema = Schema.Struct({
  connections: Schema.Array(AppConnectionSchema),
})

export const AppConnectionResultSchema = Schema.Struct({
  connection: Schema.NullOr(AppConnectionSchema),
})
const AppsOptionalConnectionIdSchema = Schema.optional(Schema.String)

export const AppRevokeCurrentConnectionResultSchema = Schema.Struct({
  revoked: Schema.Boolean,
  connectionId: AppsOptionalConnectionIdSchema,
})

/** A public pairing answers with the request and its signed delivery at once. */
export const AppPublicPairingCreateResultSchema = Schema.Struct({
  request: AppPairRequestSchema,
  delivery: FleetPairingDeliverySchema,
})

/** Browser/React Native socket admission adds the public websocket URL. */
export const AppConnectResultSchema = Schema.Struct({
  ticket: GatewayNonEmptyStringSchema,
  url: GatewayNonEmptyStringSchema,
  expiresAt: Schema.String,
})

export const AppCurrentUserResultSchema = Schema.Struct({
  user: GatewayUserSchema,
})

export const AppRuntimeReadyResultSchema = Schema.Struct({
  runtime: RuntimeStatusResultSchema,
})

export const AppSpacesResultSchema = Schema.Struct({
  ...SpaceListResultSchema.fields,
  defaultSpace: Schema.optional(Schema.NullOr(SpaceDesignationSchema)),
  /** The admitted fact frontier this local Space list was answered under. */
  frontier: FleetProjectionFrontierStampSchema,
}).annotate({ identifier: "AppSpacesResult" })
export const AppSpaceResultSchema = SpaceResultSchema

export const AppEventTypeResultSchema = Schema.Struct({
  eventType: AppEventTypeSchema,
})
const AppsEventIdSchema = GatewayNonEmptyStringSchema
const AppsIngressEventIdSchema = GatewayNonEmptyStringSchema

export const AppIngestEventResultSchema = Schema.Struct({
  event: AppStoredEventSchema,
  eventId: AppsEventIdSchema,
  ingressEventId: AppsIngressEventIdSchema,
  accepted: Schema.Boolean,
  deduplicated: Schema.optional(Schema.Boolean),
})

export const AppEventTypesResultSchema = Schema.Struct({
  eventTypes: Schema.Array(AppEventTypeSchema),
})

export type AppConnection = Schema.Schema.Type<typeof AppConnectionSchema>
export type AppPairingCreateInput = Schema.Schema.Type<
  typeof AppPairingCreateInputSchema
>
export type AppPublicPairingCreateInput = Schema.Schema.Type<
  typeof AppPublicPairingCreateInputSchema
>
export type AppManagedConnectionInput = Schema.Schema.Type<
  typeof AppManagedConnectionInputSchema
>

export type AppRegisterEventTypeInput = Schema.Schema.Type<
  typeof AppRegisterEventTypeInputSchema
>
export type AppIngestEventInput = Schema.Schema.Type<
  typeof AppIngestEventInputSchema
>
export type AppTurnInput = Schema.Codec.Encoded<typeof AppTurnInputSchema>
export type AppIntakeInput = Schema.Codec.Encoded<typeof AppIntakeInputSchema>
export type AppIntakeResult = Schema.Codec.Encoded<typeof AppIntakeResultSchema>
export type AppComposerQueryInput = Schema.Schema.Type<
  typeof AppComposerQueryInputSchema
>
export type AppComposerEntryAction = Schema.Schema.Type<
  typeof AppComposerEntryActionSchema
>
export type AppComposerRegistryEntry = Schema.Schema.Type<
  typeof AppComposerRegistryEntrySchema
>
export type AppComposerSourceFailure = Schema.Schema.Type<
  typeof AppComposerSourceFailureSchema
>
export type AppComposerSection = Schema.Schema.Type<
  typeof AppComposerSectionSchema
>
export type AppComposerQueryResult = Schema.Schema.Type<
  typeof AppComposerQueryResultSchema
>
export type AppUploadId = Schema.Schema.Type<typeof AppUploadIdSchema>
export type AppUploadReferenceId = Schema.Schema.Type<
  typeof AppUploadReferenceIdSchema
>
export type AppUploadMediaType = Schema.Schema.Type<
  typeof AppUploadMediaTypeSchema
>
export type AppUploadStartInput = Schema.Schema.Type<
  typeof AppUploadStartInputSchema
>
export type AppUploadChunkInput = Schema.Schema.Type<
  typeof AppUploadChunkInputSchema
>
export type AppUploadCompleteInput = Schema.Schema.Type<
  typeof AppUploadCompleteInputSchema
>
export type AppUploadCancelInput = Schema.Schema.Type<
  typeof AppUploadCancelInputSchema
>
export type AppUploadReference = Schema.Schema.Type<
  typeof AppUploadReferenceSchema
>
export type AppUploadStatus = Schema.Schema.Type<typeof AppUploadStatusSchema>
export type AppUploadCustodian = Schema.Schema.Type<
  typeof AppUploadCustodianSchema
>
export type AppUploadValidatedReferences = Schema.Schema.Type<
  typeof AppUploadValidatedReferencesSchema
>
export type AppUploadCancelResult = Schema.Schema.Type<
  typeof AppUploadCancelResultSchema
>
export type AppTaskCommandResult = Schema.Schema.Type<
  typeof AppTaskCommandResultSchema
>
export type AppInteractionProjection = Schema.Schema.Type<
  typeof AppInteractionProjectionSchema
>
export type AppInteractionListResult = Schema.Schema.Type<
  typeof AppInteractionListResultSchema
>
export type AppTaskResult = Schema.Schema.Type<typeof AppTaskResultSchema>
export type AppEvidenceAvailability = Schema.Schema.Type<
  typeof AppEvidenceAvailabilitySchema
>
export type AppEvidenceAddress = Schema.Schema.Type<
  typeof AppEvidenceAddressSchema
>
export type AppEvidenceSummary = Schema.Schema.Type<
  typeof AppEvidenceSummarySchema
>
export type AppEvidenceArtifactSummary = Schema.Schema.Type<
  typeof AppEvidenceArtifactSummarySchema
>
export type AppEvidenceInspectionResult = Schema.Schema.Type<
  typeof AppEvidenceInspectionResultSchema
>
export type AppEvidencePageResult = Schema.Schema.Type<
  typeof AppEvidencePageResultSchema
>
export type AppPageQuery = Schema.Schema.Type<typeof AppPageQuerySchema>
export type AppPairRequest = Schema.Schema.Type<typeof AppPairRequestSchema>
export type AppStoredEvent = Schema.Schema.Type<typeof AppStoredEventSchema>
export type AppEventType = Schema.Schema.Type<typeof AppEventTypeSchema>
export type AppConnectionsResult = Schema.Schema.Type<
  typeof AppConnectionsResultSchema
>
export type AppConnectionResult = Schema.Schema.Type<
  typeof AppConnectionResultSchema
>
export type AppRevokeCurrentConnectionResult = Schema.Schema.Type<
  typeof AppRevokeCurrentConnectionResultSchema
>
export type AppPublicPairingCreateResult = Schema.Schema.Type<
  typeof AppPublicPairingCreateResultSchema
>

export type AppConnectResult = Schema.Schema.Type<typeof AppConnectResultSchema>
export type AppCurrentUserResult = Schema.Schema.Type<
  typeof AppCurrentUserResultSchema
>
export type AppRuntimeReadyResult = Schema.Schema.Type<
  typeof AppRuntimeReadyResultSchema
>
export type AppSpacesResult = Schema.Schema.Type<typeof AppSpacesResultSchema>
export type AppSpaceResult = Schema.Schema.Type<typeof AppSpaceResultSchema>
export type AppEventTypeResult = Schema.Schema.Type<
  typeof AppEventTypeResultSchema
>
export type AppIngestEventResult = Schema.Schema.Type<
  typeof AppIngestEventResultSchema
>
export type AppEventTypesResult = Schema.Schema.Type<
  typeof AppEventTypesResultSchema
>

export const AppManagedConnectionResultSchema = Schema.Struct({
  connection: AppConnectionSchema,
  token: Schema.String,
})
export type AppManagedConnectionResult = Schema.Schema.Type<
  typeof AppManagedConnectionResultSchema
>

export const AppSpaceMakeBodySchema = Schema.Struct({
  slug: Schema.optional(Schema.String),
  rules: SpaceRulesSchema,
  workspaceMode: Schema.optional(Schema.Literals(["shared", "isolated"])),
  workingDirectory: Schema.optional(Schema.String),
})

export const AppSpaceRulesUpdateBodySchema = Schema.Struct({
  rules: SpaceRulesSchema,
})

export const AppSpaceRulesResponseSchema = Schema.Struct({
  personId: Schema.String,
  spaceSlug: Schema.String,
  rules: SpaceRulesSchema,
  versionId: Schema.String,
  ownerAppConnectionId: Schema.NullOr(Schema.String),
  ownerAppId: Schema.NullOr(Schema.String),
})

export const AppSpaceMakeResultSchema = Schema.Struct({
  space: Schema.NullOr(SpaceSummarySchema),
  rules: AppSpaceRulesResponseSchema,
})

export const AppSpaceRulesUpdateResultSchema = Schema.Struct({
  rules: AppSpaceRulesResponseSchema,
})

export const AppUserConnectionsListResultSchema = Schema.Struct({
  personId: Schema.String,
  connections: Schema.Array(AppConnectionSchema),
})

export const AppUserConnectionRevokedResultSchema = Schema.Struct({
  revoked: Schema.Literal(true),
  app: AppConnectionSchema,
})

export type AppConnectionServiceApi = {
  readonly listConnections: () => GatewayServiceEffect<AppConnectionsResult>
  readonly currentConnection: () => GatewayServiceEffect<AppConnectionResult>
  readonly currentUser: () => GatewayServiceEffect<GatewayUserResult>
  readonly revokeConnection: (
    connectionId: string,
  ) => GatewayServiceEffect<AppConnectionResult>
  readonly revokeConnectionsOfPerson: (
    personId: string,
  ) => GatewayServiceEffect<void>
  readonly revokeCurrentConnection: () => GatewayServiceEffect<AppRevokeCurrentConnectionResult>
  readonly createPairing: (
    input: AppPublicPairingCreateInput,
  ) => GatewayServiceEffect<AppPublicPairingCreateResult>
  readonly createManagedConnection: (
    input: AppManagedConnectionInput,
  ) => GatewayServiceEffect<AppManagedConnectionResult>
  readonly registerEventType: (
    input: AppRegisterEventTypeInput,
  ) => GatewayServiceEffect<AppEventTypeResult>
  readonly ingestEvent: (
    input: AppIngestEventInput,
  ) => GatewayServiceEffect<AppIngestEventResult>
  readonly listEventTypes: () => GatewayServiceEffect<AppEventTypesResult>
}

export class AppConnectionService extends EffectContext.Service<
  AppConnectionService,
  AppConnectionServiceApi
>()("@outer/gate/AppConnectionService") {}
