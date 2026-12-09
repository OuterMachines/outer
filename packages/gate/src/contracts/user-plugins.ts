import { Schema } from "effect"
import {
  GatewayJsonObjectSchema,
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import {
  PluginAccountFieldKeySchema,
  PluginAccountFieldFormatSchema,
  PluginAccountKindTypeSchema,
} from "@outer/gate/contracts/account-settings"
import { GatewayProviderAuthStepSchema } from "@outer/gate/contracts/users-auth"

export const PluginSetupStepSchema = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(600)),
  link: Schema.optional(
    Schema.Struct({
      label: GatewayNonEmptyStringSchema,
      url: Schema.optional(GatewayNonEmptyStringSchema),
      plugin: Schema.optional(GatewayNonEmptyStringSchema),
    }).annotate({
      description:
        "Where the step happens: a page to open in the browser (url), or another plugin's page in Outer (plugin, by id).",
    }),
  ),
}).annotate({
  identifier: "PluginSetupStep",
  description: "One numbered step of a plugin's setup, with an optional link.",
})

export const UserPluginSetupSchema = Schema.Struct({
  label: GatewayNonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  state: Schema.Literals(["needed", "ready"]),
  spaceFields: Schema.Array(GatewayNonEmptyStringSchema).annotate({
    description:
      "The keys of the settings form's fields you fill in for a Space to finish setup there, such as an app's tokens. They are saved for that Space.",
  }),
  auto: Schema.Boolean.annotate({
    description:
      "Whether installing the plugin starts its setup at once. false for a plugin set up for one Space at a time, such as Slack, whose setup starts from that Space.",
  }),
  spaceAvatar: Schema.Boolean.annotate({
    description:
      "Whether setting the plugin up for a Space uses that Space's avatar, such as the picture you upload for a Slack app made for it.",
  }),
  account: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "The kind of account this setup adds, by its id: setup is the plugin page's own Add account for that kind, and it is ready once you have one. null for a setup the plugin runs itself.",
  }),
  steps: Schema.optional(Schema.Array(PluginSetupStepSchema)).annotate({
    description: "The setup's steps, in order, when the plugin gives them.",
  }),
}).annotate({
  identifier: "UserPluginSetup",
  description:
    "What the plugin asks of you after it is installed, such as signing in to an account, and whether that is done. needed means the plugin is installed but cannot work for you until setup finishes; starting setup again is the retry.",
})

export const UserPluginAccountKindSchema = Schema.Struct({
  kindId: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
  description: Schema.String,
  type: PluginAccountKindTypeSchema,
  instructions: Schema.NullOr(Schema.String).annotate({
    description:
      "What to do to get the secret or finish the sign-in; text in backticks is code.",
  }),
  command: Schema.NullOr(Schema.String).annotate({
    description:
      "A command that prints the secret, shown with a copy button; Outer never runs it.",
  }),
  fields: Schema.Array(
    Schema.Struct({
      key: PluginAccountFieldKeySchema,
      label: GatewayNonEmptyStringSchema,
      placeholder: Schema.NullOr(Schema.String),
      description: Schema.NullOr(Schema.String),
      format: Schema.NullOr(PluginAccountFieldFormatSchema),
    }),
  ).annotate({
    description:
      "Plain text fields the form asks for beside the pasted secret, each required; empty for most kinds.",
  }),
  commitIdentity: Schema.optional(Schema.Boolean).annotate({
    description:
      "true for a kind that is only a name and email for commits: the form asks for its fields and no secret, and sends the secret as name <email>.",
  }),
  family: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The family of accounts the kind adds to, such as google or commit-identity.",
  }),
  owner: Schema.optional(
    Schema.Struct({
      pluginId: GatewayNonEmptyStringSchema,
      displayName: Schema.String,
    }),
  ).annotate({
    description:
      "The plugin that declares the kind and runs its check or sign-in, when it is not this plugin, such as Google for Gmail.",
  }),
}).annotate({
  identifier: "UserPluginAccountKind",
  description:
    "One kind of account the plugin takes, with its form: api_key and token kinds take a pasted secret, oauth and device_code kinds a sign-in on the provider's page.",
})

export const UserPluginAccountSchema = Schema.Struct({
  accountId: GatewayNonEmptyStringSchema,
  identity: GatewayNonEmptyStringSchema.annotate({
    description:
      "Whose account it is, as the plugin's check named it, such as a GitHub login.",
  }),
  label: GatewayNonEmptyStringSchema,
  kindId: GatewayNonEmptyStringSchema,
  added: GatewayNonEmptyStringSchema.annotate({
    description: "The kind of account it is, by its kind's label.",
  }),
  default: Schema.Boolean,
  family: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "The account's family, such as google: every plugin that uses the family sees it, and default means it is your default of the family.",
  }),
  state: Schema.Literals(["connected", "problem"]),
  problem: Schema.NullOr(Schema.String),
  repair: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "What fixes an account with a problem, such as Paste a new token or Sign in again; null when connected.",
  }),
  covers: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "What the account covers, from the plugin's covers; null when the plugin says nothing about it.",
  }),
  egressOnly: Schema.Boolean.annotate({
    description:
      "Whether only Outer's model egress reads the account's secret: every plugin, the proxy and the sandbox are refused it.",
  }),
  keptOn: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "The name of your other computer that keeps this sign-in, refreshes it and lends this one short-lived access; null when this computer keeps it.",
  }),
  usedBy: Schema.Array(
    Schema.Struct({ agent: GatewayNonEmptyStringSchema, name: Schema.String }),
  ).annotate({
    description:
      "For a model login, the agents that chose this account on their pages, so removing it can say which of them need another.",
  }),
  lastLogin: Schema.Boolean.annotate({
    description:
      "true for a model login that is your only account for its provider: removing it leaves the agents that use the provider with none.",
  }),
  usedIn: Schema.Array(
    Schema.Struct({
      space: GatewayNonEmptyStringSchema,
      name: Schema.String,
      chosen: Schema.Boolean.annotate({
        description:
          "true when the Space's settings chose this account; false when it uses it as your default.",
      }),
    }),
  ).annotate({
    description:
      "The Spaces you own whose Tasks use this account, by slug and name, so removing it can say what stops working there.",
  }),
}).annotate({ identifier: "UserPluginAccount" })

export const UserPluginAccountsSchema = Schema.Struct({
  kinds: Schema.Array(UserPluginAccountKindSchema),
  accounts: Schema.Array(UserPluginAccountSchema),
}).annotate({
  identifier: "UserPluginAccounts",
  description:
    "The plugin's accounts of yours, the default first, and the kinds of account it takes, each with its own form.",
})
export type UserPluginAccounts = Schema.Schema.Type<
  typeof UserPluginAccountsSchema
>

const PluginAccountSecretSchema = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(16_384),
).annotate({
  description:
    "The pasted API key or token. It is checked by the plugin and kept in the Passwords vault, never returned.",
})

const PluginAccountFieldValuesSchema = Schema.Record(
  PluginAccountFieldKeySchema,
  Schema.String.check(Schema.isMaxLength(1024)),
).annotate({
  description:
    "The values of the kind's fields, by key. A kind with fields needs each of them filled in.",
})

export const UserPluginAccountsChangeInputSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("add"),
    kindId: GatewayNonEmptyStringSchema,
    secret: PluginAccountSecretSchema,
    fields: Schema.optional(PluginAccountFieldValuesSchema),
  }),
  Schema.Struct({
    action: Schema.Literal("replace"),
    accountId: GatewayNonEmptyStringSchema,
    secret: PluginAccountSecretSchema,
    fields: Schema.optional(PluginAccountFieldValuesSchema),
  }),
  Schema.Struct({
    action: Schema.Literal("sign_in"),
    kindId: GatewayNonEmptyStringSchema,
    accountId: Schema.optional(
      GatewayNonEmptyStringSchema.annotate({
        description:
          "An account of yours to sign in to again; left out, the sign-in adds an account.",
      }),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("sign_in_continue"),
    loginId: GatewayNonEmptyStringSchema,
    value: Schema.optional(
      Schema.String.annotate({
        description:
          "The answer to the sign-in's prompt or choice; left out, the change waits up to 20 seconds for the sign-in's next step.",
      }),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("sign_in_cancel"),
    loginId: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    action: Schema.Literals(["make_default", "remove"]),
    accountId: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("rename"),
    accountId: GatewayNonEmptyStringSchema,
    label: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    action: Schema.Literal("choose_for_space"),
    space: GatewayNonEmptyStringSchema,
    accountId: Schema.NullOr(GatewayNonEmptyStringSchema),
  }),
]).annotate({
  identifier: "UserPluginAccountsChangeInput",
  description:
    "Add an account of one of the plugin's kinds, by its pasted secret or by a sign-in on the provider's page; replace the secret of one, sign in to one again, make one the default, rename or remove one; or choose the account a Space you own uses, written to the plugin's line of its space.json by the account's login. null leaves it unset: a Space of yours alone then uses your default, and a shared Space uses none. A member of a shared Space is refused; only its owner chooses.",
})
export type UserPluginAccountsChangeInput = Schema.Schema.Type<
  typeof UserPluginAccountsChangeInputSchema
>

export const UserPluginAccountSignInSchema = Schema.Struct({
  kindId: GatewayNonEmptyStringSchema,
  step: GatewayProviderAuthStepSchema,
}).annotate({
  identifier: "UserPluginAccountSignIn",
  description:
    "Where a sign-in stands: a page to open or a code to approve there, a question to answer, or its end. The account is added once it reaches success.",
})

export const UserPluginAccountsChangeResultSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  accounts: UserPluginAccountsSchema,
  signIn: Schema.NullOr(UserPluginAccountSignInSchema).annotate({
    description:
      "The sign-in the change started, answered or waited on; null for every other change.",
  }),
  accountId: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "The account a pasted secret or a finished sign-in added or kept: a new account, or the one of yours already holding that login. null for every other change and while a sign-in has not finished.",
  }),
}).annotate({ identifier: "UserPluginAccountsChangeResult" })
export type UserPluginAccountsChangeResult = Schema.Schema.Type<
  typeof UserPluginAccountsChangeResultSchema
>

export const SpacePluginAccountChoiceSchema = Schema.Struct({
  accountId: GatewayNonEmptyStringSchema,
  identity: GatewayNonEmptyStringSchema,
  label: GatewayNonEmptyStringSchema,
  default: Schema.Boolean,
}).annotate({ identifier: "SpacePluginAccountChoice" })

export const SpacePluginAccountSchema = Schema.Struct({
  allow: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        label: GatewayNonEmptyStringSchema,
        kindId: GatewayNonEmptyStringSchema,
        accountId: Schema.NullOr(GatewayNonEmptyStringSchema),
        scopes: Schema.Array(GatewayNonEmptyStringSchema),
      }),
    ),
  ).annotate({
    description:
      "When the account the Space uses lacks scopes this plugin needs: the button's label, such as Allow Gmail for you@example.com, the kind whose sign-in asks for them, the account (for the owner only) and the scopes. Its press is sign_in with that kind and account on this plugin, which asks for these scopes alone and updates the same account. null when nothing is missing.",
  }),
  login: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "The account the Space's rules name for the plugin, by its login; null when none is named.",
  }),
  using: Schema.NullOr(
    Schema.Struct({
      accountId: Schema.NullOr(GatewayNonEmptyStringSchema),
      identity: GatewayNonEmptyStringSchema,
      label: GatewayNonEmptyStringSchema,
    }),
  ).annotate({
    description:
      "The owner's account the Space's Tasks use, everyone's alike; its accountId only for the owner. null when none is.",
  }),
  reason: Schema.NullOr(Schema.String).annotate({
    description:
      "Why the Space's Tasks use no working account, naming who must choose one; null when they use one.",
  }),
  choices: Schema.Array(SpacePluginAccountChoiceSchema).annotate({
    description:
      "The owner's accounts of the plugin to choose from; empty for anyone else.",
  }),
}).annotate({ identifier: "SpacePluginAccount" })

export const SpacePluginSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  displayName: Schema.String,
  description: Schema.NullOr(Schema.String),
  settingsForm: Schema.NullOr(GatewayRecordSchema),
  settings: Schema.NullOr(GatewayRecordSchema),
  account: Schema.NullOr(SpacePluginAccountSchema),
}).annotate({ identifier: "SpacePlugin" })

export const SpacePluginPlaceSchema = Schema.Struct({
  placeId: GatewayNonEmptyStringSchema,
  name: Schema.String,
}).annotate({ identifier: "SpacePluginPlace" })

export const SpacePluginsSchema = Schema.Struct({
  space: GatewayNonEmptyStringSchema,
  owner: GatewayNonEmptyStringSchema.annotate({
    description: "The Space owner's name.",
  }),
  canChange: Schema.Boolean.annotate({
    description:
      "Whether you may change these settings: only the Space's owner may.",
  }),
  shared: Schema.Boolean,
  plugins: Schema.Array(SpacePluginSchema),
  places: Schema.Array(SpacePluginPlaceSchema).annotate({
    description:
      "The places attached to the Space, which a plugin setting that names places offers: each by the name its Tasks call it (placeId), which the setting holds, and the name a person reads, with its computer when another computer has a place of the same id.",
  }),
  placesUnread: Schema.optional(GatewayNonEmptyStringSchema).annotate({
    description:
      "Why the Space's places could not be read, when they could not: places is then empty, and a setting that names places keeps what it holds.",
  }),
}).annotate({
  identifier: "SpacePlugins",
  description:
    "The plugins on in a Space that have something to set for it, an account or settings, with the values its space.json holds. Every Task in the Space uses these, a member's too; only the owner changes them.",
})
export type SpacePlugins = Schema.Schema.Type<typeof SpacePluginsSchema>

export const UserPluginSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  displayName: Schema.String,
  description: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  settingsTarget: Schema.NullOr(GatewayRecordSchema),
  settingsForm: Schema.NullOr(GatewayRecordSchema),
  settings: Schema.NullOr(GatewayRecordSchema),
  actions: Schema.Array(GatewayRecordSchema),
  setup: Schema.NullOr(UserPluginSetupSchema),
  accounts: Schema.NullOr(UserPluginAccountsSchema),
  linkAction: Schema.NullOr(GatewayNonEmptyStringSchema).annotate({
    description:
      "The plugin's action that links an account of yours, such as your own Slack account, by the pairing code the plugin sent it. Pair with it at the plugin's pair route, its input carrying pairCode. null when the plugin links no account.",
  }),
})

export const UserPluginsResultSchema = Schema.Struct({
  personId: GatewayNonEmptyStringSchema,
  plugins: Schema.Array(UserPluginSchema),
})

export type UserPlugin = Schema.Schema.Type<typeof UserPluginSchema>
export type UserPluginsResult = Schema.Schema.Type<
  typeof UserPluginsResultSchema
>

export const UserPluginPairInputSchema = Schema.Struct({
  actionId: GatewayNonEmptyStringSchema,
  input: Schema.optional(GatewayJsonObjectSchema),
})

export const UserPluginPairResultSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  setting: GatewayNonEmptyStringSchema,
  linked: Schema.Array(Schema.String),
})

export type UserPluginPairInput = Schema.Schema.Type<
  typeof UserPluginPairInputSchema
>
export type UserPluginPairResult = Schema.Schema.Type<
  typeof UserPluginPairResultSchema
>

export const UserPluginSetupStartInputSchema = Schema.Struct({
  space: Schema.optional(
    GatewayNonEmptyStringSchema.annotate({
      description:
        "A Space you own, by id or slug, to set the plugin up for, such as the Space a Slack app is made for. The plugin must be turned on there.",
    }),
  ),
  signIn: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true starts only the sign-in that one of the plugin's MCP servers needs in that Space, such as Slack's; open is then null when none needs one.",
    }),
  ),
})

export type UserPluginSetupStartInput = Schema.Schema.Type<
  typeof UserPluginSetupStartInputSchema
>

export const UserPluginSetupStartResultSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  setup: UserPluginSetupSchema,
  open: Schema.NullOr(Schema.String).annotate({
    description:
      "A page to open for you to finish setup, such as an account's sign-in page. Setup finishes when that page sends you back to the Gateway. null when setup finished at once.",
  }),
})

export type UserPluginSetup = Schema.Schema.Type<typeof UserPluginSetupSchema>
export type UserPluginSetupStartResult = Schema.Schema.Type<
  typeof UserPluginSetupStartResultSchema
>

export const UserPluginSettingsInputSchema = Schema.Struct({
  space: Schema.optional(
    GatewayNonEmptyStringSchema.annotate({
      description:
        "A Space you own, by id or slug, to keep these settings for that Space instead of for your account. The plugin must be turned on there.",
    }),
  ),
  settings: GatewayJsonObjectSchema.annotate({
    description:
      "Values by the key of a field in the plugin's settings form. A field the form marks sensitive, such as an API key, is held as a secret in your account and the plugin's settings name it; an empty string clears it. A key left out keeps its value.",
  }),
})

export const UserPluginSettingsResultSchema = Schema.Struct({
  pluginId: GatewayNonEmptyStringSchema,
  settings: GatewayRecordSchema,
})

export type UserPluginSettingsInput = Schema.Schema.Type<
  typeof UserPluginSettingsInputSchema
>
export type UserPluginSettingsResult = Schema.Schema.Type<
  typeof UserPluginSettingsResultSchema
>
