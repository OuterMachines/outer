import { Option, Predicate, Schema } from "effect"
import { taskCwdIssue } from "@outer/gate/contracts/task-execution"
import { StoredMessageFileSchema } from "@outer/gate/contracts/task-files"

const Text = Schema.Trim.check(Schema.isMinLength(1))

export const CONFIG_DRAFT_SUBJECTS = [
  "space",
  "space_agents",
  "agent",
  "folder",
  "provider",
  "computer",
  "device",
  "phone",
  "app",
  "plugin_account",
  "place",
  "network",
] as const
export const RETIRED_CONFIG_DRAFT_SUBJECTS: ReadonlyArray<ConfigDraftSubject> =
  ["phone"]
export const ConfigDraftSubjectSchema = Schema.Literals(CONFIG_DRAFT_SUBJECTS)
export type ConfigDraftSubject = typeof ConfigDraftSubjectSchema.Type

export const CONFIG_DRAFT_ACTIONS = [
  "create",
  "update",
  "delete",
  "attach",
  "detach",
  "connect",
  "link",
  "grant",
  "edit_copy",
] as const
export const ConfigDraftActionSchema = Schema.Literals(CONFIG_DRAFT_ACTIONS)
export type ConfigDraftAction = typeof ConfigDraftActionSchema.Type

export const CONFIG_DRAFT_NO_AGENT = "__none"

export const ConfigDraftSourceSchema = Schema.Literals([
  "spaces",
  "folders",
  "folder_kinds",
  "connected_providers",
  "computers",
  "apps",
  "installed_apps",
  "connectable_apps",
  "linkable_apps",
  "account_apps",
  "account_kinds",
  "account_agents",
  "harnesses",
  "models",
  "approval_models",
  "voice_models",
  "places",
  "attached_places",
  "network_options",
])
export type ConfigDraftSource = typeof ConfigDraftSourceSchema.Type

export type ConfigDraftFieldKind =
  | "text"
  | "secret"
  | "image"
  | "confirm"
  | "choice"
  | "choices"
  | "color"

export type ConfigDraftFormOption = {
  readonly value: string
  readonly label: string
}

export type ConfigDraftFormField = {
  readonly id: string
  readonly label: string
  readonly kind: ConfigDraftFieldKind
  readonly source?: ConfigDraftSource
  readonly options?: ReadonlyArray<ConfigDraftFormOption>
  readonly required?: true
  readonly placeholder?: string
}

export type ConfigDraftForm = {
  readonly title: string
  readonly submitLabel: string
  readonly tone: "default" | "danger"
  readonly target?: {
    readonly label: string
    readonly source: ConfigDraftSource
  }
  readonly fields: ReadonlyArray<ConfigDraftFormField>
  readonly kindFields?: true
  readonly settingFields?: true
}

export const CONFIG_DRAFT_KIND_FIELD_PREFIX = "field." as const
export const CONFIG_DRAFT_SETTING_FIELD_PREFIX = "setting." as const
export const CONFIG_DRAFT_NETWORK_ON = "on" as const
export const CONFIG_DRAFT_NETWORK_OFF = "off" as const

const spaceTarget = { label: "Space", source: "spaces" } as const

export const SPACE_ACCENT_COLORS = [
  { value: "rose", label: "Rose" },
  { value: "coral", label: "Coral" },
  { value: "amber", label: "Amber" },
  { value: "yellow", label: "Yellow" },
  { value: "lime", label: "Lime" },
  { value: "moss", label: "Moss" },
  { value: "teal", label: "Teal" },
  { value: "sky", label: "Sky" },
  { value: "indigo", label: "Lavender" },
  { value: "violet", label: "Violet" },
  { value: "slate", label: "Slate" },
  { value: "white", label: "Off-white" },
  { value: "grey", label: "Grey" },
  { value: "charcoal", label: "Charcoal" },
] as const satisfies ReadonlyArray<ConfigDraftFormOption>

const spaceColorField = {
  id: "color",
  label: "Accent color",
  kind: "color",
  options: SPACE_ACCENT_COLORS,
} as const satisfies ConfigDraftFormField
const folderTarget = { label: "Folder", source: "folders" } as const

const appSwitchFields = [
  {
    id: "apps",
    label: "Plugins",
    kind: "choices",
    source: "installed_apps",
    required: true,
  },
  {
    id: "space",
    label: "Space",
    kind: "choice",
    source: "spaces",
    required: true,
  },
] as const satisfies ReadonlyArray<ConfigDraftFormField>

export type ConfigDraftForms = {
  readonly [subject in ConfigDraftSubject]: Partial<
    Readonly<Record<ConfigDraftAction, ConfigDraftForm>>
  >
}

const CONFIG_DRAFT_FORM_TABLE = {
  space: {
    create: {
      title: "Create a Space",
      submitLabel: "Create",
      tone: "default",
      fields: [
        { id: "name", label: "Name", kind: "text", required: true },
        {
          id: "description",
          label: "Description",
          kind: "text",
          placeholder: "What this Space is for",
        },
        {
          id: "agent",
          label: "Agent",
          kind: "choice",
          source: "account_agents",
        },
        { id: "avatar", label: "Avatar", kind: "image" },
        spaceColorField,
      ],
    },
    update: {
      title: "Change a Space",
      submitLabel: "Save",
      tone: "default",
      target: spaceTarget,
      fields: [
        { id: "name", label: "Name", kind: "text", required: true },
        { id: "avatar", label: "Avatar", kind: "image" },
        spaceColorField,
      ],
    },
    delete: {
      title: "Delete a Space",
      submitLabel: "Delete",
      tone: "danger",
      target: spaceTarget,
      fields: [
        {
          id: "confirm",
          label: "Type the Space's name to delete it",
          kind: "confirm",
          required: true,
        },
      ],
    },
  },
  space_agents: {
    update: {
      title: "Choose a Space's agent",
      submitLabel: "Save",
      tone: "default",
      target: spaceTarget,
      fields: [
        {
          id: "agent",
          label: "Agent",
          kind: "choice",
          source: "account_agents",
          required: true,
        },
      ],
    },
  },
  agent: {
    update: {
      title: "Customize an agent",
      submitLabel: "Save",
      tone: "default",
      target: { label: "Agent", source: "account_agents" },
      fields: [
        { id: "name", label: "Name", kind: "text", required: true },
        {
          id: "harnesses",
          label: "Harnesses",
          kind: "choices",
          source: "harnesses",
          required: true,
        },
        {
          id: "model",
          label: "Default model",
          kind: "choice",
          source: "models",
        },
        {
          id: "approval",
          label: "Auto-approval model",
          kind: "choice",
          source: "approval_models",
        },
        {
          id: "voice",
          label: "Voice model",
          kind: "choice",
          source: "voice_models",
        },
      ],
    },
  },
  folder: {
    create: {
      title: "Create a folder",
      submitLabel: "Create",
      tone: "default",
      kindFields: true,
      fields: [
        {
          id: "kind",
          label: "Type",
          kind: "choice",
          source: "folder_kinds",
          required: true,
        },
        { id: "name", label: "Name", kind: "text", required: true },
        {
          id: "spaces",
          label: "Use in Spaces",
          kind: "choices",
          source: "spaces",
        },
        {
          id: "source",
          label: "Source",
          kind: "choice",
          options: [
            { value: "folder", label: "A folder on a computer" },
            { value: "upload", label: "Upload from this device" },
            { value: "details", label: "The type's details" },
          ],
        },
        {
          id: "computer",
          label: "Computer",
          kind: "choice",
          source: "computers",
        },
        {
          id: "folder",
          label: "Folder",
          kind: "text",
          placeholder: "The folder's full path",
        },
        {
          id: "sync_mode",
          label: "Sync mode",
          kind: "choice",
          options: [
            { value: "synced", label: "Synced across your computers" },
            { value: "direct", label: "Direct on this computer only" },
          ],
        },
        {
          id: "connection_type",
          label: "Saved connection type",
          kind: "choice",
          options: [
            { value: "app_connection", label: "App connection" },
            { value: "secret_binding", label: "Saved secret" },
            { value: "external_session", label: "External app session" },
          ],
        },
        {
          id: "connection",
          label: "Saved connection ID",
          kind: "text",
          placeholder: "The app connection or saved secret's ID",
        },
      ],
    },
    attach: {
      title: "Attach a folder",
      submitLabel: "Attach",
      tone: "default",
      target: folderTarget,
      fields: [
        {
          id: "space",
          label: "Space",
          kind: "choice",
          source: "spaces",
          required: true,
        },
      ],
    },
    detach: {
      title: "Detach a folder",
      submitLabel: "Detach",
      tone: "danger",
      target: folderTarget,
      fields: [
        {
          id: "space",
          label: "Space",
          kind: "choice",
          source: "spaces",
          required: true,
        },
      ],
    },
    delete: {
      title: "Remove a folder",
      submitLabel: "Remove",
      tone: "danger",
      target: folderTarget,
      fields: [],
    },
  },
  provider: {
    delete: {
      title: "Disconnect a provider",
      submitLabel: "Disconnect",
      tone: "danger",
      target: { label: "Provider", source: "connected_providers" },
      fields: [],
    },
  },
  computer: {
    delete: {
      title: "Remove a computer",
      submitLabel: "Remove",
      tone: "danger",
      target: { label: "Computer", source: "computers" },
      fields: [],
    },
  },
  device: {
    create: {
      title: "Connect a device",
      submitLabel: "Done",
      tone: "default",
      fields: [
        {
          id: "kind",
          label: "Device",
          kind: "choice",
          options: [
            { value: "client", label: "Client" },
            { value: "computer", label: "Computer" },
          ],
        },
      ],
    },
  },
  phone: {},
  app: {
    create: {
      title: "Add a plugin",
      submitLabel: "Add",
      tone: "default",
      target: { label: "Plugin", source: "apps" },
      fields: [
        {
          id: "spaces",
          label: "Turn on in",
          kind: "choices",
          source: "spaces",
        },
      ],
    },
    delete: {
      title: "Remove a plugin",
      submitLabel: "Remove",
      tone: "danger",
      target: { label: "Plugin", source: "installed_apps" },
      fields: [],
    },
    attach: {
      title: "Turn on plugins in a Space",
      submitLabel: "Turn on",
      tone: "default",
      fields: appSwitchFields,
    },
    detach: {
      title: "Turn off plugins in a Space",
      submitLabel: "Turn off",
      tone: "danger",
      fields: appSwitchFields,
    },
    edit_copy: {
      title: "Make a copy of a plugin to edit",
      submitLabel: "Make a copy",
      tone: "default",
      target: { label: "Plugin", source: "installed_apps" },
      fields: [
        {
          id: "space",
          label: "Space",
          kind: "choice",
          source: "spaces",
          required: true,
        },
      ],
    },
    connect: {
      title: "Connect a plugin",
      submitLabel: "Connect",
      tone: "default",
      target: { label: "Plugin", source: "connectable_apps" },
      fields: [
        {
          id: "space",
          label: "Space",
          kind: "choice",
          source: "spaces",
          required: true,
        },
      ],
    },
    link: {
      title: "Link your account",
      submitLabel: "Link",
      tone: "default",
      target: { label: "Plugin", source: "linkable_apps" },
      fields: [
        {
          id: "code",
          label: "Pairing code",
          kind: "text",
          required: true,
          placeholder: "The code the app sent you",
        },
      ],
    },
    grant: {
      title: "Grant macOS permissions",
      submitLabel: "Grant",
      tone: "default",
      target: { label: "Plugin", source: "installed_apps" },
      fields: [],
    },
  },
  plugin_account: {
    create: {
      title: "Add an account",
      submitLabel: "Add account",
      tone: "default",
      kindFields: true,
      target: { label: "Plugin", source: "account_apps" },
      fields: [
        {
          id: "kind",
          label: "Kind of account",
          kind: "choice",
          source: "account_kinds",
        },
        {
          id: "label",
          label: "Name",
          kind: "text",
          placeholder: "The name you see it by",
        },
        { id: "secret", label: "Key or token", kind: "secret" },
      ],
    },
  },
  place: {
    attach: {
      title: "Add a place",
      submitLabel: "Add",
      tone: "default",
      target: spaceTarget,
      fields: [
        {
          id: "place",
          label: "Place",
          kind: "choice",
          source: "places",
          required: true,
        },
        {
          id: "default",
          label: "Make it the default",
          kind: "choice",
          options: [
            { value: "no", label: "No" },
            { value: "yes", label: "Yes" },
          ],
        },
      ],
    },
    detach: {
      title: "Remove a place",
      submitLabel: "Remove",
      tone: "danger",
      target: spaceTarget,
      fields: [
        {
          id: "place",
          label: "Place",
          kind: "choice",
          source: "attached_places",
          required: true,
        },
      ],
    },
  },
  network: {
    update: {
      title: "Change a network option",
      submitLabel: "Save",
      tone: "default",
      target: { label: "Network option", source: "network_options" },
      fields: [
        {
          id: "computer",
          label: "Computer",
          kind: "choice",
          source: "computers",
          required: true,
        },
        {
          id: "on",
          label: "On or off",
          kind: "choice",
          options: [
            { value: CONFIG_DRAFT_NETWORK_ON, label: "On" },
            { value: CONFIG_DRAFT_NETWORK_OFF, label: "Off" },
          ],
          required: true,
        },
      ],
      settingFields: true,
    },
  },
} satisfies ConfigDraftForms

export const CONFIG_DRAFT_FORMS: ConfigDraftForms = CONFIG_DRAFT_FORM_TABLE

const CONFIG_DRAFTS_APPLIED_BY_GATEWAY = {
  space: ["create", "update", "delete"],
  space_agents: ["update"],
  agent: [],
  folder: ["attach", "detach", "delete"],
  provider: ["delete"],
  computer: ["delete"],
  device: [],
  phone: [],
  app: ["create", "delete", "attach", "detach", "edit_copy"],
  plugin_account: [],
  place: ["attach", "detach"],
  network: [],
} as const satisfies {
  readonly [subject in ConfigDraftSubject]: ReadonlyArray<ConfigDraftAction>
}

export function configDraftAppliedByGateway(draft: {
  readonly subject: ConfigDraftSubject
  readonly action: ConfigDraftAction
}): boolean {
  return CONFIG_DRAFTS_APPLIED_BY_GATEWAY[draft.subject].some(
    (action) => action === draft.action,
  )
}

export function configDraftForm(input: {
  readonly subject: ConfigDraftSubject
  readonly action: ConfigDraftAction
}): ConfigDraftForm | undefined {
  return CONFIG_DRAFT_FORMS[input.subject][input.action]
}

export const ConfigDraftValueSchema = Schema.Union([
  Schema.String,
  Schema.Array(Schema.String),
]).annotate({ identifier: "ConfigDraftValue" })
export type ConfigDraftValue = typeof ConfigDraftValueSchema.Type

export const ConfigDraftValuesSchema = Schema.Record(
  Schema.String,
  ConfigDraftValueSchema,
)
export type ConfigDraftValues = typeof ConfigDraftValuesSchema.Type

const CONFIG_DRAFT_VALUES_GENERAL =
  "The fields you propose, by field id: text, a choice's id or name, or a list of them. Never a secret: the person types it in the form."

const CONFIG_DRAFT_VALUES_APP =
  "A plugin added with create is off in every Space until turned on: give spaces, the Spaces to turn it on in."

export const CONFIG_DRAFT_VALUES_DESCRIPTION = `${CONFIG_DRAFT_VALUES_GENERAL} ${CONFIG_DRAFT_VALUES_APP}`

const CONFIG_DRAFT_VALUE_NOTES = {
  space:
    "An image, such as a Space's avatar, is the path of a PNG, JPEG, WebP or GIF file in your Task folder, such as one you made under .outer/files/: the form shows it for the person to keep or change. A Space's color is its accent color's id, such as yellow.",
  folder:
    "A folder from a folder takes source folder, computer (its id or name) and folder (the folder's absolute path on that computer); its type reads the rest from the folder, so leave out the field.<id> values. A managed folder made from files on the device the person is using takes source upload and computer, the computer to keep it on: the person picks or drops the files on the form, so leave out folder; a Git or Jujutsu repository cannot be uploaded. connection_type and connection name a saved connection (an app connection, saved secret or external app session, by its id) for a type that takes a credential; a folder or a type without one takes neither.",
  place:
    "A place is its name, or its placeId followed by @ and the computer's id when more than one computer offers it; default yes also makes an added place the Space's first.",
  agent: "A model is its route id; approval and voice may be off.",
  network:
    "A network option's computer is its id or name, or left out for the computer you run on, on is on or off, and each of its settings is setting.<key> as text, such as setting.port 8080; read the computer's options and their settings with users.me.networkOptions.get first.",
} as const satisfies Partial<Record<ConfigDraftSubject, string>>

const CONFIG_DRAFT_VALUES_FULL_DESCRIPTION = [
  CONFIG_DRAFT_VALUES_GENERAL,
  CONFIG_DRAFT_VALUE_NOTES.space,
  CONFIG_DRAFT_VALUE_NOTES.folder,
  CONFIG_DRAFT_VALUES_APP,
  CONFIG_DRAFT_VALUE_NOTES.place,
  CONFIG_DRAFT_VALUE_NOTES.agent,
  CONFIG_DRAFT_VALUE_NOTES.network,
].join(" ")

export const ConfigDraftFields = {
  subject: ConfigDraftSubjectSchema.annotate({
    description:
      "What is changed: space (create a Space, change its name, avatar or accent color, or delete it with everything in it; the name the person calls you by is their Main Space's name, so renaming you is space update with that Space as target), space_agents (which agent a Space uses), agent (a set of harnesses and default, approval and voice models Spaces share, and its label in the person's settings, which is never your name), folder, provider (disconnect a model provider), computer (remove one), device (connect a client such as the person's phone, a browser or another app, or add another computer: the person makes a one-time code on the form; kind client or computer picks which, and the person can switch), app (a plugin: add, remove, turn on or off in a Space, set up, copy to edit; the person sees it as a plugin, so call it a plugin), plugin_account (a plugin's account, such as a model key or sign-in the person enters on the form; draft it before a card that needs it, which waits), place (add a place to a Space, such as a VM on one of the person's computers or another computer, or remove one; target is the Space), or network (turn one of a computer's network options on or off or change its settings, such as serving Outer at every address the computer has or joining the person's tailnet: target is the option and action is update; once the person saves, the form follows the option until it is ready, shows them any sign-in it needs, which you never see, and answers with its addresses).",
  }),
  action: ConfigDraftActionSchema.annotate({
    description:
      "create, update or delete; edit_copy for a plugin and a Space, before a Task changes it: the person makes a copy Tasks in that Space can edit, and the Space runs an edit once they approve it; attach or detach for a folder and a Space, to turn installed plugins on or off in a Space (every plugin in one draft, never one draft each), or to add or remove a Space's place. Adding an account, a device or a plugin is create; disconnecting or removing one is delete. connect gives a Space its own connection to an installed plugin's service, such as its own Slack bot: the form opens the service's setup page and the person pastes what it gives, which you never see. A plugin whose setup is an account takes only plugin_account create, never connect. link links the person's own account in a plugin's service, such as their Slack account, by the pairing code its bot sent them when they messaged it. grant asks macOS for an installed plugin's permissions on the person's Mac, such as Accessibility for Cua Computer Use: they press Grant in the Outer app there.",
  }),
  target: Schema.optional(Text).annotate({
    description:
      "The thing to change: a Space's slug, an agent, a folder, a provider, a computer, a plugin or a network option, by id or the name the person sees, such as Apple Linux VM. Omit it to let the person pick.",
  }),
  values: Schema.optional(ConfigDraftValuesSchema).annotate({
    description: CONFIG_DRAFT_VALUES_FULL_DESCRIPTION,
  }),
  note: Schema.optional(Text).annotate({
    description:
      "One line shown above the form saying why you propose this change. Leave out the fields and their choices: the form shows them.",
  }),
}

export const ConfigDraftSchema = Schema.Struct(ConfigDraftFields).annotate({
  identifier: "ConfigDraft",
  description:
    "A change to the person's Spaces, folders, agents, providers, computers, devices, plugins, a Space's places or a computer's network options, drafted for the person to edit and submit.",
})
export type ConfigDraft = typeof ConfigDraftSchema.Type

export const CONFIG_DRAFT_GROUP_MOST = 16

export const ConfigDraftGroupSchema = Schema.Struct({
  id: Text,
  index: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThan(CONFIG_DRAFT_GROUP_MOST),
  ),
  count: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(2),
    Schema.isLessThanOrEqualTo(CONFIG_DRAFT_GROUP_MOST),
  ),
}).annotate({
  identifier: "ConfigDraftGroup",
  description:
    "The drafts one draft_config call sent together, shown as one card the person pages through: the call's id, this draft's place in it from 0, and how many it sent.",
})
export type ConfigDraftGroup = typeof ConfigDraftGroupSchema.Type

export const ConfigDraftImagesSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    taskId: Text,
    ...StoredMessageFileSchema.fields,
  }),
).annotate({
  identifier: "ConfigDraftImages",
  description:
    "The image files a draft's image fields name, by field id: the Task whose message carries each one and the file as stored with it.",
})
export type ConfigDraftImages = typeof ConfigDraftImagesSchema.Type

export const ConfigDraftOutcomeSchema = Schema.Struct({
  outcome: Schema.Literals(["applied", "discarded"]),
  summary: Text.annotate({ description: "What happened, in one line." }),
  target: Schema.optional(Text),
  spaceId: Schema.optional(Text).annotate({
    description:
      "The id of the Space the change made or changed, to point at it with [space:<spaceId>].",
  }),
  values: Schema.optional(ConfigDraftValuesSchema),
}).annotate({
  identifier: "ConfigDraftOutcome",
  description:
    "What the person did with a drafted change: applied, with what they submitted (never a secret), or discarded.",
})
export type ConfigDraftOutcome = typeof ConfigDraftOutcomeSchema.Type

export const ConfigDraftPersonSubmissionFields = {
  interactionRequestId: Text,
  target: Schema.optional(Text).annotate({
    description: "The thing the person chose to change, by id.",
  }),
  values: ConfigDraftValuesSchema.annotate({
    description:
      "Every field the person submitted on the form, by field id; a drafted image is its path as drafted.",
  }),
  images: Schema.optional(Schema.Record(Schema.String, Text)).annotate({
    description:
      "An image the person picked on the form, by field id, as a data URL; it is used instead of the drafted one.",
  }),
  unshownImages: Schema.optional(Schema.Array(Text)).annotate({
    description:
      "The image fields whose drafted image the form could not show, so it is not saved.",
  }),
  allowPasswords: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The person allowed a plugin they add to use their saved passwords.",
  }),
}

export const ConfigDraftSubmittedSchema = Schema.Struct({
  outcome: ConfigDraftOutcomeSchema,
  answered: Schema.Boolean.annotate({
    description:
      "Whether the card was answered with the outcome; when false the change was made and only the answer is left to send.",
  }),
  unanswered: Schema.optional(Text).annotate({
    description: "Why the card could not be answered yet.",
  }),
  askingSpaceDeleted: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "The change deleted the Space the card was asked in, so the card went with it and was not answered.",
  }),
  needsSetup: Schema.optional(Schema.Array(Text)).annotate({
    description:
      "The plugins the change added whose setup the person starts in the app.",
  }),
}).annotate({
  identifier: "ConfigDraftSubmitted",
  description:
    "A drafted change the person submitted, applied by the Gateway, and whether its card was answered.",
})
export type ConfigDraftSubmitted = typeof ConfigDraftSubmittedSchema.Type

function choiceList(values: ReadonlyArray<string>) {
  return values.length < 2
    ? values.join("")
    : `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`
}

export const CONFIG_DRAFT_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const

const imageExtensions = new Set(["png", "jpg", "jpeg", "webp", "gif"])

export function configDraftImagePaths(
  draft: Pick<ConfigDraft, "subject" | "action" | "values">,
): ReadonlyArray<{ readonly fieldId: string; readonly path: string }> {
  const form = configDraftForm(draft)
  return (form?.fields ?? []).flatMap((field) => {
    const value = draft.values?.[field.id]
    return field.kind === "image" && Predicate.isString(value)
      ? [{ fieldId: field.id, path: value }]
      : []
  })
}

function catalogField(field: ConfigDraftFormField, listed: Set<string>) {
  if (field.kind === "image") return `${field.id} (an image file's path)`
  if (field.kind === "choices") return `${field.id} (list)`
  if (field.options === undefined) return field.id
  const values = choiceList(field.options.map((option) => option.value))
  if (listed.has(values)) return field.id
  listed.add(values)
  return `${field.id} (${values})`
}

function formFieldIds(form: ConfigDraftForm) {
  return form.fields.map((field) => field.id).join(", ") || "none"
}

function valueIssue(input: {
  readonly form: ConfigDraftForm
  readonly id: string
  readonly value: ConfigDraftValue
}): string | undefined {
  const { form, id, value } = input
  if (
    (form.kindFields === true &&
      id.startsWith(CONFIG_DRAFT_KIND_FIELD_PREFIX)) ||
    (form.settingFields === true &&
      id.startsWith(CONFIG_DRAFT_SETTING_FIELD_PREFIX))
  )
    return Predicate.isString(value)
      ? undefined
      : `config_draft_invalid: ${id} takes text.`
  const field = form.fields.find((candidate) => candidate.id === id)
  if (field === undefined)
    return `config_draft_invalid: ${form.title} has no field ${id}; its fields are ${formFieldIds(form)}.`
  if (field.kind === "secret")
    return `config_draft_invalid: ${field.label} is a secret, so the person types it in the form; leave it out.`
  if (field.kind === "image")
    return Predicate.isString(value) &&
      taskCwdIssue(value) === undefined &&
      imageExtensions.has(value.split(".").at(-1)?.toLowerCase() ?? "")
      ? undefined
      : `config_draft_invalid: ${id} takes the path of a PNG, JPEG, WebP or GIF file in your Task folder, such as .outer/files/${id}.png.`
  if (field.kind === "confirm")
    return `config_draft_invalid: ${field.id} is the person's own confirmation, typed in the form; leave it out.`
  if (field.kind === "choices")
    return Array.isArray(value)
      ? undefined
      : `config_draft_invalid: ${id} takes a list of ids.`
  if (!Predicate.isString(value))
    return `config_draft_invalid: ${id} takes one value.`
  if (
    field.options !== undefined &&
    !field.options.some((option) => option.value === value)
  )
    return `config_draft_invalid: ${id} is one of ${field.options.map((option) => option.value).join(", ")}.`
  return undefined
}

export function configDraftIssue(draft: ConfigDraft): string | undefined {
  const form = configDraftForm(draft)
  if (RETIRED_CONFIG_DRAFT_SUBJECTS.includes(draft.subject))
    return `config_draft_invalid: ${draft.subject} is retired; draft device create instead.`
  if (form === undefined && draft.subject === "provider")
    return `config_draft_invalid: a provider's key or sign-in is an account of its app; draft plugin_account create with the app as target, such as openai or anthropic.`
  if (form === undefined) {
    const offered = Object.keys(CONFIG_DRAFT_FORMS[draft.subject]).join(", ")
    return `config_draft_invalid: a ${draft.subject} draft takes ${offered}, not ${draft.action}.`
  }
  if (draft.target !== undefined && form.target === undefined)
    return `config_draft_invalid: ${form.title} takes no target; its fields are ${formFieldIds(form)}.`
  for (const [id, value] of Object.entries(draft.values ?? {})) {
    const issue = valueIssue({ form, id, value })
    if (issue !== undefined) return issue
  }
  return undefined
}

export function configDraftOutcomeOf(value: unknown) {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(ConfigDraftOutcomeSchema)(value, {
      onExcessProperty: "error",
    }),
  )
}

export function configDraftCatalog(): string {
  const listed = new Set<string>()
  return CONFIG_DRAFT_SUBJECTS.flatMap((subject) =>
    Object.entries(CONFIG_DRAFT_FORMS[subject]).map(([action, form]) => {
      const fields = form.fields
        .filter((field) => field.kind !== "secret" && field.kind !== "confirm")
        .map((field) => catalogField(field, listed))
      const parts = [
        form.target === undefined ? undefined : "target",
        ...fields,
        form.kindFields === true ? "field.<the type's field id>" : undefined,
        form.settingFields === true
          ? "setting.<the option's setting key>"
          : undefined,
      ].filter(Predicate.isNotUndefined)
      return `${subject} ${action}: ${parts.join(", ") || "no values"}`
    }),
  ).join("; ")
}

function helpSourceWords(source: ConfigDraftSource) {
  return `one of the person's ${source.replaceAll("_", " ")}`
}

function helpFieldText(field: ConfigDraftFormField) {
  const required = field.required === true ? ", required" : ""
  const options =
    field.options === undefined
      ? undefined
      : choiceList(field.options.map((option) => option.value))
  if (field.kind === "image")
    return `${field.id} (an image file's path in your Task folder${required})`
  if (field.kind === "choices")
    return `${field.id} (a list of ${options ?? (field.source === undefined ? "ids" : `the person's ${field.source.replaceAll("_", " ")}`)}${required})`
  if (field.kind === "choice" || field.kind === "color")
    return `${field.id} (${options ?? (field.source === undefined ? "a choice" : helpSourceWords(field.source))}${required})`
  return `${field.id} (text${required})`
}

function helpExampleValue(field: ConfigDraftFormField): ConfigDraftValue {
  const first = field.options?.[0]?.value
  if (field.kind === "image") return `.outer/files/${field.id}.png`
  if (field.kind === "choices") return [first ?? `<${field.label}>`]
  return first ?? `<${field.label}>`
}

function helpExample(input: {
  readonly subject: ConfigDraftSubject
  readonly action: string
  readonly form: ConfigDraftForm
}) {
  const shown = input.form.fields.filter(
    (field) => field.kind !== "secret" && field.kind !== "confirm",
  )
  const required = shown.filter((field) => field.required === true)
  const values = Object.fromEntries(
    (required.length > 0 ? required : shown.slice(0, 1)).map((field) => [
      field.id,
      helpExampleValue(field),
    ]),
  )
  return JSON.stringify(
    Object.fromEntries([
      ["subject", input.subject],
      ["action", input.action],
      ...(input.form.target === undefined
        ? []
        : [["target", `<${input.form.target.label}>`] as const]),
      ...(Object.keys(values).length === 0
        ? []
        : [["values", values] as const]),
      ["note", "<why you propose it>"],
    ]),
  )
}

function helpFormLines(input: {
  readonly subject: ConfigDraftSubject
  readonly action: string
  readonly form: ConfigDraftForm
}) {
  const { form } = input
  const shown = form.fields.filter(
    (field) => field.kind !== "secret" && field.kind !== "confirm",
  )
  const typed = form.fields.filter(
    (field) => field.kind === "secret" || field.kind === "confirm",
  )
  const values = [
    ...shown.map(helpFieldText),
    ...(form.kindFields === true ? ["field.<the type's field id> (text)"] : []),
    ...(form.settingFields === true
      ? ["setting.<the option's setting key> (text)"]
      : []),
  ]
  return [
    `${input.subject} ${input.action}, "${form.title}": target ${form.target === undefined ? "none" : `the ${form.target.label.toLocaleLowerCase()} (${helpSourceWords(form.target.source)})`}; values ${values.join(", ") || "none"}.${typed.length === 0 ? "" : ` The person types ${typed.map((field) => field.id).join(" and ")} on the form; leave ${typed.length === 1 ? "it" : "them"} out.`}`,
    `  Example: ${helpExample(input)}`,
  ]
}

export const CONFIG_DRAFT_HELP_SUBJECTS = CONFIG_DRAFT_SUBJECTS.filter(
  (subject) => !RETIRED_CONFIG_DRAFT_SUBJECTS.includes(subject),
)

export function configDraftSubjectHelp(subject: ConfigDraftSubject): string {
  const forms = Object.entries(CONFIG_DRAFT_FORMS[subject]).flatMap(
    ([action, form]) =>
      form === undefined ? [] : helpFormLines({ subject, action, form }),
  )
  const note = Object.entries(CONFIG_DRAFT_VALUE_NOTES).find(
    ([noted]) => noted === subject,
  )?.[1]
  return [
    `draft_config forms for ${subject}, each subject and action with its target and values by field id:`,
    ...forms,
    ...(note === undefined ? [] : [note]),
  ].join("\n")
}

type ConfigDraftPlace = {
  readonly placeId: string
  readonly name: string
  readonly computer: { readonly computerId: string; readonly name: string }
}

export type ConfigDraftNamedOption = {
  readonly value: string
  readonly label: string
  readonly ids?: ReadonlyArray<string> | undefined
}

export function configDraftOptionNamed<Option extends ConfigDraftNamedOption>(
  options: ReadonlyArray<Option>,
  wanted: string | undefined,
): Option | undefined {
  if (wanted === undefined) return undefined
  const exact = options.find(
    (option) =>
      option.value === wanted || option.ids?.includes(wanted) === true,
  )
  if (exact !== undefined) return exact
  const name = wanted.trim().toLocaleLowerCase()
  if (name === "") return undefined
  const only = (found: ReadonlyArray<Option>) =>
    found.length === 1 ? found[0] : undefined
  return (
    only(
      options.filter((option) => option.label.toLocaleLowerCase() === name),
    ) ??
    only(
      options.filter((option) =>
        option.label.toLocaleLowerCase().includes(name),
      ),
    )
  )
}

export const configDraftPlaceValue = (place: ConfigDraftPlace) =>
  `${place.placeId}@${place.computer.computerId}`

export const configDraftEnvironmentNames = (place: ConfigDraftPlace) => [
  place.name,
  `${place.placeId}@${place.computer.name}`,
]

export function configDraftPlaceNamed<Place extends ConfigDraftPlace>(
  places: ReadonlyArray<Place>,
  named: string,
): Place | undefined {
  const exact = places.find((place) => configDraftPlaceValue(place) === named)
  if (exact !== undefined) return exact
  const found = places.filter((place) =>
    configDraftEnvironmentNames(place).includes(named),
  )
  if (found.length === 1) return found[0]
  const byPlaceId = places.filter((place) => place.placeId === named)
  return byPlaceId.length === 1 ? byPlaceId[0] : undefined
}
