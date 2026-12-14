import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  SpaceIdSchema,
  SpaceTimestampSchema,
} from "@outer/gate/contracts/folder-space"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderIdSchema,
  TaskFolderNameSchema,
  WorkspaceFolderAccessSchema,
} from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"
import { Actions, Id, sortedUnique } from "#space-resources/common.js"
import {
  SpaceTemplateSchema,
  SpaceTemplateReviewSchema,
} from "#space-resources/templates.js"

const identity = {
  schemaVersion: Schema.Literal("outer.resource-ref.v1"),
  owner: OwnerPrincipalRefSchema,
  providerId: Id,
}
export const LibraryFolderRefSchema = Schema.Struct({
  ...identity,
  kind: Schema.Literal("folder"),
  id: SpaceFolderIdSchema,
})
export type LibraryFolderRef = Schema.Schema.Type<typeof LibraryFolderRefSchema>
export const LibraryResourceRefSchema = Schema.Union([LibraryFolderRefSchema])
export type LibraryResourceRef = Schema.Schema.Type<
  typeof LibraryResourceRefSchema
>

export const LibraryResourceDescriptorSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.resource-descriptor.v1"),
  ref: LibraryResourceRefSchema,
  revision: Id,
  displayName: Id,
  capabilities: Actions,
  permittedActions: Actions,
  locations: Schema.Array(
    Schema.Struct({
      computerId: ComputerIdSchema,
      role: Schema.Literals(["host", "replica", "mount", "executor"]),
    }),
  ),
})
export type LibraryResourceDescriptor = Schema.Schema.Type<
  typeof LibraryResourceDescriptorSchema
>
export const LibraryResourceObservationSchema = Schema.Struct({
  ref: LibraryResourceRefSchema,
  observedAt: SpaceTimestampSchema,
  state: Schema.Literals(["available", "unavailable", "unknown"]),
  reason: Schema.optional(Id),
})

const GrantSource = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("owner") }),
  Schema.Struct({ kind: Schema.Literal("provider"), grantId: Id }),
])
const FolderModeSchema = Schema.Literals(["versioned", "volume"])
const FolderActionsSchema = Schema.Array(
  Schema.Literals(["list", "read", "stage", "merge", "publish"]),
).check(Schema.makeFilter(sortedUnique))
function checkFolderActions(value: {
  readonly mode: "versioned" | "volume"
  readonly actions: readonly string[]
}) {
  return value.actions.includes(value.mode === "volume" ? "merge" : "publish")
    ? "A Volume publishes and a Versioned Folder merges."
    : undefined
}

const binding = {
  schemaVersion: Schema.Literal("outer.space-binding.v1"),
  spaceId: SpaceIdSchema,
  alias: TaskFolderNameSchema,
  revision: Id,
  source: GrantSource,
}
export const SpaceResourceBindingSchema = Schema.Union([
  Schema.Struct({
    ...binding,
    resource: LibraryFolderRefSchema,
    mode: FolderModeSchema,
    ceiling: WorkspaceFolderAccessSchema,
    actions: FolderActionsSchema,
  }).check(
    Schema.makeFilter((value) =>
      value.ceiling === "read_only" &&
      value.actions.some((action) => action !== "read" && action !== "list")
        ? "Read-only bindings cannot modify a Folder."
        : checkFolderActions(value),
    ),
  ),
])
export type SpaceResourceBinding = Schema.Schema.Type<
  typeof SpaceResourceBindingSchema
>

export const LibraryResourceGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.resource-grant.v1"),
  resource: LibraryResourceRefSchema,
  source: GrantSource,
  subject: OwnerPrincipalRefSchema,
  revision: Id,
  scope: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("owner_scope") }),
    Schema.Struct({ kind: Schema.Literal("space"), spaceId: SpaceIdSchema }),
  ]),
  actions: Actions,
  state: Schema.Literals(["active", "revoked"]),
  expiresAt: Schema.optional(SpaceTimestampSchema),
})
export type LibraryResourceGrant = Schema.Schema.Type<
  typeof LibraryResourceGrantSchema
>
export const ResourceBindingStampSchema = Schema.Struct({
  resource: LibraryResourceRefSchema,
  spaceId: SpaceIdSchema,
  bindingRevision: Id,
  grantRevision: Id,
})
export type ResourceBindingStamp = Schema.Schema.Type<
  typeof ResourceBindingStampSchema
>
export const BoundFolderSchema = SpaceResourceBindingSchema.members[0].check(
  Schema.makeFilter((value) =>
    value.source.kind === "provider" &&
    (value.mode !== "versioned" || value.ceiling !== "read_only")
      ? "A Space membership grant can only read a Versioned Folder."
      : undefined,
  ),
)
export type BoundFolder = typeof BoundFolderSchema.Type
export const BoundFoldersSchema = Schema.Array(BoundFolderSchema)
  .check(
    Schema.isMaxLength(1000),
    Schema.makeFilter((bindings) =>
      new Set(bindings.map((b) => b.resource.id)).size === bindings.length &&
      new Set(bindings.map((b) => b.alias)).size === bindings.length
        ? undefined
        : "Each Folder and alias may occur once.",
    ),
  )
  .annotate({ parseOptions: { onExcessProperty: "error" } })

const edit = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("detach"),
    folderId: SpaceFolderIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("attach"),
    folderId: SpaceFolderIdSchema,
    alias: TaskFolderNameSchema,
    access: Schema.Literals(["read", "write"]),
    merge: Schema.Boolean,
    publish: Schema.optionalKey(Schema.Boolean),
    shareWithMembers: Schema.optionalKey(Schema.Boolean),
  }).check(
    Schema.makeFilter((value) =>
      (value.merge || value.publish) && value.access !== "write"
        ? "Merging or publishing needs write access."
        : value.merge && value.publish
          ? "A Folder cannot both merge and publish."
          : value.shareWithMembers && value.access !== "read"
            ? "Membership grants support read-only access."
            : undefined,
    ),
  ),
])
export const SpaceResourceProposalSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.resource-proposal.v1"),
  template: Schema.optionalKey(SpaceTemplateSchema),
  spaceId: SpaceIdSchema,
  changes: Schema.Array(edit).check(
    Schema.isMaxLength(1000),
    Schema.makeFilter((changes) =>
      new Set(changes.map((c) => c.folderId)).size === changes.length
        ? undefined
        : "Change each Folder once.",
    ),
  ),
})
export type SpaceResourceProposal = typeof SpaceResourceProposalSchema.Type
const projected = Schema.Struct({
  alias: TaskFolderNameSchema,
  mode: Schema.optionalKey(FolderModeSchema),
  ceiling: Schema.optionalKey(WorkspaceFolderAccessSchema),
  shareWithMembers: Schema.optionalKey(Schema.Boolean),
  descriptor: LibraryResourceDescriptorSchema,
  stamp: ResourceBindingStampSchema,
  actions: FolderActionsSchema,
})
export const SpaceResourceViewSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.resource-view.v1"),
  spaceId: SpaceIdSchema,
  revision: Id,
  bindings: Schema.Array(projected),
  mayManage: Schema.optionalKey(Schema.Boolean),
})
export type SpaceResourceView = typeof SpaceResourceViewSchema.Type
export const SpaceResourcePlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.resource-plan.v1"),
  templateReview: Schema.optionalKey(SpaceTemplateReviewSchema),
  proposal: SpaceResourceProposalSchema,
  revision: Id,
  affectedTasks: Schema.optionalKey(Schema.Array(Id)),
  changes: Schema.Array(
    Schema.Struct({
      folderId: SpaceFolderIdSchema,
      before: Schema.NullOr(projected),
      after: Schema.NullOr(projected),
      broader: Schema.Boolean,
    }),
  ),
})
export type SpaceResourcePlan = typeof SpaceResourcePlanSchema.Type
