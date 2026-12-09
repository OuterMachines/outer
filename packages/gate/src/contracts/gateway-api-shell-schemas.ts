import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import { PluginSpaceUsageResultSchema } from "@outer/gate/contracts/plugin-space-usage"
import {
  AppPlacesInSpaceResultSchema,
  AppPlacesListResultSchema,
  AppPlacesPairInputSchema,
  AppPlacesPairResultSchema,
} from "@outer/gate/contracts/app-place"
import { SpaceHealthResultSchema } from "@outer/gate/contracts/space-health"
import { SpaceLastMessageResultSchema } from "@outer/gate/contracts/space-last-message"
import { FolderDiffArtifactResultSchema } from "@outer/gate/contracts/space-folders"

const webhookEndpointInputFields = {
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  spaceSlug: Schema.optional(Schema.NullOr(Schema.String)),
  eventType: Schema.optional(Schema.NullOr(Schema.String)),
  providerKind: Schema.optional(Schema.NullOr(Schema.String)),
  signingSecret: Schema.optional(Schema.NullOr(Schema.String)),
  enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
} as const

export const GatewayWebhookEndpointUpdateInputSchema = Schema.Struct(
  webhookEndpointInputFields,
).annotate({ identifier: "GatewayWebhookEndpointUpdateInput" })

export const GatewayWebhookEndpointCreateInputSchema = Schema.Struct({
  ...webhookEndpointInputFields,
  tenantId: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({ identifier: "GatewayWebhookEndpointCreateInput" })

export const GatewayWebhookEndpointSchema = Schema.Struct({
  id: Schema.String,
  personId: Schema.String,
  tenantId: Schema.NullOr(Schema.String),
  displayName: Schema.String,
  spaceId: Schema.NullOr(Schema.String),
  eventType: Schema.String,
  providerKind: Schema.String,
  enabled: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  rotatedAt: Schema.NullOr(Schema.String),
  lastTriggeredAt: Schema.NullOr(Schema.String),
  hasSigningSecret: Schema.Boolean,
}).annotate({ identifier: "GatewayWebhookEndpoint" })

export const GatewayWebhookEndpointExposureSchema = Schema.Struct({
  mode: Schema.Literals(["private", "webhooks-only", "full-public"]),
  status: Schema.Literals(["publicly_reachable", "not_publicly_exposed"]),
  publiclyReachable: Schema.Boolean,
  needsAttention: Schema.Boolean,
  publicUrl: Schema.NullOr(Schema.String),
  tailnetUrl: Schema.NullOr(Schema.String),
}).annotate({ identifier: "GatewayWebhookEndpointExposure" })

const webhookEndpointManagementFields = {
  endpoint: GatewayWebhookEndpointSchema,
  exposure: GatewayWebhookEndpointExposureSchema,
  publicUrl: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
} as const

export const GatewayWebhookEndpointManagementSchema = Schema.Struct(
  webhookEndpointManagementFields,
).annotate({ identifier: "GatewayWebhookEndpointManagement" })

export const GatewayWebhookEndpointWithSecretSchema = Schema.Struct({
  secret: Schema.String,
  ...webhookEndpointManagementFields,
}).annotate({ identifier: "GatewayWebhookEndpointWithSecret" })

export const GatewayWebhookEndpointListSchema = Schema.Struct({
  personId: Schema.String,
  endpoints: Schema.Array(GatewayWebhookEndpointManagementSchema),
}).annotate({ identifier: "GatewayWebhookEndpointList" })

export const GatewayWebhookEndpointDeletedSchema = Schema.Struct({
  deleted: Schema.Boolean,
}).annotate({ identifier: "GatewayWebhookEndpointDeleted" })

export const GATEWAY_API_SHELL_COMPONENT_SCHEMAS = gatewayApiComponentBindings({
  PluginSpaceUsageResult: PluginSpaceUsageResultSchema,
  AppPlacesListResult: AppPlacesListResultSchema,
  AppPlacesInSpaceResult: AppPlacesInSpaceResultSchema,
  AppPlacesPairInput: AppPlacesPairInputSchema,
  AppPlacesPairResult: AppPlacesPairResultSchema,
  SpaceLastMessageResult: SpaceLastMessageResultSchema,
  SpaceHealthResult: SpaceHealthResultSchema,
  FolderDiffArtifactResult: FolderDiffArtifactResultSchema,
  GatewayWebhookEndpointCreateInput: GatewayWebhookEndpointCreateInputSchema,
  GatewayWebhookEndpointUpdateInput: GatewayWebhookEndpointUpdateInputSchema,
  GatewayWebhookEndpointManagement: GatewayWebhookEndpointManagementSchema,
  GatewayWebhookEndpointWithSecret: GatewayWebhookEndpointWithSecretSchema,
  GatewayWebhookEndpointList: GatewayWebhookEndpointListSchema,
  GatewayWebhookEndpointDeleted: GatewayWebhookEndpointDeletedSchema,
})
