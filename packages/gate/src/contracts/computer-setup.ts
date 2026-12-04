import { Schema } from "effect"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { TaskWebhookStatusSchema } from "@outer/gate/contracts/task-trigger"
import {
  VmSetupStateSchema,
  VmSetupStatusSchema,
  vmSetupScriptIssue,
} from "@outer/gate/contracts/vm-setup"

export const COMPUTER_SETUP_SCHEMA_VERSION = "computer-setup.v1" as const
export const COMPUTER_TRANSCRIPTION_SCHEMA_VERSION =
  "computer-transcription.v1" as const
export const COMPUTER_STORAGE_SCHEMA_VERSION = "computer-storage.v1" as const

export const COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE = 78
export const COMPUTER_SETUP_ROOT_NEEDED_EXIT_CODE = 79
export const COMPUTER_SETUP_PEER_PATH = "/gateway/v1/computers/computer-setup"
export const COMPUTER_TRANSCRIPTION_PEER_PATH =
  "/gateway/v1/computers/computer-transcription"
export const COMPUTER_TRANSCRIPTION_PEER_MAXIMUM_BYTES = 64 * 1024 * 1024
export const COMPUTER_STORAGE_PEER_PATH =
  "/gateway/v1/computers/computer-storage"
export const COMPUTER_PASSWORD_CHECK_SCHEMA_VERSION =
  "computer-password-check.v1" as const
export const COMPUTER_PASSWORD_CHECK_PEER_PATH =
  "/gateway/v1/computers/password-check"
export const COMPUTER_STATUS_SCHEMA_VERSION = "computer-status.v1" as const
export const COMPUTER_STATUS_PEER_PATH = "/gateway/v1/computers/computer-status"
export const COMPUTER_STATUS_CHANGED_PEER_PATH =
  "/gateway/v1/computers/computer-status-changed"
export const SPACE_VM_REBUILD_PEER_PATH =
  "/gateway/v1/computers/space-vm-rebuild"
export const SPACE_VM_SETUP_STATUS_PEER_PATH =
  "/gateway/v1/computers/space-vm-setup-status"
export const SPACE_PLACE_RUNNING_PEER_PATH =
  "/gateway/v1/computers/space-place-running"
export const COMPUTER_STATUS_MAX_ASKED = 64
export const COMPUTER_STATUS_MAX_TURNS = 500

const Text = Schema.Trim.check(Schema.isMinLength(1))
const ByteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const RootScriptSchema = Schema.String.check(
  Schema.makeFilter((script) =>
    script.trim() === ""
      ? "A computer's root step needs a script."
      : vmSetupScriptIssue(script),
  ),
)

const UserScriptSchema = Schema.String.check(
  Schema.makeFilter((script) =>
    script.trim() === ""
      ? "A computer's own step needs a script."
      : vmSetupScriptIssue(script),
  ),
)

export const PluginComputerSetupPlatformSchema = Schema.Struct({
  processors: Schema.optional(Schema.Array(Schema.Literals(["arm64", "x64"]))),
  userScript: Schema.optional(
    UserScriptSchema.annotate({
      description: `Runs as the account Outer runs as on the computer, with no password, before the root step, once for each version of the scripts and again when the plugin's check says what it installs has gone. It exits 0 once the computer has what the plugin needs, and the last line it printed on standard output then reads on the computer's row; it exits ${COMPUTER_SETUP_ROOT_NEEDED_EXIT_CODE} when the root step must run, after which it runs once more; and it exits ${COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE} with the reason as its last line of standard error when this computer cannot run the plugin. Any other exit fails the setup with its last line of standard error.`,
    }),
  ),
  userRemoveScript: Schema.optional(
    UserScriptSchema.annotate({
      description:
        "Runs as the account Outer runs as on the computer when the person removes the plugin from it, after the plugin's own files are gone. It takes off what the userScript installed for that account, and nothing the person installed themselves or any system package.",
    }),
  ),
  rootScript: Schema.optional(
    RootScriptSchema.annotate({
      description: `Runs as root on the computer, once for each version of the script, and again when the plugin's check says what it installs has gone; with a userScript, only when that step asks for it. It installs what it needs pinned by version and checksum, and exits ${COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE} with the reason as its last line of standard error when this computer cannot run the plugin.`,
    }),
  ),
}).annotate({
  description:
    "What this kind of computer needs for the plugin. Leaving a kind of computer out says the plugin does not run there.",
})

export const PluginComputerSetupSchema = Schema.Struct({
  summary: Text,
  newComputers: Schema.Literals(["automatic", "asked"]).annotate({
    description:
      "Whether a computer paired later sets this plugin up by itself, or offers it for the person to add.",
  }),
  bytes: Schema.optional(
    ByteCount.annotate({
      description: "About how much disk the plugin takes on a computer.",
    }),
  ),
  mac: Schema.optional(PluginComputerSetupPlatformSchema),
  linux: Schema.optional(PluginComputerSetupPlatformSchema),
  checks: Schema.optional(Schema.Literal(true)),
  runs: Schema.optional(Schema.Literal(true)),
}).annotate({
  description:
    "What a computer must have to run this plugin. Each computer of the person whose account pins the plugin does its own setup, when the pin moves and when it starts.",
})
export type PluginComputerSetup = Schema.Schema.Type<
  typeof PluginComputerSetupSchema
>

export const ComputerPluginSetupStateSchema = Schema.Literals([
  "not_set_up",
  "setting_up",
  "needs_you",
  "ready",
  "failed",
  "not_supported",
])
export type ComputerPluginSetupState = Schema.Schema.Type<
  typeof ComputerPluginSetupStateSchema
>

export const ComputerPluginSetupStageSchema = Schema.Literals([
  "administrator",
  "download",
  "plugin",
  "start",
])

export const ComputerPluginSetupDownloadSchema = Schema.Struct({
  receivedBytes: ByteCount,
  expectedBytes: Schema.NullOr(ByteCount),
})

export const ComputerPluginSetupEntrySchema = Schema.Struct({
  pluginId: Text,
  state: ComputerPluginSetupStateSchema,
  stage: Schema.optional(ComputerPluginSetupStageSchema),
  download: Schema.optional(ComputerPluginSetupDownloadSchema),
  message: Schema.optional(Text),
  administrator: Schema.optional(
    Schema.Struct({
      command: Text,
      canSudo: Schema.Boolean,
      refused: Schema.Boolean,
    }),
  ),
  updateAvailable: Schema.optional(Schema.Literal(true)),
  appliedDigest: Schema.optional(Text),
})
export type ComputerPluginSetupEntry = Schema.Schema.Type<
  typeof ComputerPluginSetupEntrySchema
>

export const ComputerSetupRowSchema = Schema.Struct({
  computerId: Text,
  name: Text,
  thisComputer: Schema.Boolean,
  wanted: Schema.Boolean,
  online: Schema.Boolean,
  reported: Schema.Boolean.annotate({
    description:
      "Whether the computer has said how this plugin stands on it. A computer that has not is offline, or has not caught up yet.",
  }),
  state: ComputerPluginSetupStateSchema,
  stage: Schema.optional(ComputerPluginSetupStageSchema),
  download: Schema.optional(ComputerPluginSetupDownloadSchema),
  message: Schema.optional(Text),
  administrator: Schema.optional(
    Schema.Struct({
      command: Text,
      canEnterPassword: Schema.Boolean,
      passwordRefused: Schema.Boolean,
    }),
  ),
  updateAvailable: Schema.optional(Schema.Literal(true)),
})
export type ComputerSetupRow = Schema.Schema.Type<typeof ComputerSetupRowSchema>

export const ComputerSetupPluginSchema = Schema.Struct({
  pluginId: Text,
  displayName: Text,
  summary: Text,
  bytes: Schema.optional(ByteCount),
  everyComputer: Schema.Boolean,
  computers: Schema.Array(ComputerSetupRowSchema),
})
export type ComputerSetupPlugin = Schema.Schema.Type<
  typeof ComputerSetupPluginSchema
>

export const ComputerSetupOverviewSchema = Schema.Struct({
  plugins: Schema.Array(ComputerSetupPluginSchema),
}).annotate({
  description:
    "Every plugin the person installed that a computer has to be set up for, and how it stands on each of their computers.",
})
export type ComputerSetupOverview = Schema.Schema.Type<
  typeof ComputerSetupOverviewSchema
>

export const ComputerSetupChangeInputSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["install", "remove", "retry"]),
    computerId: Text,
  }),
  Schema.Struct({ action: Schema.Literals(["every_computer", "only_chosen"]) }),
]).annotate({
  description:
    "install sets the plugin up on the computer; remove stops keeping it there and takes the plugin's own files off it, leaving any system package it installed; retry tries a failed setup again; every_computer sets it up on every computer, later ones included; only_chosen keeps it on the computers it is on now and has later ones offer it.",
})
export type ComputerSetupChangeInput = Schema.Schema.Type<
  typeof ComputerSetupChangeInputSchema
>

export const ComputerSetupPasswordInputSchema = Schema.Struct({
  computerId: Text,
  password: Schema.String.check(Schema.isMinLength(1)),
}).annotate({
  description:
    "The computer's administrator password, used once for the root steps waiting on it and never stored.",
})

export const ComputerSetupPeerRequestSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(COMPUTER_SETUP_SCHEMA_VERSION),
    person: ContextIdentityRefSchema,
    pluginId: Text,
    action: Schema.Literal("retry"),
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(COMPUTER_SETUP_SCHEMA_VERSION),
    person: ContextIdentityRefSchema,
    pluginId: Text,
    action: Schema.Literal("password"),
    password: Schema.String.check(Schema.isMinLength(1)),
  }),
])
export type ComputerSetupPeerRequest = Schema.Schema.Type<
  typeof ComputerSetupPeerRequestSchema
>

export const ComputerSetupPeerReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])

export const ComputerTranscriptionPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_TRANSCRIPTION_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  space: Text,
  transcriptionServiceId: Text,
  dataBase64: Text,
  mimeType: Text,
  filename: Schema.optional(Text),
})
export type ComputerTranscriptionPeerRequest = Schema.Schema.Type<
  typeof ComputerTranscriptionPeerRequestSchema
>

export const ComputerTranscriptionPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("transcribed"),
    text: Schema.String,
    model: Schema.String,
    backend: Schema.String,
    durationSeconds: Schema.Number,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type ComputerTranscriptionPeerReply = Schema.Schema.Type<
  typeof ComputerTranscriptionPeerReplySchema
>

export const ComputerStorageSectionIdSchema = Schema.Literals([
  "tasks",
  "spaces",
  "runtime",
  "caches",
])
export type ComputerStorageSectionId = Schema.Schema.Type<
  typeof ComputerStorageSectionIdSchema
>

export const ComputerStoragePartSchema = Schema.Struct({
  label: Text,
  detail: Schema.optional(Text),
  bytes: ByteCount,
})
export type ComputerStoragePart = Schema.Schema.Type<
  typeof ComputerStoragePartSchema
>

export const ComputerStorageSectionSchema = Schema.Struct({
  id: ComputerStorageSectionIdSchema,
  label: Text,
  summary: Text,
  bytes: ByteCount,
  parts: Schema.Array(ComputerStoragePartSchema),
})
export type ComputerStorageSection = Schema.Schema.Type<
  typeof ComputerStorageSectionSchema
>

export const ComputerStorageReportSchema = Schema.Struct({
  computerId: Text,
  name: Text,
  thisComputer: Schema.Boolean,
  measuredAt: Text,
  totalBytes: ByteCount,
  sections: Schema.Array(ComputerStorageSectionSchema),
}).annotate({
  description:
    "How much disk space Outer's data takes on one computer, measured as the blocks its files hold there, split into Tasks, Spaces, Outer and its runtime, and caches and logs. A file cloned from another counts in full.",
})
export type ComputerStorageReport = Schema.Schema.Type<
  typeof ComputerStorageReportSchema
>

export const ComputerStoragePeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_STORAGE_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  refresh: Schema.Boolean,
})
export type ComputerStoragePeerRequest = Schema.Schema.Type<
  typeof ComputerStoragePeerRequestSchema
>

export const ComputerStoragePeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("measured"),
    report: ComputerStorageReportSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type ComputerStoragePeerReply = Schema.Schema.Type<
  typeof ComputerStoragePeerReplySchema
>

export const ComputerPasswordCheckPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_PASSWORD_CHECK_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  password: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1024),
  ),
}).annotate({
  description:
    "A computer of the person, holding no password of theirs, asks whether the password typed to sign in there is the person's password on this computer.",
})
export type ComputerPasswordCheckPeerRequest = Schema.Schema.Type<
  typeof ComputerPasswordCheckPeerRequestSchema
>

export const ComputerPasswordCheckPeerReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("matched") }),
  Schema.Struct({ kind: Schema.Literal("wrong") }),
  Schema.Struct({ kind: Schema.Literal("no-password") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type ComputerPasswordCheckPeerReply = Schema.Schema.Type<
  typeof ComputerPasswordCheckPeerReplySchema
>

export const ComputerPlaceStatusSchema = Schema.Struct({
  placeId: Text,
  state: Schema.Literals(["provisioning", "needs_setup", "failed", "ready"]),
  stage: Schema.optional(
    Schema.Literals(["download", "administrator", "start"]),
  ),
  download: Schema.optional(ComputerPluginSetupDownloadSchema),
  message: Schema.optional(Text),
  administrator: Schema.optional(
    Schema.Struct({
      command: Text,
      canSudo: Schema.Boolean,
      refused: Schema.Boolean,
    }),
  ),
})
export type ComputerPlaceStatus = Schema.Schema.Type<
  typeof ComputerPlaceStatusSchema
>

export const ComputerSpaceVmSetupStatusSchema = Schema.Struct({
  spaceId: Text,
  placeId: Text,
  state: VmSetupStateSchema,
  rebuild: Schema.Boolean,
})
export type ComputerSpaceVmSetupStatus = Schema.Schema.Type<
  typeof ComputerSpaceVmSetupStatusSchema
>

export const ComputerTurnTakenSchema = Schema.Struct({
  taskId: Text,
  turnId: Text,
  attemptId: Schema.NullOr(Text),
  at: Schema.NullOr(Text),
})
export type ComputerTurnTaken = Schema.Schema.Type<
  typeof ComputerTurnTakenSchema
>

export const ComputerTaskWebhookStatusSchema = Schema.Struct({
  taskId: Text,
  trigger: Text,
  sourceJson: Text,
  status: TaskWebhookStatusSchema,
})
export type ComputerTaskWebhookStatus = Schema.Schema.Type<
  typeof ComputerTaskWebhookStatusSchema
>

const AskedIds = Schema.Array(Text).check(
  Schema.isMaxLength(COMPUTER_STATUS_MAX_ASKED),
)

export const ComputerStatusPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_STATUS_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  plugins: Schema.Boolean,
  places: Schema.Boolean,
  spaceSetups: AskedIds,
  turns: Schema.Array(
    Schema.Struct({
      taskId: Text,
      turnIds: Schema.Array(Text).check(
        Schema.isMaxLength(COMPUTER_STATUS_MAX_TURNS),
      ),
    }),
  ).check(Schema.isMaxLength(COMPUTER_STATUS_MAX_ASKED)),
  webhooks: AskedIds,
}).annotate({
  description:
    "Another computer of the same person asks how things stand on this computer now: its plugins' setup, its places' setup, its VMs' setup for the named Spaces, which of the named turns its running Attempts took, and the named Tasks' webhooks it receives. Nothing of it is stored on either computer.",
})
export type ComputerStatusPeerRequest = Schema.Schema.Type<
  typeof ComputerStatusPeerRequestSchema
>

export const ComputerStatusPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("status"),
    plugins: Schema.optional(Schema.Array(ComputerPluginSetupEntrySchema)),
    places: Schema.optional(Schema.Array(ComputerPlaceStatusSchema)),
    spaceSetups: Schema.Array(ComputerSpaceVmSetupStatusSchema),
    turns: Schema.Array(ComputerTurnTakenSchema),
    webhooks: Schema.Array(ComputerTaskWebhookStatusSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type ComputerStatusPeerReply = Schema.Schema.Type<
  typeof ComputerStatusPeerReplySchema
>

export const ComputerStatusChangedPeerNoticeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_STATUS_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  plugins: Schema.Boolean,
  places: Schema.Boolean,
  spaces: AskedIds,
  tasks: AskedIds,
}).annotate({
  description:
    "A computer tells the person's other computers that how things stand on it changed, so the screens showing it read it again. It carries no status.",
})
export type ComputerStatusChangedPeerNotice = Schema.Schema.Type<
  typeof ComputerStatusChangedPeerNoticeSchema
>

export const ComputerStatusChangedPeerReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("noted") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])

export const SpaceVmRebuildPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_STATUS_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  spaceId: Text,
  placeId: Text,
})
export type SpaceVmRebuildPeerRequest = Schema.Schema.Type<
  typeof SpaceVmRebuildPeerRequestSchema
>

export const SpaceVmRebuildPeerReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])

export const SpaceVmSetupStatusPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_STATUS_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  spaceId: Text,
  placeId: Text,
}).annotate({
  description:
    "Another computer of the same person asks how this computer set up a Space's VM that it hosts, its log included, to show it on its own screens.",
})
export type SpaceVmSetupStatusPeerRequest = Schema.Schema.Type<
  typeof SpaceVmSetupStatusPeerRequestSchema
>

export const SpaceVmSetupStatusPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("status"),
    status: VmSetupStatusSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type SpaceVmSetupStatusPeerReply = Schema.Schema.Type<
  typeof SpaceVmSetupStatusPeerReplySchema
>

export const SpacePlaceInstanceSchema = Schema.Struct({
  taskId: Text,
  title: Schema.optional(Text),
  state: Schema.Literals(["in_use", "prewarmed", "waiting", "starting"]),
  since: Text.annotate({ description: "When this instance started." }),
  stopsAt: Schema.optional(Text).annotate({
    description:
      "When an instance that nothing uses stops unless a Task uses it again.",
  }),
}).annotate({
  identifier: "SpacePlaceInstance",
  description:
    "One instance of a place on a computer for a Task of the Space: in use by its Task, made ahead of the Task's next turn (prewarmed), kept warm after a turn (waiting), or starting.",
})
export type SpacePlaceInstance = Schema.Schema.Type<
  typeof SpacePlaceInstanceSchema
>

export const SpacePlaceVmSchema = Schema.Struct({
  vm: Text,
  state: Schema.Literals(["running", "stopped"]),
  holders: Schema.Array(
    Schema.Struct({
      taskId: Text,
      title: Schema.optional(Text),
      kind: Schema.Literals(["use", "claim"]),
    }),
  ),
}).annotate({
  identifier: "SpacePlaceVm",
  description:
    "One VM of a place that makes VMs, by its own name, and the Tasks that hold it: for their life (use) or by a claim. A VM nobody holds is thrown away once nothing runs in it.",
})
export type SpacePlaceVm = Schema.Schema.Type<typeof SpacePlaceVmSchema>

export const SpacePlaceRunningSchema = Schema.Struct({
  placeId: Text,
  computer: Schema.Struct({ computerId: Text, name: Text }),
  instances: Schema.Array(SpacePlaceInstanceSchema),
  vms: Schema.optional(Schema.Array(SpacePlaceVmSchema)),
  elsewhere: ByteCount.annotate({
    description:
      "How many more instances of this place the computer runs for the person's other Spaces.",
  }),
  unreadable: Schema.optional(Text).annotate({
    description:
      "Why the computer that runs the place could not say what runs there now; instances and elsewhere are then empty.",
  }),
}).annotate({ identifier: "SpacePlaceRunning" })
export type SpacePlaceRunning = Schema.Schema.Type<
  typeof SpacePlaceRunningSchema
>

export const SpacePlaceRunningPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_STATUS_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  spaceId: Text,
  placeId: Text,
}).annotate({
  description:
    "Another computer of the same person asks which instances of a place this computer runs for a Space now, to show them on its own screens.",
})
export type SpacePlaceRunningPeerRequest = Schema.Schema.Type<
  typeof SpacePlaceRunningPeerRequestSchema
>

export const SpacePlaceRunningPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("running"),
    running: SpacePlaceRunningSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
])
export type SpacePlaceRunningPeerReply = Schema.Schema.Type<
  typeof SpacePlaceRunningPeerReplySchema
>
