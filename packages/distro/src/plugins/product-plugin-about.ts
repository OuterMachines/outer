import { PluginSetupStepSchema } from "@outer/gate/contracts/user-plugins"
import type {
  ProductPluginAbout,
  ProductPluginAddedSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { Option, Schema } from "effect"
import type { ProductDistributionPlugin } from "#outer/distribution/product-distribution"

type Added = Schema.Schema.Type<typeof ProductPluginAddedSchema>

const CapabilitySchema = Schema.Struct({
  type: Schema.String,
  displayName: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
})
const ProviderSchema = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  capabilities: Schema.optional(Schema.Array(Schema.Unknown)),
})
const SkillSchema = Schema.Struct({
  display: Schema.Struct({
    name: Schema.String,
    description: Schema.optional(Schema.String),
  }),
})
const SetupSchema = Schema.Struct({
  label: Schema.NonEmptyString,
  description: Schema.optional(Schema.String),
  steps: Schema.optional(Schema.Array(PluginSetupStepSchema)),
})
const SettingsSchema = Schema.Struct({
  userSettingsForm: Schema.Struct({ fields: Schema.Array(Schema.Unknown) }),
})
const FieldSchema = Schema.Struct({
  label: Schema.NonEmptyString,
  hidden: Schema.optional(Schema.Boolean),
  sensitive: Schema.optional(Schema.Boolean),
})

const KINDS = new Map<string, Added["kind"]>([
  ["processor", "agent"],
  ["model_provider", "model_provider"],
  ["model_access_provider", "model_provider"],
  ["model_catalog", "model_provider"],
  ["folder_kind_provider", "folder"],
  ["place", "place"],
  ["managed_mcp_server", "mcp_server"],
])

const decoded = <A>(schema: Schema.Decoder<A>, value: unknown) =>
  Schema.decodeUnknownOption(schema)(value)

function addedBy(plugin: ProductDistributionPlugin): ReadonlyArray<Added> {
  const added = new Map<string, Added>()
  for (const raw of plugin.contributions.contributes.providers ?? []) {
    const provider = decoded(ProviderSchema, raw)
    if (Option.isNone(provider)) continue
    for (const capabilityRaw of provider.value.capabilities ?? []) {
      const capability = decoded(CapabilitySchema, capabilityRaw)
      if (Option.isNone(capability)) continue
      const kind = KINDS.get(capability.value.type)
      const name =
        capability.value.displayName ??
        capability.value.name ??
        provider.value.displayName
      if (kind === undefined || name === undefined || name.length === 0)
        continue
      added.set(`${kind}\u0000${name}`, {
        kind,
        name,
        description: capability.value.description ?? null,
      })
    }
  }
  for (const raw of plugin.contributions.contributes.skills ?? []) {
    const skill = decoded(SkillSchema, raw)
    if (Option.isNone(skill) || skill.value.display.name.length === 0) continue
    added.set(`skill\u0000${skill.value.display.name}`, {
      kind: "skill",
      name: skill.value.display.name,
      description: skill.value.display.description ?? null,
    })
  }
  return [...added.values()]
}

export function productPluginAbout(
  plugin: ProductDistributionPlugin,
): ProductPluginAbout {
  const setup = decoded(SetupSchema, plugin.contributions.contributes.setup)
  const fields = Option.match(
    decoded(SettingsSchema, plugin.contributions.contributes.settings),
    {
      onNone: () => [],
      onSome: (settings) =>
        settings.userSettingsForm.fields.flatMap((raw) =>
          Option.match(decoded(FieldSchema, raw), {
            onNone: () => [],
            onSome: (field) =>
              field.hidden === true
                ? []
                : [{ label: field.label, sensitive: field.sensitive === true }],
          }),
        ),
    },
  )
  return {
    version: plugin.pluginJson.version ?? null,
    adds: addedBy(plugin),
    setup: Option.match(setup, {
      onNone: () => null,
      onSome: (declared) => ({
        label: declared.label,
        description: declared.description ?? null,
        ...(declared.steps === undefined ? {} : { steps: declared.steps }),
      }),
    }),
    settings: fields,
  }
}
