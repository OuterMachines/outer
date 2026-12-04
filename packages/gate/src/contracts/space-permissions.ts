import {
  CallableSourceGroupSchema,
  ToolExposureSchema,
} from "@outer/gate/contracts/callable-admission"
import { PlaceIdSchema } from "@outer/gate/contracts/place"
import { ExecutionNetworkPostureSchema } from "@outer/gate/contracts/execution-host"
import { GatewayApiHttpMethodSchema } from "@outer/gate/contracts/gateway-api-disposition"
import type { GATEWAY_API_OPERATION_IDS } from "@outer/gate/contracts/gateway-api-operation-inventory"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { EffortModelRouteRefSchema } from "@outer/gate/contracts/effort"
import { Schema } from "effect"

export const SPACE_PERMISSIONS_SCHEMA_VERSION = "space-permissions.v1" as const

const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
)
const SummarySchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2048),
)
const TimestampSchema = IdentifierSchema.check(
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value))
      ? undefined
      : "Space permission timestamps must be ISO instants.",
  ),
)

export const SPACE_PERMISSION_CATEGORIES = [
  "execution",
  "members",
  "processors",
  "callables",
  "accounts",
] as const

export const SpacePermissionCategorySchema = Schema.Literals(
  SPACE_PERMISSION_CATEGORIES,
)
export type SpacePermissionCategory = Schema.Schema.Type<
  typeof SpacePermissionCategorySchema
>

export const SpacePermissionSourceRecordSchema = Schema.Literals([
  "space_rules",
  "product_plan_space_manifest",
  "execution_policy",
  "space_ownership",
  "space_membership",
  "provider_account",
  "space_folder_credential_binding",
])

export const SpacePermissionSourceSchema = Schema.Struct({
  record: SpacePermissionSourceRecordSchema,
  ref: IdentifierSchema,
  revision: Schema.NullOr(IdentifierSchema),
})
export type SpacePermissionSource = Schema.Schema.Type<
  typeof SpacePermissionSourceSchema
>

export const SPACE_PERMISSION_CHANGE_OPERATION_IDS = [
  "spaceFolders.configureCredentialBinding",
  "spaceFolders.revoke",
  "users.me.auth.providers.clear",
  "users.me.spaces.executionSettings.configure",
  "users.me.spaces.moduleMutations.apply",
] as const satisfies ReadonlyArray<(typeof GATEWAY_API_OPERATION_IDS)[number]>
export type SpacePermissionChangeOperationId =
  (typeof SPACE_PERMISSION_CHANGE_OPERATION_IDS)[number]

export const SpacePermissionChangeRefSchema = Schema.Struct({
  operationId: Schema.Literals(SPACE_PERMISSION_CHANGE_OPERATION_IDS),
  method: GatewayApiHttpMethodSchema,
  path: IdentifierSchema,
  commandKind: Schema.NullOr(IdentifierSchema),
})
export type SpacePermissionChangeRef = Schema.Schema.Type<
  typeof SpacePermissionChangeRefSchema
>

export const SpacePermissionDetailSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("attached_place"),
    placeId: PlaceIdSchema,
    isDefault: Schema.Boolean,
    ownedBy: Schema.NullOr(OwnerPrincipalRefSchema),
    network: Schema.NullOr(ExecutionNetworkPostureSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("space_member"),
    principal: OwnerPrincipalRefSchema,
    accountName: Schema.NullOr(IdentifierSchema),
    role: Schema.Literals(["owner", "member"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("processor_selection"),
    mode: Schema.Literals(["all", "selected"]),
    processorIds: Schema.Array(IdentifierSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("model_selection"),
    mode: Schema.Literals(["all", "selected"]),
    modelRouteRefs: Schema.Array(EffortModelRouteRefSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("model_route"),
    processorId: IdentifierSchema,
    accessProviderId: IdentifierSchema,
    routeId: IdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("callable_defaults"),
    restricted: Schema.Literal(false),
  }),
  Schema.Struct({
    kind: Schema.Literal("callable_admission"),
    address: IdentifierSchema,
    displayName: IdentifierSchema,
    sourceGroup: CallableSourceGroupSchema,
    exposure: Schema.optional(ToolExposureSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("connected_account"),
    displayName: IdentifierSchema,
    accountKind: Schema.Literals([
      "api_key",
      "oauth",
      "token",
      "secret_binding",
      "app_connection",
      "external_session",
      "unknown",
    ]),
    usedBy: Schema.Literals(["owner_task", "space_folder"]),
    folder: Schema.NullOr(
      Schema.Struct({
        folderId: IdentifierSchema,
        bindingId: IdentifierSchema,
        generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      }),
    ),
  }).check(
    Schema.makeFilter((account) =>
      (account.usedBy === "space_folder") === (account.folder !== null)
        ? undefined
        : "A connected account names its Space Folder exactly when a Space Folder uses it.",
    ),
  ),
])
export type SpacePermissionDetail = Schema.Schema.Type<
  typeof SpacePermissionDetailSchema
>
export type SpacePermissionEntryKind = SpacePermissionDetail["kind"]

const CATEGORY_OF_KIND = {
  attached_place: "execution",
  space_member: "members",
  processor_selection: "processors",
  model_selection: "processors",
  model_route: "processors",
  callable_defaults: "callables",
  callable_admission: "callables",
  connected_account: "accounts",
} as const satisfies Record<SpacePermissionEntryKind, SpacePermissionCategory>

export function spacePermissionCategoryOf(
  kind: SpacePermissionEntryKind,
): SpacePermissionCategory {
  return CATEGORY_OF_KIND[kind]
}

export const SpacePermissionEntrySchema = Schema.Struct({
  id: IdentifierSchema,
  category: SpacePermissionCategorySchema,
  summary: SummarySchema,
  grantedBy: Schema.NullOr(OwnerPrincipalRefSchema),
  grantedAt: Schema.NullOr(TimestampSchema),
  changeable: Schema.Boolean,
  change: Schema.NullOr(SpacePermissionChangeRefSchema),
  source: SpacePermissionSourceSchema,
  detail: SpacePermissionDetailSchema,
}).check(
  Schema.makeFilter((entry) =>
    entry.changeable !== (entry.change !== null)
      ? "A Space permission entry carries a change reference exactly when it is changeable."
      : spacePermissionCategoryOf(entry.detail.kind) !== entry.category
        ? `A ${entry.detail.kind} entry belongs to the ${spacePermissionCategoryOf(entry.detail.kind)} category.`
        : undefined,
  ),
)
export type SpacePermissionEntry = Schema.Schema.Type<
  typeof SpacePermissionEntrySchema
>

export const SpacePermissionCategoryReportSchema = Schema.Union([
  Schema.Struct({
    category: SpacePermissionCategorySchema,
    status: Schema.Literal("available"),
    entries: Schema.Array(SpacePermissionEntrySchema),
  }).check(
    Schema.makeFilter((report) =>
      report.entries.every((entry) => entry.category === report.category)
        ? new Set(report.entries.map((entry) => entry.id)).size ===
          report.entries.length
          ? undefined
          : "Space permission entry ids are unique within a category."
        : "Every entry of a category report belongs to that category.",
    ),
  ),
  Schema.Struct({
    category: SpacePermissionCategorySchema,
    status: Schema.Literal("unavailable"),
    reason: SummarySchema,
  }),
])
export type SpacePermissionCategoryReport = Schema.Schema.Type<
  typeof SpacePermissionCategoryReportSchema
>

export const SpacePermissionsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_PERMISSIONS_SCHEMA_VERSION),
  space: Schema.Struct({
    spaceId: IdentifierSchema,
    slug: IdentifierSchema,
    displayName: IdentifierSchema,
    owner: OwnerPrincipalRefSchema,
  }),
  viewer: Schema.Struct({
    principal: OwnerPrincipalRefSchema,
    access: Schema.Literals(["owner", "member"]),
  }),
  readAt: TimestampSchema,
  categories: Schema.Array(SpacePermissionCategoryReportSchema).check(
    Schema.makeFilter((reports) =>
      reports.length === SPACE_PERMISSION_CATEGORIES.length &&
      reports.every(
        (report, index) =>
          report.category === SPACE_PERMISSION_CATEGORIES[index],
      )
        ? undefined
        : `Space permissions report every category once, in the order ${SPACE_PERMISSION_CATEGORIES.join(", ")}.`,
    ),
  ),
}).annotate({ identifier: "SpacePermissions" })
export type SpacePermissions = Schema.Schema.Type<typeof SpacePermissionsSchema>

export const SpaceMemberAddInputSchema = Schema.Struct({
  member: ContextIdentityRefSchema,
}).annotate({ identifier: "SpaceMemberAddInput" })

export const SpaceMemberSchema = Schema.Struct({
  spaceId: IdentifierSchema,
  member: ContextIdentityRefSchema,
  membershipId: IdentifierSchema,
  joinedAt: TimestampSchema,
}).annotate({ identifier: "SpaceMember" })
export type SpaceMember = Schema.Schema.Type<typeof SpaceMemberSchema>
