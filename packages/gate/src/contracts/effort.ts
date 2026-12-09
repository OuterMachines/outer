import { Schema } from "effect"

import { GatewayNonEmptyStringSchema } from "./common.js"
import { RuntimePackRequirementProjectionSchema } from "./runtime-packs.js"

const EffortAccessProviderIdSchema = GatewayNonEmptyStringSchema
const EffortRouteIdSchema = GatewayNonEmptyStringSchema

export const EffortModelRouteRefSchema = Schema.Struct({
  kind: Schema.Literal("model_route"),
  accessProviderId: EffortAccessProviderIdSchema,
  routeId: EffortRouteIdSchema,
})
export type EffortModelRouteRef = Schema.Schema.Type<
  typeof EffortModelRouteRefSchema
>

const EffortAttemptNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

export const AttemptEffortExecutorClassSchema = Schema.Literals([
  "direct_model",
  "processor_model",
  "system_utility",
  "verification",
])
export type AttemptEffortExecutorClass = Schema.Schema.Type<
  typeof AttemptEffortExecutorClassSchema
>

export const AttemptEffortBudgetFrontierSchema = Schema.Struct({
  remaining: Schema.NullOr(EffortAttemptNonNegativeIntegerSchema),
  reserved: EffortAttemptNonNegativeIntegerSchema,
  consumed: EffortAttemptNonNegativeIntegerSchema,
  unit: Schema.Literal("model_tokens"),
}).check(
  Schema.makeFilter((frontier) =>
    frontier.remaining === null || frontier.reserved <= frontier.remaining
      ? undefined
      : "Reserved Effort budget may not exceed remaining budget.",
  ),
)
export type AttemptEffortBudgetFrontier = Schema.Schema.Type<
  typeof AttemptEffortBudgetFrontierSchema
>

export const AttemptEffortProviderDirectiveSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("omit") }),
  Schema.Struct({
    kind: Schema.Literal("set"),
    value: GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256)),
  }),
])
export type AttemptEffortProviderDirective = Schema.Schema.Type<
  typeof AttemptEffortProviderDirectiveSchema
>

export const EXECUTION_PREPARATION_RECIPE_SCHEMA_VERSION =
  "execution-preparation-recipe.v1" as const

const ExecutionPreparationRecipeIdSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    /\s/u.test(value) ? "Expected a recipe id without whitespace." : undefined,
  ),
)

const ExecutionPreparationMountIdSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value)
      ? undefined
      : "Expected a portable preparation mount id.",
  ),
)

export const ExecutionPreparationRelativePathSchema =
  GatewayNonEmptyStringSchema.check(
    Schema.makeFilter((value) => {
      if (
        value.includes("\\") ||
        value.includes("\0") ||
        value.startsWith("/")
      ) {
        return "A preparation mount target must be a portable relative path."
      }
      const segments = value.split("/")
      return segments.some(
        (segment) =>
          segment.length === 0 || segment === "." || segment === "..",
      )
        ? "A preparation mount target may not contain empty, dot, or parent segments."
        : undefined
    }),
  )

export const ExecutionPreparationResumeSchema = Schema.Struct({
  script: ExecutionPreparationRelativePathSchema,
  arguments: Schema.Array(Schema.String).check(Schema.isMaxLength(64)),
  required: Schema.Boolean,
  timeoutMs: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(60_000),
  ),
}).annotate({ identifier: "ExecutionPreparationResume" })

export const ExecutionPreparationRecipeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_PREPARATION_RECIPE_SCHEMA_VERSION),
  recipeId: ExecutionPreparationRecipeIdSchema,
  runtimePack: RuntimePackRequirementProjectionSchema,
  arguments: Schema.Array(Schema.String).check(Schema.isMaxLength(64)),
  script: Schema.optional(ExecutionPreparationRelativePathSchema),
  folderIds: Schema.optional(
    Schema.Array(GatewayNonEmptyStringSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(256),
      Schema.makeFilter((ids) =>
        new Set(ids).size === ids.length
          ? undefined
          : "Preparation Folder selections must be unique.",
      ),
    ),
  ),
  resume: Schema.optional(ExecutionPreparationResumeSchema),
  mount: Schema.Struct({
    mountId: ExecutionPreparationMountIdSchema,
    targetRelativePath: ExecutionPreparationRelativePathSchema,
  }),
  required: Schema.Boolean,
  networkAccess: Schema.Literals(["denied", "allowed"]),
  timeoutMs: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(10 * 60 * 1_000),
  ),
}).annotate({ identifier: "ExecutionPreparationRecipe" })
export type ExecutionPreparationRecipe = Schema.Schema.Type<
  typeof ExecutionPreparationRecipeSchema
>

export const ExecutionPreparationRecipesSchema = Schema.Array(
  ExecutionPreparationRecipeSchema,
).check(
  Schema.makeFilter((recipes) => {
    const recipeIds = recipes.map(({ recipeId }) => recipeId)
    if (new Set(recipeIds).size !== recipeIds.length) {
      return "An execution profile may declare each preparation recipe id only once."
    }
    const mountIds = recipes.map(({ mount }) => mount.mountId)
    if (new Set(mountIds).size !== mountIds.length) {
      return "An execution profile may declare each preparation mount id only once."
    }
    const targets = recipes.map(({ mount }) => mount.targetRelativePath)
    if (new Set(targets).size !== targets.length) {
      return "An execution profile may declare each preparation mount target only once."
    }
    return targets.some((target, index) =>
      targets.some(
        (candidate, candidateIndex) =>
          candidateIndex !== index && candidate.startsWith(`${target}/`),
      ),
    )
      ? "Preparation mount targets may not overlap."
      : undefined
  }),
)
