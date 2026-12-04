import { Schema } from "effect"
import {
  GatewayJsonObjectSchema,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import { LatencyReportSchema } from "@outer/gate/contracts/latency-report"
import {
  SpaceEnvironmentCallableAvailabilitySchema,
  SpaceEnvironmentRouteDiagnosticSchema,
} from "@outer/gate/contracts/space-environment"

export const MAX_KEYBINDING_VALUE_LENGTH = 64
export const MAX_KEYBINDING_WHEN_LENGTH = 256

export const KeybindingKeySchema = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEYBINDING_VALUE_LENGTH),
)
export const KeybindingCommandSchema = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEYBINDING_VALUE_LENGTH),
)
export const KeybindingWhenSchema = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEYBINDING_WHEN_LENGTH),
)

export const KeybindingRuleSchema = Schema.Struct({
  key: KeybindingKeySchema,
  command: KeybindingCommandSchema,
  when: Schema.optional(KeybindingWhenSchema),
})

export const KeybindingDeleteInputSchema = Schema.Struct({
  key: Schema.optional(KeybindingKeySchema),
  command: KeybindingCommandSchema,
})

export const KeybindingIssueSchema = Schema.Struct({
  kind: Schema.Literals([
    "keybindings.invalid-entry",
    "keybindings.malformed-config",
  ]),
  index: Schema.optional(Schema.Number),
  message: Schema.String,
})

export const KeybindingsStateSchema = Schema.Struct({
  configPath: Schema.String,
  rules: Schema.Array(KeybindingRuleSchema),
  issues: Schema.Array(KeybindingIssueSchema),
})

export const SpacePlaceCallablesSchema = Schema.Struct({
  spaceSlug: Schema.String,
  callables: Schema.Array(SpaceEnvironmentCallableAvailabilitySchema),
})

export const SpacePlaceDiagnosticsSchema = Schema.Struct({
  spaceSlug: Schema.String,
  diagnostics: Schema.Array(SpaceEnvironmentRouteDiagnosticSchema),
})

export const SpaceRulesAuthoringPlaceSchema = Schema.Struct({
  modelIds: Schema.Array(Schema.String),
  modelAccessProviderIds: Schema.Array(Schema.String),
})

export const SpaceRulesAuthoringJsonSchemaSchema = Schema.StructWithRest(
  Schema.Struct({
    "x-outer-environment": SpaceRulesAuthoringPlaceSchema,
  }),
  [Schema.Record(Schema.String, GatewayJsonValueSchema)],
)

export const GATEWAY_API_WORKSPACE_COMPONENT_SCHEMAS =
  gatewayApiComponentBindings({
    KeybindingRule: KeybindingRuleSchema,
    KeybindingDeleteInput: KeybindingDeleteInputSchema,
    KeybindingsState: KeybindingsStateSchema,
    UserUsageExport: GatewayJsonObjectSchema,
    LatencyReport: LatencyReportSchema,
    SpaceEnvironmentCallables: SpacePlaceCallablesSchema,
    SpaceEnvironmentDiagnostics: SpacePlaceDiagnosticsSchema,
    SpaceRulesAuthoringJsonSchema: SpaceRulesAuthoringJsonSchemaSchema,
  })

export const GATEWAY_API_WORKSPACE_BODY_RESPONSE_COMPONENTS = [
  "SpaceRulesAuthoringJsonSchema",
] as const
