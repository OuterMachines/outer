import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { Result, Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"

export const NETWORK_OPTIONS_SCHEMA_VERSION = "network-options.v1"
export const NETWORK_OPTIONS_PEER_PATH = "/gateway/v1/computers/network-options"
export const NETWORK_OPTIONS_ENV = "OUTER_NETWORK_OPTIONS"
export const NETWORK_OPTION_SPOOL_ENV = "OUTER_NETWORK_OPTION_SPOOL"
export const NETWORK_OPTION_SETTINGS_MAXIMUM = 16
export const NETWORK_OPTION_ACTIONS_MAXIMUM = 8

const Text = Schema.Trim.check(Schema.isMinLength(1))
const Sha256Hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))

const uniqueBy =
  <A>(key: (item: A) => string, what: string) =>
  (items: ReadonlyArray<A>) =>
    new Set(items.map(key)).size === items.length
      ? undefined
      : `Each ${what} must appear once.`

export const NetworkOptionIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/u),
).annotate({
  description:
    "A network option's id, which is the id of the plugin that declares it.",
})

export const NetworkOptionHelperIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u),
)

export const NetworkOptionSettingKeySchema = Schema.String.check(
  Schema.isPattern(/^[a-z][A-Za-z0-9]{0,31}$/u),
)

export const NetworkOptionSettingValueSchema = Schema.Union([
  Schema.String,
  Schema.Boolean,
  Schema.Number,
])
export type NetworkOptionSettingValue =
  typeof NetworkOptionSettingValueSchema.Type

export const NetworkOptionSettingTypeSchema = Schema.Literals([
  "text",
  "switch",
  "select",
  "number",
])
export type NetworkOptionSettingType =
  typeof NetworkOptionSettingTypeSchema.Type

const NetworkOptionSettingChoiceSchema = Schema.Struct({
  label: Text,
  value: Schema.String,
})

const networkOptionSettingFields = {
  key: NetworkOptionSettingKeySchema,
  label: Text,
  description: Schema.optional(Text),
  type: NetworkOptionSettingTypeSchema,
  options: Schema.optional(Schema.Array(NetworkOptionSettingChoiceSchema)),
  default: NetworkOptionSettingValueSchema,
}

export function networkOptionSettingValueFits(
  setting: {
    readonly type: NetworkOptionSettingType
    readonly options?: ReadonlyArray<{ readonly value: string }> | undefined
  },
  value: NetworkOptionSettingValue,
): boolean {
  if (setting.type === "switch") return typeof value === "boolean"
  if (setting.type === "number")
    return typeof value === "number" && Number.isFinite(value)
  if (typeof value !== "string") return false
  return (
    setting.type === "text" ||
    (setting.options ?? []).some((option) => option.value === value)
  )
}

export function networkOptionSettingFromText(
  setting: {
    readonly type: NetworkOptionSettingType
    readonly options?:
      | ReadonlyArray<{ readonly value: string; readonly label: string }>
      | undefined
  },
  text: string,
): NetworkOptionSettingValue | undefined {
  const typed = text.trim()
  switch (setting.type) {
    case "text":
      return typed
    case "switch":
      return typed === "true" ? true : typed === "false" ? false : undefined
    case "number": {
      const value = typed === "" ? Number.NaN : Number(typed)
      return Number.isFinite(value) ? value : undefined
    }
    case "select": {
      const name = typed.toLocaleLowerCase()
      return (setting.options ?? []).find(
        (option) =>
          option.value === typed || option.label.toLocaleLowerCase() === name,
      )?.value
    }
  }
  return setting.type satisfies never
}

export const NetworkOptionSettingSchema = Schema.Struct(
  networkOptionSettingFields,
).check(
  Schema.makeFilter((setting) =>
    setting.type === "select" && (setting.options ?? []).length === 0
      ? "A select setting lists the choices it offers."
      : undefined,
  ),
  Schema.makeFilter((setting) =>
    networkOptionSettingValueFits(setting, setting.default)
      ? undefined
      : "A setting's default must be a value of its type, and for a select one of its choices.",
  ),
)
export type NetworkOptionSetting = typeof NetworkOptionSettingSchema.Type

export const NetworkOptionActionSchema = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u)),
  label: Text,
})
export type NetworkOptionAction = typeof NetworkOptionActionSchema.Type

export const NetworkOptionServingSchema = Schema.Literals([
  "listen",
  "forward",
]).annotate({
  description:
    "listen: the option asks the Gateway to open its front entrance on given addresses. forward: the option's helper accepts connections itself and forwards them into a front entrance the Gateway gives it.",
})
export type NetworkOptionServing = typeof NetworkOptionServingSchema.Type

export const NetworkOptionManagedLimitSchema = Schema.Literal("tailscale")

const patternIssue = (pattern: string) =>
  Result.isSuccess(Result.try(() => new RegExp(pattern, "u")))
    ? undefined
    : "A credential pattern must be a valid regular expression."

export const NetworkOptionCredentialSchema = Schema.Struct({
  label: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  pattern: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(512),
    Schema.makeFilter(patternIssue),
  ),
}).annotate({
  description:
    "A secret the option can join with in place of the person's sign-in, such as an auth key: the person stores it once on the computer setting up a hosted computer, it must match pattern, and the hosted computer hands it to the option at its first start only.",
})
export type NetworkOptionCredential = typeof NetworkOptionCredentialSchema.Type

export const NetworkOptionHostedSchema = Schema.Struct({
  credential: Schema.optional(NetworkOptionCredentialSchema),
}).annotate({
  description:
    "Says this option makes a hosted computer reachable: a hosted computer runs with it on and every other option off, and joins through the link the option shows on the computer setting it up, or with the credential when the person chose one.",
})
export type NetworkOptionHosted = typeof NetworkOptionHostedSchema.Type

export const PluginNetworkOptionSchema = Schema.Struct({
  module: Schema.String.check(Schema.isPattern(/^dist\/[a-z0-9-]+\.mjs$/u)),
  label: Text,
  summary: Text,
  onByDefault: Schema.Boolean,
  serving: NetworkOptionServingSchema,
  nativeHelpers: Schema.optional(
    Schema.Array(NetworkOptionHelperIdSchema).check(
      Schema.isMinLength(1),
      Schema.makeFilter(uniqueBy((id: string) => id, "native helper")),
    ),
  ),
  settings: Schema.Array(NetworkOptionSettingSchema).check(
    Schema.isMaxLength(NETWORK_OPTION_SETTINGS_MAXIMUM),
    Schema.makeFilter(
      uniqueBy((setting: NetworkOptionSetting) => setting.key, "setting key"),
    ),
  ),
  actions: Schema.optional(
    Schema.Array(NetworkOptionActionSchema).check(
      Schema.isMaxLength(NETWORK_OPTION_ACTIONS_MAXIMUM),
      Schema.makeFilter(
        uniqueBy((action: NetworkOptionAction) => action.id, "action id"),
      ),
    ),
  ),
  managedLimit: Schema.optional(NetworkOptionManagedLimitSchema),
  hosted: Schema.optional(NetworkOptionHostedSchema),
})
  .check(
    Schema.makeFilter((option) =>
      option.serving === "forward" && option.nativeHelpers === undefined
        ? "A network option that forwards names the native helper that does it."
        : undefined,
    ),
  )
  .annotate({
    description:
      "A network option a plugin supplies: a way this computer is reached, on or off per computer. Its id is the plugin's id.",
  })
export type PluginNetworkOption = typeof PluginNetworkOptionSchema.Type

export const NetworkOptionStateSchema = Schema.Literals([
  "off",
  "starting",
  "needs_you",
  "ready",
  "failed",
])
export type NetworkOptionState = typeof NetworkOptionStateSchema.Type

export const NetworkOptionAddressViewSchema = Schema.Struct({
  url: Schema.String,
  label: Text,
  encrypted: Schema.Boolean,
  certificateSha256: Schema.NullOr(Sha256Hex),
})
export type NetworkOptionAddressView =
  typeof NetworkOptionAddressViewSchema.Type

export const NetworkOptionSettingViewSchema = Schema.Struct({
  ...networkOptionSettingFields,
  value: NetworkOptionSettingValueSchema,
})
export type NetworkOptionSettingView =
  typeof NetworkOptionSettingViewSchema.Type

export const NetworkOptionViewSchema = Schema.Struct({
  optionId: NetworkOptionIdSchema,
  label: Text,
  summary: Text,
  on: Schema.Boolean,
  locked: Schema.NullOr(Text).annotate({
    description:
      "Why a managed policy keeps this option off, or null when nothing does.",
  }),
  state: NetworkOptionStateSchema,
  message: Schema.NullOr(Text),
  link: Schema.NullOr(Schema.String).annotate({
    description:
      "A page the person opens to finish what the option needs from them.",
  }),
  renewBy: Schema.NullOr(GatewayNonEmptyStringSchema),
  addresses: Schema.Array(NetworkOptionAddressViewSchema),
  settings: Schema.Array(NetworkOptionSettingViewSchema),
  actions: Schema.Array(NetworkOptionActionSchema),
})
export type NetworkOptionView = typeof NetworkOptionViewSchema.Type

export const NetworkOptionsViewSchema = Schema.Struct({
  computer: Schema.Struct({
    computerId: GatewayNonEmptyStringSchema,
    name: Text,
  }),
  options: Schema.Array(NetworkOptionViewSchema),
}).annotate({
  description:
    "The ways one computer is reached, one row per network option, each on or off for that computer.",
})
export type NetworkOptionsView = typeof NetworkOptionsViewSchema.Type

export const NetworkOptionChangeSchema = Schema.Struct({
  on: Schema.optional(Schema.Boolean),
  settings: Schema.optional(
    Schema.Record(
      NetworkOptionSettingKeySchema,
      NetworkOptionSettingValueSchema,
    ),
  ),
  action: Schema.optional(NetworkOptionActionSchema.fields.id),
}).annotate({
  description:
    "Turn the option on or off, change some of its settings, or run one of its actions.",
})
export type NetworkOptionChange = typeof NetworkOptionChangeSchema.Type

export const NetworkOptionsChangedEventSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
})

export const NetworkOptionsOverrideSchema = Schema.Record(
  NetworkOptionIdSchema,
  Schema.Struct({
    on: Schema.optional(Schema.Boolean),
    settings: Schema.optional(
      Schema.Record(
        NetworkOptionSettingKeySchema,
        NetworkOptionSettingValueSchema,
      ),
    ),
  }),
).annotate({
  description: `What ${NETWORK_OPTIONS_ENV} sets at each start: per option id, whether it is on and some of its settings.`,
})
export type NetworkOptionsOverride = typeof NetworkOptionsOverrideSchema.Type

export const NetworkOptionsPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(NETWORK_OPTIONS_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  optionId: Schema.NullOr(NetworkOptionIdSchema),
  change: Schema.NullOr(
    NetworkOptionChangeSchema.annotate(KEPT_EXACT_CONTRACT_BODY),
  ),
})
export type NetworkOptionsPeerRequest =
  typeof NetworkOptionsPeerRequestSchema.Type

export const NetworkOptionsPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("answered"),
    view: NetworkOptionsViewSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type NetworkOptionsPeerReply = typeof NetworkOptionsPeerReplySchema.Type
