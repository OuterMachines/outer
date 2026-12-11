import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { EffortModelRouteRefSchema } from "@outer/gate/contracts/effort"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ComputerSystemSchema } from "@outer/gate/contracts/computer-identity"
import { ContextMemberSchema } from "@outer/gate/contracts/context-identity"
import {
  UserBudgetPolicySchema,
  UserBudgetThresholdPolicySchema,
} from "@outer/gate/contracts/user-budget"
import { Effect, Schema } from "effect"
import { TaskTriggerTimeZoneSchema } from "@outer/gate/contracts/task-trigger"
import {
  AccountPluginSettingSchema,
  PluginFolderSettingSchema,
  PluginMarketplaceSettingSchema,
} from "@outer/gate/contracts/plugin-folders"

export const ACCOUNT_SETTINGS_PATH = "settings.json" as const
export const ACCOUNT_MCP_SERVERS_PATH = "mcp.json" as const
export const ACCOUNT_COMPUTERS_PATH = "computers.json" as const
export const ACCOUNT_GROUPS_PATH = "groups.json" as const
export const ACCOUNT_SPACES_PATH = "spaces.json" as const
export const ACCOUNT_FOLDERS_PATH = "folders.json" as const
export const ACCOUNT_COPY_DIRECTORY = ".outer/account" as const

export const ACCOUNT_AUTHORITY_PATHS = [
  ACCOUNT_COMPUTERS_PATH,
  ACCOUNT_GROUPS_PATH,
  ACCOUNT_SPACES_PATH,
  ACCOUNT_FOLDERS_PATH,
] as const
export type AccountAuthorityPath = (typeof ACCOUNT_AUTHORITY_PATHS)[number]

export function isAccountAuthorityPath(
  path: string,
): path is AccountAuthorityPath {
  return ACCOUNT_AUTHORITY_PATHS.some((candidate) => candidate === path)
}

const Text = GatewayNonEmptyStringSchema

export const SecretNameSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
).annotate({
  description:
    "The name a token is saved under in the Passwords vault. Letters, digits, dots, dashes and underscores.",
})
export type SecretName = Schema.Schema.Type<typeof SecretNameSchema>

export const SecretRefSchema = Schema.Struct({
  secret: SecretNameSchema,
}).annotate({
  identifier: "SecretRef",
  description:
    "A token a settings file names, saved under that name in the Passwords vault of the Space or of the person's keychain. The file never holds the token itself.",
})
export type SecretRef = Schema.Schema.Type<typeof SecretRefSchema>

export function isSecretRef(value: unknown): value is SecretRef {
  return Schema.is(SecretRefSchema)(value)
}

export const AccountNotificationSurfaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("main") }),
  Schema.Struct({
    kind: Schema.Literal("paired_weak_client"),
    surfaceRef: Text,
    pairingRef: Text,
  }),
]).annotate({
  description:
    "Where a notification reaches the person: Main or one of their paired devices.",
})
export type AccountNotificationSurface = Schema.Schema.Type<
  typeof AccountNotificationSurfaceSchema
>

export const AccountNotificationFamilySchema = Schema.Struct({
  surfaces: Schema.optional(
    Schema.Array(AccountNotificationSurfaceSchema).check(Schema.isMinLength(1)),
  ),
  watch: Schema.optional(Schema.Boolean),
  muted: Schema.optional(Schema.Boolean),
}).annotate({
  description:
    "How one kind of request reaches the person: the surfaces in order (Main when absent), whether to watch, and whether it is muted.",
})
export type AccountNotificationFamily = Schema.Schema.Type<
  typeof AccountNotificationFamilySchema
>

export const AccountNotificationsSchema = Schema.Struct({
  interaction: Schema.optional(AccountNotificationFamilySchema),
  approval: Schema.optional(AccountNotificationFamilySchema),
  question: Schema.optional(AccountNotificationFamilySchema),
})
export type AccountNotifications = Schema.Schema.Type<
  typeof AccountNotificationsSchema
>

const sentinelLimits = new Set([1_000_000_000, Number.MAX_SAFE_INTEGER])

export const AccountBudgetSchema = Schema.Struct({
  policy: Schema.optional(
    UserBudgetPolicySchema.check(
      Schema.makeFilter((policy) =>
        policy.state === "capped" && sentinelLimits.has(policy.limit)
          ? 'A budget with no cap is written as {"state": "uncapped"}, not as a very large limit.'
          : undefined,
      ),
    ),
  ),
  threshold: Schema.optional(UserBudgetThresholdPolicySchema),
}).annotate({
  description:
    "One daily budget: its cap (or uncapped) and the usage levels at which the person is told. A missing part keeps the default.",
})
export type AccountBudget = Schema.Schema.Type<typeof AccountBudgetSchema>

const RetiredAccountBudgetSchema = Schema.optional(
  AccountBudgetSchema,
).annotate({
  description:
    "A budget an older build still writes; no meter spends against it, so it is kept as written and does nothing.",
})

export const AccountBudgetsSchema = Schema.Struct({
  "billing.usd_micros": Schema.optional(AccountBudgetSchema),
  "vm.seconds": Schema.optional(AccountBudgetSchema),
  "model.tokens": RetiredAccountBudgetSchema,
  "runtime.kernel_turns": RetiredAccountBudgetSchema,
}).annotate({
  description:
    "The person's daily budgets by meter: spend in micro-dollars (model calls and VM time alike) and seconds of VM time. A model call made once the day's spend is used up is refused, and a VM Attempt that exhausts its person's VM time or spend is stopped.",
})
export type AccountBudgets = Schema.Schema.Type<typeof AccountBudgetsSchema>

export const AccountAgentIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u),
).annotate({
  description:
    "An agent's id: lowercase letters, digits, dashes and underscores.",
})
export type AccountAgentId = Schema.Schema.Type<typeof AccountAgentIdSchema>

export const AccountAgentHarnessSchema = Schema.Struct({
  processorId: Text,
  accounts: Schema.optional(Schema.Record(Text, Schema.NullOr(Text))),
  use: Schema.optional(Text),
  options: Schema.optional(Schema.Record(Text, Schema.Boolean)),
}).annotate({
  description:
    "One harness in an agent, and the signed-in account it uses by account family. With no line for a family, the harness uses the default account of that family's plugin, or else the account added first; null means the harness signs in with no account of that family. `use` names the sign-in provider the harness runs on when it takes several, such as ChatGPT or an OpenAI API key. `options` sets the settings the harness declares for its entry, by id, true for on and false for off; an option left out takes the harness's default, and an option it does not declare is refused.",
})
export type AccountAgentHarness = Schema.Schema.Type<
  typeof AccountAgentHarnessSchema
>

export const AccountAgentDictationSchema = Schema.Struct({
  service: Schema.optional(Schema.NullOr(Text)),
  model: Schema.optional(Text),
}).annotate({
  description:
    "The agent's dictation: the dictation service (null for none, absent for the first available) and the transcription model.",
})
export type AccountAgentDictation = Schema.Schema.Type<
  typeof AccountAgentDictationSchema
>

export const AccountAgentImagesSchema = Schema.Struct({
  service: Schema.optional(Schema.NullOr(Text)),
  model: Schema.optional(Text),
}).annotate({
  description:
    "The agent's images: the image service its Tasks make and edit images with (null for none, absent for the first available) and the image model.",
})
export type AccountAgentImages = Schema.Schema.Type<
  typeof AccountAgentImagesSchema
>

export const AccountAgentClassifierSchema = Schema.Struct({
  service: Schema.optional(Schema.NullOr(Text)),
  model: Schema.optional(Text),
}).annotate({
  description:
    "The agent's default classifier: the classifier service plugins use for scoring and routing (null for none, absent for the first available) and the classifier model. Individual plugins may override it in their Space settings.",
})
export type AccountAgentClassifier = Schema.Schema.Type<
  typeof AccountAgentClassifierSchema
>

export const AccountAgentSchema = Schema.Struct({
  name: Text,
  color: Schema.optional(Text),
  harnesses: Schema.Array(AccountAgentHarnessSchema).check(
    Schema.makeFilter((harnesses) =>
      new Set(harnesses.map((harness) => harness.processorId)).size ===
      harnesses.length
        ? undefined
        : "An agent may name each harness only once.",
    ),
  ),
  models: Schema.optional(Schema.Array(EffortModelRouteRefSchema)),
  default: Schema.optional(ExecutionSelectionTupleSchema),
  permission: Schema.optional(ExecutionSelectionTupleSchema),
  permissionReviewer: Schema.optional(Text),
  voice: Schema.optional(ExecutionSelectionTupleSchema),
  speakingVoice: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  ).annotate({
    description:
      "The voice the agent speaks in on calls, by the voiceId its voice model lists. Absent, or a voice the voice model does not list, and the call speaks in that model's default voice.",
  }),
  dictation: Schema.optional(AccountAgentDictationSchema),
  images: Schema.optional(AccountAgentImagesSchema),
  classifier: Schema.optional(AccountAgentClassifierSchema),
}).annotate({
  description:
    "An agent the person made: a name, an accent colour, its harnesses with the account each signs in with, the models it offers (all of its harnesses' models when absent), its default harness, model, thinking level and speed, the model and reviewer plugin that answer approvals for the person, its voice model and the voice it speaks in, its dictation and its images. A Space uses one agent, and its executions follow the agent.",
})
export type AccountAgent = Schema.Schema.Type<typeof AccountAgentSchema>

export const AccountAgentsSchema = Schema.Record(
  AccountAgentIdSchema,
  AccountAgentSchema,
).annotate({
  description:
    "The person's agents by id. Each Space uses one agent, and a Task that names an agent signs in with that agent's accounts.",
})
export type AccountAgents = Schema.Schema.Type<typeof AccountAgentsSchema>

export const AccountSettingsSchema = Schema.Struct({
  pluginFolders: Schema.optional(Schema.Array(PluginFolderSettingSchema)),
  marketplaces: Schema.optional(Schema.Array(PluginMarketplaceSettingSchema)),
  plugins: Schema.optional(
    Schema.Record(Text, AccountPluginSettingSchema),
  ).annotate({
    description:
      "The person's own settings of the plugins installed on this Outer, by plugin id. Installing is recorded elsewhere, so a plugin with no entry here is still installed.",
  }),
  $schema: Schema.optional(Schema.String),
  defaults: Schema.optional(ExecutionSelectionTupleSchema),
  agents: Schema.optional(AccountAgentsSchema),
  notifications: Schema.optional(AccountNotificationsSchema),
  budgets: Schema.optional(AccountBudgetsSchema),
  timeZone: Schema.optional(
    TaskTriggerTimeZoneSchema.annotate({
      description:
        "The person's time zone, an IANA name such as America/Los_Angeles. Their daily budgets start a new day at midnight in it, on every one of their computers; without it the day starts at midnight UTC. The app sets it to the time zone it runs in when the person finishes setup.",
    }),
  ),
}).annotate({
  identifier: "AccountSettings",
  description:
    "The person's settings, settings.json in their account Space: the default harness, model, thinking level and speed for Tasks whose Space names none, the agents they made, how requests reach them, their daily budgets and the time zone their days follow.",
})
export type AccountSettings = Schema.Schema.Type<typeof AccountSettingsSchema>

export const McpServerIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u),
).annotate({
  description:
    "An MCP server's name: lowercase letters, digits, dashes and underscores.",
})

const EnvKeySchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u),
)

const ApiHostSchema = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u,
  ),
)

export const McpStdioServerSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal("stdio")),
  name: Schema.optional(Text),
  command: Text,
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(
    Schema.Record(EnvKeySchema, Schema.Union([Schema.String, SecretRefSchema])),
  ),
  apiHosts: Schema.optional(
    Schema.Array(ApiHostSchema).check(Schema.isMaxLength(32)),
  ).annotate({
    description:
      "The hosts the server's secrets are sent to. The server sees each secret in env only as a placeholder, which the place's proxy swaps for the secret in a request header to one of these hosts over https, and refuses on any other.",
  }),
}).annotate({
  description:
    "A local MCP server started as a process in the Task's place. A variable whose value is secret names a secret in custody and reaches the server as a placeholder, swapped only on its way to the server's apiHosts.",
})

const PluginAccountKindIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u),
)

export const PluginAccountFamilySchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_.-]{0,63}$/u),
).annotate({
  description:
    "The family an account belongs to, such as google, github, openai, anthropic or commit-identity: a person's accounts are grouped by it, every plugin that uses the family sees them whatever plugin added them, a person has one default in each family, and a Space chooses one in each.",
})

export const PluginAccountScopeSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)

export const PluginAccountKindTypeSchema = Schema.Literals([
  "api_key",
  "token",
  "oauth",
  "device_code",
]).annotate({
  description:
    "How a person adds an account of the kind: api_key and token paste a secret into a field; oauth opens the provider's sign-in page; device_code shows a code to approve on the provider's page.",
})
export type PluginAccountKindType = Schema.Schema.Type<
  typeof PluginAccountKindTypeSchema
>

export const PluginAccountFieldKeySchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-zA-Z0-9]{0,31}$/u),
)

export const PluginAccountFieldFormatSchema = Schema.Literals([
  "phone",
]).annotate({
  description:
    "What the field holds, when the form checks it: phone is a phone number, which the form formats as the person types, accepts only once it is a valid number, and gives the plugin's check in E.164, such as +14155550123.",
})
export type PluginAccountFieldFormat = Schema.Schema.Type<
  typeof PluginAccountFieldFormatSchema
>

export const PluginAccountFieldSchema = Schema.Struct({
  key: PluginAccountFieldKeySchema,
  label: Text,
  placeholder: Schema.optional(Text),
  description: Schema.optional(Text),
  format: Schema.optional(PluginAccountFieldFormatSchema),
}).annotate({
  identifier: "PluginAccountField",
  description:
    "A plain text field the form asks for beside the secret, such as the phone number the account texts from. It is not secret: the plugin's check reads it and may name the account by it, and Outer keeps nothing of it but what the check returns.",
})
export type PluginAccountField = Schema.Schema.Type<
  typeof PluginAccountFieldSchema
>

export const COMMIT_IDENTITY_FIELDS = ["name", "email"] as const

export const PluginAccountKindSchema = Schema.Struct({
  id: PluginAccountKindIdSchema.annotate({
    description:
      "The kind's id, unique across plugins, which a harness or the Gateway names it by, such as github or openai-codex.",
  }),
  label: Text.annotate({
    description:
      "The kind's name, such as GitHub token: the secret field's label, or the sign-in button's.",
  }),
  description: Text,
  type: PluginAccountKindTypeSchema,
  instructions: Schema.optional(
    Text.annotate({
      description:
        "What the person does to get the secret or finish the sign-in, shown with the form. Text in backticks shows as code.",
    }),
  ),
  command: Schema.optional(
    Text.annotate({
      description:
        "A command that prints the secret, shown with a copy button beside the field, such as gh auth token --hostname github.com. Outer never runs it.",
    }),
  ),
  site: Text.annotate({
    description:
      "The host the account works on, such as github.com: the Passwords vault lists the secret under it.",
  }),
  fields: Schema.optional(
    Schema.Array(PluginAccountFieldSchema).check(Schema.isMaxLength(4)),
  ).annotate({
    description:
      "Plain text fields the form asks for beside a pasted secret, each required, and given to the plugin's check with the secret.",
  }),
  refreshable: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true for a sign-in whose access expires: the Gateway refreshes it on this computer with the plugin's own refresh.",
    }),
  ),
  egressOnly: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true for a secret only Outer's model egress may read: the account store refuses it to plugin hosts, plugin APIs, the proxy and the sandbox.",
    }),
  ),
  providerId: Schema.optional(
    Text.annotate({
      description:
        "For a model login, the credential provider id that harnesses and model routes look the account up by, such as claude-code or openai-codex. A kind that names one is a model login: egress-only, kept on the computer it was added on and lent to the person's other computers when it refreshes.",
    }),
  ),
  family: PluginAccountFamilySchema.annotate({
    description:
      "The family the kind's accounts belong to, such as google, github or commit-identity. Every plugin that uses the family sees the accounts, a person has one default in it, and a Space chooses one in it. For a model login it is the family an agent chooses one account in, such as anthropic for both the Claude Code token and the Anthropic API key.",
  }),
  familyName: Schema.optional(
    Text.annotate({
      description:
        "How the family is named to a person, such as Google in Google accounts or Name and email for commits; the plugin's own name when left out.",
    }),
  ),
  oauthClient: Schema.optional(
    Schema.Struct({
      clientIdSetting: Text,
      clientSecretSetting: Text,
    }).annotate({
      description:
        "The keys of the plugin's own settings, kept for the person's account, that hold the OAuth client the kind's sign-in and refresh use, for a provider where each person brings a client of their own. Outer reads them, the secret from the Passwords vault, and gives them to the plugin's sign-in and refresh as client.",
    }),
  ),
  commitIdentity: Schema.optional(
    Schema.Literal(true).annotate({
      description:
        "true for a kind that is only the name and email a person's commits are made under, with no secret: the form asks for its two fields, name and email, Outer keeps them as the account and needs no check of the plugin's, and a Task's commits in a Folder of the plugin's own kind are made under the account the Space uses, when no account of a plugin for the Folder's remote site applies.",
    }),
  ),
})
  .check(
    Schema.makeFilter((kind) =>
      kind.providerId !== undefined && kind.egressOnly !== true
        ? "A model login, a kind that names a providerId, is egress-only."
        : kind.refreshable === true &&
            kind.type !== "oauth" &&
            kind.type !== "device_code"
          ? "Only a sign-in kind, oauth or device_code, is refreshable."
          : kind.command !== undefined &&
              kind.type !== "api_key" &&
              kind.type !== "token"
            ? "Only a kind whose secret is pasted, api_key or token, shows a command."
            : (kind.fields?.length ?? 0) > 0 &&
                kind.type !== "api_key" &&
                kind.type !== "token"
              ? "Only a kind whose secret is pasted, api_key or token, asks for fields."
              : new Set(kind.fields?.map((field) => field.key)).size !==
                  (kind.fields?.length ?? 0)
                ? "A kind's fields have unique keys."
                : kind.commitIdentity === true &&
                    (kind.type !== "token" ||
                      kind.fields?.map((field) => field.key).join(",") !==
                        COMMIT_IDENTITY_FIELDS.join(","))
                  ? "A commit identity kind is a token kind whose fields are name and email."
                  : undefined,
    ),
  )
  .annotate({
    identifier: "PluginAccountKind",
    description:
      "One way a plugin's accounts are added, each with its own form: a pasted API key or token, with instructions that may show a command, or a sign-in on the provider's own page. The plugin's code, enrolled as a credential operation adapter, checks a pasted secret and names the account, and signs in and refreshes a sign-in.",
  })
export type PluginAccountKind = Schema.Schema.Type<
  typeof PluginAccountKindSchema
>

export const PluginAccountUseSchema = Schema.Struct({
  family: PluginAccountFamilySchema,
  scopes: Schema.optional(
    Schema.Array(PluginAccountScopeSchema).check(Schema.isMaxLength(64)),
  ).annotate({
    description:
      "The scopes the plugin needs an account of the family to hold. A sign-in to the family asks for those of every plugin turned on that uses it, and a plugin whose Space's account lacks some is offered Allow, which asks for those alone.",
  }),
}).annotate({
  identifier: "PluginAccountUse",
  description:
    "A family of accounts another plugin owns that this plugin acts with, such as google for Gmail: it sees the person's accounts of the family, a Space chooses which one it uses, and adding one runs the owner's sign-in.",
})
export type PluginAccountUse = Schema.Schema.Type<typeof PluginAccountUseSchema>

export const PluginAccountsDeclarationSchema = Schema.Struct({
  kinds: Schema.Array(PluginAccountKindSchema)
    .check(
      Schema.makeFilter((kinds) =>
        new Set(kinds.map((kind) => kind.id)).size === kinds.length
          ? undefined
          : "A plugin's account kinds have unique ids.",
      ),
    )
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  uses: Schema.optional(
    Schema.Array(PluginAccountUseSchema).check(
      Schema.isMaxLength(8),
      Schema.makeFilter((uses) =>
        new Set(uses.map((use) => use.family)).size === uses.length
          ? undefined
          : "A plugin uses each family once.",
      ),
    ),
  ).annotate({
    description:
      "The families of accounts other plugins own that this plugin acts with. A plugin uses the families of its own kinds without saying so.",
  }),
  covers: Schema.optional(
    Schema.Struct({
      all: Text,
      without: Schema.Array(Schema.Struct({ scope: Text, says: Text })),
    }).annotate({
      description:
        "What an account's row says it covers: all when the check gave every scope listed in without, else the says of the first scope it lacks.",
    }),
  ),
  repositories: Schema.optional(
    Schema.Struct({
      host: Text,
      username: Text,
      push: Text,
      outerAuthorSetting: Schema.optional(
        Text.annotate({
          description:
            "The key of the plugin's on or off setting that says, for each Space, whether Outer is the author of the commits its Tasks make in Folders whose remote is on the host. It is on until the Space's owner turns it off; off, the author is the account's commit identity, which the committer is either way.",
        }),
      ),
    }).annotate({
      description:
        "The git host whose https repository Folders use the account a Task's Space resolves: git, the host's API and its command-line client reach them through the proxy, which adds the token in a header or Basic credential with username. A push or an API write needs a token with the push scope; without it they are refused with the covers says of that scope. A Task's commits in a Folder whose remote is on the host are made under the commit identity the account's check or sign-in gave.",
    }),
  ),
})
  .check(
    Schema.makeFilter((declaration) =>
      declaration.kinds.length === 0 && (declaration.uses ?? []).length === 0
        ? "A plugin's accounts declare kinds of its own or the families it uses."
        : undefined,
    ),
  )
  .annotate({
    identifier: "PluginAccountsDeclaration",
    description:
      "The accounts a plugin works with: the kinds of account a person adds on its page, and what an account covers.",
  })
export type PluginAccountsDeclarationInput =
  typeof PluginAccountsDeclarationSchema.Encoded
export type PluginAccountsDeclaration = Schema.Schema.Type<
  typeof PluginAccountsDeclarationSchema
>

export const PluginRemoteMcpServerSchema = Schema.Struct({
  id: McpServerIdSchema,
  name: Text,
  url: Text,
  auth: Schema.optional(
    Schema.Literal("account").annotate({
      description:
        "account: the server is signed in to with the token of the plugin's account the Task uses, added at the proxy as a bearer token.",
    }),
  ),
  oauthClient: Schema.optional(
    Schema.Struct({
      clientIdSetting: Text,
      clientSecretSetting: Text,
    }).annotate({
      description:
        "The keys of the plugin's settings that hold, for each Space, the OAuth client the server's sign-in uses, for a server that registers no client itself.",
    }),
  ),
  scopes: Schema.optional(
    Schema.Array(PluginAccountScopeSchema).check(Schema.isMaxLength(64)),
  ).annotate({
    description:
      "With auth account, the scopes the account must hold for the server to work. A server whose Space's account lacks one is not connected, so a Task is offered none of its tools, and its prompt says why.",
  }),
}).annotate({
  identifier: "PluginRemoteMcpServer",
  description:
    "A remote MCP server a plugin turns on in every Space it is on, reached over streamable HTTP and signed in to with OAuth.",
})
export type PluginRemoteMcpServer = Schema.Schema.Type<
  typeof PluginRemoteMcpServerSchema
>

export const McpServerAuthSchema = Schema.Union([
  Schema.Struct({ secret: SecretNameSchema }),
  Schema.Struct({ oauth: Schema.Literal(true) }),
]).annotate({
  description:
    "How a remote MCP server signs the person in: a bearer token saved in the Passwords vault under a name, for the server's own site, or an OAuth sign-in.",
})
export type McpServerAuth = Schema.Schema.Type<typeof McpServerAuthSchema>

export const McpHttpServerSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal("http")),
  name: Schema.optional(Text),
  url: Text,
  headers: Schema.optional(
    Schema.Record(Text, Schema.Union([Schema.String, SecretRefSchema])),
  ),
  auth: Schema.optional(McpServerAuthSchema),
}).annotate({
  description:
    "A remote MCP server reached over streamable HTTP. A header whose value is secret names a token saved in the Passwords vault for the server's own site.",
})

export const McpServerDefinitionSchema = Schema.Union([
  McpStdioServerSchema,
  McpHttpServerSchema,
]).annotate({
  identifier: "McpServerDefinition",
  description:
    "One MCP server in the shared mcpServers shape: a process (command, args, env) or a remote server (url, headers, auth).",
})
export type McpServerDefinition = Schema.Schema.Type<
  typeof McpServerDefinitionSchema
>

export function isHttpMcpServer(
  server: McpServerDefinition,
): server is Schema.Schema.Type<typeof McpHttpServerSchema> {
  return !("command" in server)
}

const SECRET_NAME_SEGMENTS = new Set([
  "key",
  "apikey",
  "token",
  "secret",
  "auth",
  "authorization",
  "password",
  "passwd",
  "cookie",
])

function looksLikeSecretName(name: string) {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2")
    .split(/[^A-Za-z0-9]+/u)
    .some((segment) => SECRET_NAME_SEGMENTS.has(segment.toLowerCase()))
}

export function mcpServerDefinitionRefusal(
  server: McpServerDefinition,
): string | undefined {
  if (!isHttpMcpServer(server)) {
    const entries = Object.entries(server.env ?? {})
    const variable = entries.find(
      ([name, value]) => typeof value === "string" && looksLikeSecretName(name),
    )?.[0]
    if (variable !== undefined)
      return `The ${variable} variable looks like a secret, and a local server's place is written in the file: name a token saved in the Passwords vault as {"secret": "<name>"} instead, with the hosts it is sent to in apiHosts.`
    const secret = entries.find(([, value]) => isSecretRef(value))?.[0]
    return secret !== undefined && (server.apiHosts ?? []).length === 0
      ? `The ${secret} variable names a secret, and the server has no apiHosts: list the hosts the secret is sent to.`
      : undefined
  }
  const literal = Object.entries(server.headers ?? {}).find(
    ([header, value]) =>
      typeof value === "string" && looksLikeSecretName(header),
  )
  return literal === undefined
    ? undefined
    : `The ${literal[0]} header looks like it carries a secret: name a token saved in the Passwords vault instead of writing it in the file.`
}

export const AccountMcpServersSchema = Schema.Struct({
  $schema: Schema.optional(Schema.String),
  mcpServers: Schema.Record(McpServerIdSchema, McpServerDefinitionSchema).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
})
  .annotate({
    identifier: "AccountMcpServers",
    description:
      "The person's MCP servers, mcp.json in their account Space, in the shared mcpServers shape. A Space turns one on with a line in its space.json.",
  })
  .check(
    Schema.makeFilter((file) => {
      for (const server of Object.values(file.mcpServers)) {
        const refusal = mcpServerDefinitionRefusal(server)
        if (refusal !== undefined) return refusal
      }
      return undefined
    }),
  )
export type AccountMcpServers = Schema.Schema.Type<
  typeof AccountMcpServersSchema
>

export const AccountComputerLineSchema = Schema.Struct({
  computerId: Text,
  name: Schema.String,
  ...ComputerSystemSchema.fields,
  addedAt: Schema.String,
  hosted: Schema.Boolean,
  reachable: Schema.Boolean,
  thisComputer: Schema.Boolean,
  leadKeepsFiles: Schema.optional(Schema.Boolean),
  leadHistoryRevisions: Schema.optional(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
  webhooks: Schema.optional(
    Schema.Struct({
      enabled: Schema.Boolean,
      status: Schema.optional(
        Schema.Literals([
          "disabled",
          "pending",
          "ready",
          "failed",
          "unavailable",
        ]),
      ),
      url: Schema.optional(Text),
      message: Schema.optional(Text),
    }),
  ),
})
export type AccountComputerLine = Schema.Schema.Type<
  typeof AccountComputerLineSchema
>

export const AccountMemberLineSchema = Schema.Struct({
  keyId: Text,
  member: ContextMemberSchema,
  name: Schema.String,
  vouchedBy: Text,
  since: Schema.String,
  until: Schema.NullOr(Schema.String),
})
export type AccountMemberLine = Schema.Schema.Type<
  typeof AccountMemberLineSchema
>

export const AccountComputersSchema = Schema.Struct({
  computers: Schema.Array(AccountComputerLineSchema),
  spaceHeads: Schema.optional(Schema.Record(Text, Text)),
  members: Schema.optional(Schema.Array(AccountMemberLineSchema)),
}).annotate({
  identifier: "AccountComputers",
  description:
    "The person's computers: this computer and every computer paired with it, generated from signed pairing records and runtime-reported OS, architecture and optional OS version. System fields are read-only and omitted until reported. reachable is always true for this computer. For another computer it says whether the two are connected through the person's lead. A computer can be connected while still starting or updating. spaceHeads maps each Space's id to the computerId of the computer that holds its head seat, as this computer's records show: the computer that writes the Space's rules and folder; it is read-only. hosted is true for a computer an infrastructure plugin made; set webhooks.enabled on such a computer to request public webhook reception through that plugin. Webhook status, URL and message are runtime observations and must be kept as read. leadKeepsFiles (default true; omitted when true) says whether that computer keeps Folder files and carried sessions when it leads; set false on a lead that keeps no files so computers fetch them from the computer that holds them. leadHistoryRevisions (default null; omitted when null) sets how many newest feed revisions that computer serves when it leads; a computer further behind checks history from another paired computer against the lead's chain digest. If that history cannot be verified, it asks the lead for a snapshot. This setting does not delete stored history. members is the person's signed member list as this computer follows it: every computer and phone that holds its own key and was vouched for by a member, with the key that vouched for it, since when it is a member, and until when, once a member removed it or it lost every live voucher; it is read-only. Removing a line asks to remove that computer: any of the person's computers may, and the computers and phones it vouched for are vouched for again by this one; a computer joins only by pairing.",
})
export type AccountComputers = Schema.Schema.Type<typeof AccountComputersSchema>

export const AccountGroupLineSchema = Schema.Struct({
  collectiveId: Text,
  name: Schema.String,
  admin: Schema.Boolean,
})
export type AccountGroupLine = Schema.Schema.Type<typeof AccountGroupLineSchema>

export const AccountGroupsSchema = Schema.Struct({
  groups: Schema.Array(AccountGroupLineSchema),
}).annotate({
  identifier: "AccountGroups",
  description:
    "The groups the person belongs to, generated from the groups' signed membership records. Removing a line asks to leave that group; a person joins a group only by its invite.",
})
export type AccountGroups = Schema.Schema.Type<typeof AccountGroupsSchema>

export const AccountSpaceLineSchema = Schema.Struct({
  spaceId: Schema.optional(Text),
  name: Text,
  owned: Schema.optional(Schema.Boolean),
  mountedUnder: Schema.NullOr(Text),
  mountId: Schema.optional(Text),
  mountRevision: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  ),
})
export type AccountSpaceLine = Schema.Schema.Type<typeof AccountSpaceLineSchema>

export const AccountSpacesSchema = Schema.Struct({
  mountSet: Schema.optional(Text),
  spaces: Schema.Array(AccountSpaceLineSchema),
}).annotate({
  identifier: "AccountSpaces",
  description:
    "Every Space the person owns or has joined and the Space each is mounted under (null for Main), generated from the person's mount records. mountSet marks the set of mounts the file was generated from and is kept as read. A new line with only a name and mountedUnder asks for a new Space of the person's own mounted there; changing a line's mountedUnder asks to mount it there instead; removing a line asks to unmount it, which archives a Space the person owns and keeps its data, and counts only while mountSet still marks the person's current mounts: in a file read before a Space was made, mounted or moved, missing lines change nothing. Nothing here deletes a Space's data or changes who is a member of a shared Space.",
})
export type AccountSpaces = Schema.Schema.Type<typeof AccountSpacesSchema>

export const AccountFileRefusalSchema = Schema.Struct({
  path: Text,
  message: Schema.String,
  versionId: Schema.NullOr(Schema.String),
  reason: Schema.optional(Schema.Literal("managed_policy")).annotate({
    description: "Set when a managed policy locks what this change would move.",
  }),
})
export type AccountFileRefusal = Schema.Schema.Type<
  typeof AccountFileRefusalSchema
>

export const AccountSettingsFileSchema = Schema.Struct({
  path: Text,
  content: Schema.String,
  generated: Schema.Boolean,
  inForceVersionId: Schema.NullOr(Schema.String),
})
export type AccountSettingsFile = Schema.Schema.Type<
  typeof AccountSettingsFileSchema
>

export const AccountSettingsViewSchema = Schema.Struct({
  spaceId: Text,
  versionId: Schema.NullOr(Schema.String),
  files: Schema.Array(AccountSettingsFileSchema),
  refused: Schema.Array(AccountFileRefusalSchema),
}).annotate({
  identifier: "AccountSettingsView",
  description:
    "The files in the person's account Space at its current version. A file refused as invalid is listed under refused, and its last valid version stays in force.",
})
export type AccountSettingsView = Schema.Schema.Type<
  typeof AccountSettingsViewSchema
>

export const AccountSettingsChangeInputSchema = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({ path: Text, content: Schema.NullOr(Schema.String) }),
  ).check(Schema.isMinLength(1)),
  baseVersionId: Schema.optional(Text),
}).annotate({
  identifier: "AccountSettingsChangeInput",
  description:
    "A change to files in the person's account Space; null content removes a file. The person's own change applies directly; an agent's change is a request the person answers. Generated groups.json accepts line removals; computers.json also accepts webhooks.enabled changes on existing hosted computers, and leadKeepsFiles or leadHistoryRevisions changes on any existing computer. Each edit is a request; spaces.json also takes a new line for a new Space of the person's own and a moved line for a different mount. folders.json accepts new registrations and guarded name changes to owned Folders; shared lines and registered sources stay read-only, and removing a line never deletes the Folder.",
})
export type AccountSettingsChangeInput = Schema.Schema.Type<
  typeof AccountSettingsChangeInputSchema
>

export const AccountSettingsChangeResultSchema = Schema.Struct({
  applied: Schema.Boolean,
  requestIds: Schema.Array(Text),
  refused: Schema.Array(AccountFileRefusalSchema),
  view: AccountSettingsViewSchema,
}).annotate({
  identifier: "AccountSettingsChangeResult",
  description:
    "What became of an account settings change: applied, the requests it opened, or why it was refused.",
})
export type AccountSettingsChangeResult = Schema.Schema.Type<
  typeof AccountSettingsChangeResultSchema
>
