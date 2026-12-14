import { Schema } from "effect"

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

export const OuterAppSettingsSurfaceId = "outer.app-settings" as const

/**
 * The settings sections the app-settings Surface presents as pages. Appearance
 * is absent on purpose: it remains its own Surface at
 * `/settings?section=appearance`.
 */
const APP_SETTINGS_PAGE_SECTIONS = [
  "general",
  "voice",
  "agent-runtimes",
  "accounts",
  "computers",
  "keyboard",
  "developer",
  "settings",
  "providers",
  "usage",
  "vault",
  "budgets",
  "apps",
  "updates",
  "data-retention",
  "servers",
  "fleet",
  "routing",
  "admin-settings",
] as const
const AppSettingsPageSectionSchema = Schema.Literals(APP_SETTINGS_PAGE_SECTIONS)
export type AppSettingsPageSection = typeof AppSettingsPageSectionSchema.Type

export const OuterAppSettingsSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  section: AppSettingsPageSectionSchema,
  /** A field on the page to highlight, from settings search. */
  field: Schema.optional(NonEmptyString),
  agent: Schema.optional(NonEmptyString),
})

interface AppSettingsSearchField {
  readonly id: string
  readonly title: string
}

export interface KeyboardShortcutCommand {
  readonly command: string
  readonly field: string
  readonly title: string
  readonly description: string
  readonly when?: string
}

export const KEYBOARD_SHORTCUT_COMMANDS: ReadonlyArray<KeyboardShortcutCommand> =
  [
    {
      command: "palette.open",
      field: "command-palette",
      title: "Command palette",
      description: "Search Spaces, tasks and commands.",
    },
    {
      command: "app-shell.settings.open",
      field: "open-settings",
      title: "Open settings",
      description: "Open these settings from anywhere.",
      when: "appShell",
    },
    {
      command: "find.open",
      field: "find",
      title: "Find",
      description: "Find text in the conversation or page in front.",
      when: "appShell",
    },
    {
      command: "sidebar.toggle",
      field: "toggle-sidebar",
      title: "Toggle sidebar",
      description: "Open or close the sidebar.",
    },
    {
      command: "sidebar.hide.toggle",
      field: "hide-sidebar-shortcut",
      title: "Hide sidebar",
      description: "Hide the sidebar completely, or bring it back.",
    },
    {
      command: "space.document.toggle",
      field: "toggle-document",
      title: "Toggle document",
      description: "Show or hide the Space's document.",
    },
    {
      command: "realtime.toggle",
      field: "toggle-call",
      title: "Toggle call",
      description: "Start a voice call with the Space, or hang up.",
      when: "appShell",
    },
    {
      command: "space.focus.next",
      field: "next-space",
      title: "Next Space",
      description: "Move to the next Space.",
      when: "spaceFocusAvailable",
    },
    {
      command: "space.focus.previous",
      field: "previous-space",
      title: "Previous Space",
      description: "Move to the previous Space.",
      when: "spaceFocusAvailable",
    },
  ]

export const SPACE_NUMBER_SHORTCUT_COMMANDS = Array.from(
  { length: 9 },
  (_, index) => ({
    command: `space.focus.index.${index + 1}`,
    digit: index + 1,
    when: `spaceFocusIndex${index + 1}Available`,
  }),
)

/**
 * Every field the settings pages offer, keyed by navigation section, so the
 * sidebar's search can match fields as well as sections.
 */
type AppSettingsSearchIndex = Readonly<
  Record<string, ReadonlyArray<AppSettingsSearchField>>
>
export const APP_SETTINGS_SEARCH_INDEX = {
  general: [
    { id: "account", title: "Account" },
    { id: "launch-at-login", title: "Launch at login" },
    { id: "menu-bar", title: "Show in menu bar" },
    { id: "install-updates-automatically", title: "Automatic updates" },
    { id: "check-for-updates", title: "Check for updates" },
    { id: "update-channel", title: "Update channel" },
    { id: "release-server", title: "Release server" },
    { id: "reset-data", title: "Reset data" },
  ],
  developer: [
    { id: "developer-mode", title: "Developer mode" },
    { id: "trace-export", title: "OpenTelemetry trace export (OTLP)" },
  ],
  appearance: [
    { id: "appearance", title: "Appearance" },
    { id: "light-profile", title: "Light profile" },
    { id: "dark-profile", title: "Dark profile" },
    { id: "customize-profiles", title: "Customize profiles" },
    { id: "hide-sidebar", title: "Hide sidebar" },
    { id: "ui-font-size", title: "UI font size" },
    { id: "code-font-size", title: "Code font size" },
    { id: "pointer-cursor", title: "Pointer cursor" },
    { id: "reduced-motion", title: "Reduced motion" },
    { id: "reduced-transparency", title: "Reduced transparency" },
    { id: "diff-markers", title: "Diff markers" },
    { id: "font-smoothing", title: "Font smoothing" },
  ],
  keyboard: [
    { id: "space-number-shortcuts", title: "Switch Spaces by number" },
    ...KEYBOARD_SHORTCUT_COMMANDS.map(({ field, title }) => ({
      id: field,
      title,
    })),
  ],
  voice: [],
  "agent-runtimes": [
    { id: "agent-runtimes", title: "Agents, harnesses, logins and models" },
    { id: "dictation-service", title: "Dictation service" },
  ],
  providers: [
    { id: "connections", title: "Model providers, sign-in, and API keys" },
  ],
  accounts: [{ id: "accounts", title: "Accounts plugins use" }],
  usage: [{ id: "usage-by-space", title: "Usage by Space" }],
  vault: [{ id: "saved-secrets", title: "Saved logins, tokens and secrets" }],
  plugins: [{ id: "marketplace", title: "Marketplace" }],
  "admin-settings": [
    { id: "invite", title: "Invite someone" },
    { id: "self-signup", title: "Let invited people create accounts" },
    { id: "members", title: "Members" },
    { id: "serve-web-app", title: "Serve web app" },
  ],
  computers: [
    { id: "add-computer", title: "Add a computer" },
    { id: "outer-updates", title: "Update all computers" },
    { id: "available-for-task", title: "Available for work" },
    { id: "computer-name", title: "Computer name" },
    { id: "default-for-new-task", title: "Default for new work" },
    { id: "command-line", title: "Outer CLI" },
    { id: "prefer-local-computers", title: "Prefer local computers" },
    { id: "when-unavailable", title: "When a computer is unavailable" },
  ],
} satisfies AppSettingsSearchIndex
export type OuterAppSettingsSurfaceInput =
  typeof OuterAppSettingsSurfaceInputSchema.Type

const AppSettingsUpdateChannelSchema = Schema.Literals([
  "stable",
  "beta",
  "local",
])
export type AppSettingsUpdateChannel =
  typeof AppSettingsUpdateChannelSchema.Type

const AppSettingsUpdateStatusSchema = Schema.Literals([
  "unavailable",
  "idle",
  "checking",
  "up-to-date",
  "available",
  "downloading",
  "downloaded",
  "check-failed",
  "download-failed",
  "install-failed",
])

const AppSettingsUpdatesSchema = Schema.Struct({
  currentVersion: NonEmptyString,
  status: AppSettingsUpdateStatusSchema,
  availableVersion: Schema.optional(NonEmptyString),
  downloadPercent: Schema.optional(Schema.Number),
  restarting: Schema.optional(Schema.Boolean),
})
export type AppSettingsUpdates = typeof AppSettingsUpdatesSchema.Type

const AppSettingsCommandLineSchema = Schema.Struct({
  installedPath: Schema.optional(NonEmptyString),
  onPath: Schema.Boolean,
  shadowedBy: Schema.optional(NonEmptyString),
})
export type AppSettingsCommandLine = typeof AppSettingsCommandLineSchema.Type

const AppSettingsGeneralSchema = Schema.Struct({
  launchAtLogin: Schema.Boolean,
  menuBar: Schema.optional(Schema.Boolean),
  installUpdatesAutomatically: Schema.Boolean,
  updateChannel: AppSettingsUpdateChannelSchema,
})

const traceProtocol = Schema.Literals(["http/protobuf", "http/json"])

export function validCollectorEndpoint(value: string) {
  if (!URL.canParse(value) || /[?#\\\s]/u.test(value)) return false
  const url = new URL(value)
  return (
    !url.username &&
    !url.password &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
}

const developerFields = {
  enabled: Schema.Boolean,
  exportTraces: Schema.Boolean,
  traceScope: Schema.optional(Schema.Literals(["agents", "all"])),
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
  protocol: traceProtocol,
  revision: Schema.String,
}

const validDeveloperSettings = (settings: {
  readonly enabled: boolean
  readonly exportTraces: boolean
  readonly endpoint: string
}) =>
  (!settings.exportTraces || settings.enabled) &&
  (settings.endpoint === ""
    ? !settings.exportTraces
    : validCollectorEndpoint(settings.endpoint))

const DeveloperPatchSchema = Schema.Struct({
  ...developerFields,
  bearerToken: Schema.optional(
    Schema.NullOr(
      Schema.String.check(
        Schema.isMaxLength(8192),
        Schema.isPattern(/^[!-~]+$/u),
      ),
    ),
  ),
}).check(Schema.makeFilter(validDeveloperSettings))

export const StoredDeveloperSettingsSchema = Schema.Struct({
  ...developerFields,
  encryptedToken: Schema.optional(NonEmptyString),
}).check(Schema.makeFilter(validDeveloperSettings))

const DeveloperSettingsSchema = Schema.Struct({
  ...developerFields,
  hasToken: Schema.Boolean,
  host: Schema.Literals(["desktop", "workspace", "environment"]),
})

export const AppSettingsGeneralPatchSchema = Schema.Struct({
  launchAtLogin: Schema.optional(Schema.Boolean),
  menuBar: Schema.optional(Schema.Boolean),
  installUpdatesAutomatically: Schema.optional(Schema.Boolean),
  updateChannel: Schema.optional(AppSettingsUpdateChannelSchema),
  releaseServerAddress: Schema.optional(NonEmptyString),
  serveWebApp: Schema.optional(Schema.Boolean),
  developer: Schema.optional(DeveloperPatchSchema),
})
export type AppSettingsGeneralPatch = typeof AppSettingsGeneralPatchSchema.Type

/** The client-local application settings record, as the settings pages read it. */
export const AppSettingsRecordSchema = Schema.Struct({
  version: Schema.Literal(1),
  account: Schema.Struct({
    name: NonEmptyString,
    description: Schema.String,
  }),
  general: AppSettingsGeneralSchema,
  developer: Schema.optional(DeveloperSettingsSchema),
  editableFields: Schema.optional(
    Schema.Array(
      Schema.Literals([
        "launchAtLogin",
        "menuBar",
        "installUpdatesAutomatically",
        "updateChannel",
      ]),
    ),
  ),
  /** Why the desktop app cannot set launchAtLogin; absent outside the desktop app. */
  launchAtLoginUnavailable: Schema.optional(
    Schema.Literals(["development-build", "unsupported-platform"]),
  ),
  /** The update channels this app can follow; absent outside the desktop app. */
  updateChannels: Schema.optional(Schema.Array(AppSettingsUpdateChannelSchema)),
  /** This app's own software updates; absent outside the desktop app. */
  updates: Schema.optional(AppSettingsUpdatesSchema),
  releaseServer: Schema.optional(Schema.Struct({ address: NonEmptyString })),
  /** Why a machine policy decides these; absent when nothing does. */
  managed: Schema.optional(
    Schema.Struct({
      updates: Schema.optional(NonEmptyString),
      releaseServer: Schema.optional(NonEmptyString),
    }),
  ),
  /** The web app this computer's Gateway serves; absent outside the desktop app. */
  webApp: Schema.optional(
    Schema.Struct({
      serving: Schema.Boolean,
      /** Where a browser on this computer opens it, while the Gateway runs. */
      url: Schema.optional(NonEmptyString),
      /** Why the desktop app cannot change serving. */
      unavailable: Schema.optional(Schema.Literals(["development-build"])),
    }),
  ),
  commandLine: Schema.optional(AppSettingsCommandLineSchema),
  resetData: Schema.optional(
    Schema.Struct({
      unavailable: Schema.optional(Schema.Literals(["development-build"])),
    }),
  ),
})
export type AppSettingsRecord = typeof AppSettingsRecordSchema.Type
export type AppSettingsRecordEncoded = typeof AppSettingsRecordSchema.Encoded
const AGENTS_SETTINGS_COPY = {
  title: "Agents",
  description:
    "Each agent is one or more harnesses, the login each signs in with, and the models it offers.",
} as const

/** Page title and one-line description per section, from the mock. */
export const APP_SETTINGS_SECTION_COPY = {
  general: {
    title: "General",
    description: "Startup, application behavior, and system preferences.",
  },
  developer: {
    title: "Developer",
    description: "Configure diagnostics and trace export for this computer.",
  },
  voice: {
    title: "Voice & audio",
    description: "Microphone, voice, and playback.",
  },
  "agent-runtimes": AGENTS_SETTINGS_COPY,
  accounts: {
    title: "Accounts",
    description:
      "Your accounts that plugins use, such as Google and GitHub, once for every plugin of each kind.",
  },
  computers: {
    title: "Computers",
    description: "Where work runs, and the phones connected to it.",
  },
  keyboard: {
    title: "Keyboard shortcuts",
    description: "Commands and navigation keys.",
  },
  settings: {
    title: "General",
    description: "Startup, application behavior, and system preferences.",
  },
  providers: {
    title: "Connections",
    description: "Your model provider accounts and API keys across all Spaces.",
  },
  usage: {
    title: "Usage",
    description: "Tokens and cost across your Spaces.",
  },
  vault: {
    title: "Vault",
    description:
      "Logins, tokens and secrets your agents use without reading them, by where they are kept.",
  },
  budgets: { title: "Budgets", description: "Spend limits and alerts." },
  apps: { title: "Apps", description: "Connected applications." },
  updates: { title: "Updates", description: "Releases and channels." },
  "data-retention": {
    title: "Data retention",
    description: "What Outer keeps, and for how long.",
  },
  servers: { title: "Servers", description: "Gateways this client can reach." },
  fleet: { title: "Fleet", description: "Paired computers and their roles." },
  routing: { title: "Routing", description: "Where work runs." },
  "admin-settings": {
    title: "Administration",
    description:
      "Who can have an account on this Outer, and whether browsers can open it.",
  },
} satisfies Readonly<
  Record<
    AppSettingsPageSection,
    { readonly title: string; readonly description: string }
  >
>

export const OuterClientAppSettingsUnavailable = Schema.TaggedStruct(
  "OuterClientAppSettingsUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["settings-unavailable"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientAppSettingsUnavailable =
  typeof OuterClientAppSettingsUnavailable.Type

export const appSettingsUnavailable =
  (): OuterClientAppSettingsUnavailable => ({
    _tag: "OuterClientAppSettingsUnavailable",
    version: 1,
    reason: "settings-unavailable",
    redacted: true,
  })

export const AppSettingsCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    patch: AppSettingsGeneralPatchSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("check-for-updates") }),
  Schema.Struct({ kind: Schema.Literal("install-update") }),
  Schema.Struct({ kind: Schema.Literal("install-command-line") }),
  Schema.Struct({ kind: Schema.Literal("remove-command-line") }),
  Schema.Struct({ kind: Schema.Literal("reset-data") }),
])
export type AppSettingsCommand = typeof AppSettingsCommandSchema.Type
export const AppSettingsResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    record: AppSettingsRecordSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientAppSettingsUnavailable,
  }),
])
export type AppSettingsResult = typeof AppSettingsResultSchema.Type
