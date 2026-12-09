import {
  AppComposerQueryInputSchema,
  AppTurnInputSchema,
  AppSpaceMakeBodySchema,
  AppUploadCancelInputSchema,
  AppUploadChunkInputSchema,
  AppUploadCompleteInputSchema,
  AppUploadIdSchema,
  AppUploadStartInputSchema,
} from "@outer/gate/contracts/apps"
import { ProductPluginLifecycleCommandInputSchema } from "@outer/gate/contracts/product-plugin-lifecycle"
import { SpaceRulesSchema } from "@outer/gate/contracts/space-rules"
import { SpaceCreateInputSchema } from "@outer/gate/contracts/spaces"
import { Schema } from "effect"

const FleetSpaceRulesUpdateInputSchema = Schema.Struct({
  spaceSlug: Schema.NonEmptyString,
  rules: SpaceRulesSchema,
})

export const FleetSeatMutationSchema = Schema.Union([
  Schema.Struct({
    family: Schema.Literal("space"),
    action: Schema.Literal("create"),
    input: SpaceCreateInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("space"),
    action: Schema.Literal("make"),
    input: AppSpaceMakeBodySchema,
  }),
  Schema.Struct({
    family: Schema.Literal("space"),
    action: Schema.Literal("rules.update"),
    input: FleetSpaceRulesUpdateInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("upload"),
    action: Schema.Literal("start"),
    input: AppUploadStartInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("upload"),
    action: Schema.Literal("append"),
    uploadId: AppUploadIdSchema,
    input: AppUploadChunkInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("upload"),
    action: Schema.Literal("complete"),
    uploadId: AppUploadIdSchema,
    input: AppUploadCompleteInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("upload"),
    action: Schema.Literal("cancel"),
    uploadId: AppUploadIdSchema,
    input: AppUploadCancelInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("upload"),
    action: Schema.Literal("validate"),
    input: AppTurnInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("plugin"),
    action: Schema.Literal("list"),
  }),
  Schema.Struct({
    family: Schema.Literal("plugin"),
    action: Schema.Literals(["install", "uninstall", "enable", "disable"]),
    pluginId: Schema.NonEmptyString,
    input: ProductPluginLifecycleCommandInputSchema,
  }),
  Schema.Struct({
    family: Schema.Literal("composer"),
    action: Schema.Literal("query"),
    input: AppComposerQueryInputSchema,
  }),
])

export type FleetSeatMutation = Schema.Schema.Type<
  typeof FleetSeatMutationSchema
>
export type FleetSeatMutationCommit = {
  readonly representation: unknown
}
export const fleetSeatMutationCreated = (mutation: FleetSeatMutation) =>
  (mutation.family === "space" && mutation.action === "create") ||
  (mutation.family === "upload" && mutation.action === "start")

export const fleetSeatMutationUploadReferences = (
  mutation: FleetSeatMutation,
) =>
  mutation.family === "upload" && mutation.action === "validate"
    ? (mutation.input.uploadReferences ?? [])
    : []
