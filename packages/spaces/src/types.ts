import { SpacePlacesSchema } from "@outer/gate/contracts/space-places"
import type { SpaceRetentionPolicy } from "@outer/gate/contracts/retention"
import { Schema } from "effect"

export type { SpaceRetentionPolicy } from "@outer/gate/contracts/retention"

const NonEmptyTrimmedStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const SpaceUnknownRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type SpaceUnknownRecord = Schema.Schema.Type<
  typeof SpaceUnknownRecordSchema
>

export type SpaceWorkspaceMode = "shared" | "isolated"

export type SpaceWorkspaceDefinition = {
  mode?: SpaceWorkspaceMode
}

export const SpaceRuntimeModelDescriptorSchema = Schema.Struct({
  providerID: NonEmptyTrimmedStringSchema,
  modelID: NonEmptyTrimmedStringSchema,
})

export type SpaceRuntimeModelDescriptor = Schema.Schema.Type<
  typeof SpaceRuntimeModelDescriptorSchema
>

export const SpaceRuntimeAccessRootDefinitionSchema = Schema.Struct({
  hostPath: NonEmptyTrimmedStringSchema,
  targetPath: Schema.optional(NonEmptyTrimmedStringSchema),
  readonly: Schema.optional(Schema.Boolean),
  permissionPattern: Schema.optional(NonEmptyTrimmedStringSchema),
})

export type SpaceRuntimeAccessRootDefinition = Schema.Schema.Type<
  typeof SpaceRuntimeAccessRootDefinitionSchema
>

const SpaceRuntimeOverrideIdSchema = Schema.NullOr(Schema.String)

export const SpaceRuntimeDefinitionSchema = Schema.Struct({
  accessRoots: Schema.optional(
    Schema.Array(SpaceRuntimeAccessRootDefinitionSchema),
  ),
  timeout: Schema.optional(Schema.Number),
  model: Schema.optional(
    Schema.Union([Schema.String, SpaceRuntimeModelDescriptorSchema]),
  ),
  modelBindings: Schema.optional(
    Schema.Array(SpaceRuntimeModelDescriptorSchema),
  ),
  processorId: Schema.optional(SpaceRuntimeOverrideIdSchema),
  processors: Schema.optional(Schema.Array(Schema.String)),
  evidenceSearchProviderId: Schema.optional(SpaceRuntimeOverrideIdSchema),
  evidenceSearchProviders: Schema.optional(Schema.Array(Schema.String)),
  workspaceProviderId: Schema.optional(SpaceRuntimeOverrideIdSchema),
  workspaceProviders: Schema.optional(Schema.Array(Schema.String)),
  executionSurfaces: Schema.optional(Schema.Array(Schema.String)),
  workingDirectory: Schema.optional(Schema.String),
  places: Schema.optional(SpacePlacesSchema),
})

export type SpaceRuntimeDefinition = Schema.Schema.Type<
  typeof SpaceRuntimeDefinitionSchema
>

export type SpaceSkillReference = {
  id: string
  enabled?: boolean
  settings?: SpaceUnknownRecord | null
}

export const SpaceSelectionPolicySchema = Schema.Struct({
  enabled: Schema.optional(Schema.Array(NonEmptyTrimmedStringSchema)),
  disabled: Schema.optional(Schema.Array(NonEmptyTrimmedStringSchema)),
}).check(
  Schema.makeFilter((policy) => {
    const enabled = new Set(policy.enabled ?? [])
    for (const disabled of policy.disabled ?? []) {
      if (enabled.has(disabled)) {
        return `Selection policy cannot both enable and disable "${disabled}".`
      }
    }
    return undefined
  }),
)

export type SpaceSelectionPolicy = Schema.Schema.Type<
  typeof SpaceSelectionPolicySchema
>

export type SpaceMcpServerReference = {
  serverId: string
  transportKind?: "process"
  enabled?: boolean
  settings?: SpaceUnknownRecord | null
}

export type SpacePermissionDeclaration = {
  capability: string
  details?: SpaceUnknownRecord
}
